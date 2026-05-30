-- ============================================================================
-- AOU 2.0 — Migration 02: جدول profile_passwords منفصل + RLS شاملة على profiles
-- ============================================================================
-- الهدف:
--   • فصل passwords من profiles إلى جدول profile_passwords منفصل
--   • RLS صارمة على profile_passwords: aouadmin فقط يقرأ
--   • RLS شاملة على profiles مع منع الطالب من ترقية نفسه
--   • الحفاظ على كل البيانات الموجودة (نسخ آمن)
--
-- التسلسل:
--   1. ننشئ profile_passwords
--   2. ننسخ كل passwords من profiles → profile_passwords
--   3. نتحقق من نجاح النسخ
--   4. نُفعّل RLS على profile_passwords (aouadmin فقط للقراءة)
--   5. نُفعّل RLS شاملة على profiles مع منع الطالب من تعديل أعمدة حساسة
--   6. RPCs آمنة للقراءة + التحديث
--
-- ⚠️ لا نحذف عمود profiles.password في هذه الـ migration —
--    سيُحذف في migration منفصلة لاحقاً (بعد التأكد).
--
-- المتطلبات: شغّل aou2_01_create_auth_accounts.sql أولاً.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. تأكيدات
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE university_id = 'aouadmin') THEN
    RAISE EXCEPTION 'aouadmin not found! Aborting.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. أنشئ جدول profile_passwords
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS profile_passwords (
  user_id    uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  password   text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE profile_passwords IS 'كلمات المرور المنفصلة — للقراءة من aouadmin فقط عبر RPC';

-- ----------------------------------------------------------------------------
-- 2. انسخ كل passwords من profiles → profile_passwords (آمن، لا حذف)
-- ----------------------------------------------------------------------------
INSERT INTO profile_passwords (user_id, password)
SELECT id, password
FROM profiles
WHERE password IS NOT NULL AND password != ''
ON CONFLICT (user_id) DO UPDATE SET
  password = EXCLUDED.password,
  updated_at = now();

-- ----------------------------------------------------------------------------
-- 3. تحقق من النسخ
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  profiles_with_pwd int;
  copied_pwds int;
BEGIN
  SELECT COUNT(*) INTO profiles_with_pwd FROM profiles WHERE password IS NOT NULL AND password != '';
  SELECT COUNT(*) INTO copied_pwds FROM profile_passwords;

  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'Password Migration Status';
  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'Profiles with passwords:  %', profiles_with_pwd;
  RAISE NOTICE 'Copied to new table:      %', copied_pwds;
  RAISE NOTICE '════════════════════════════════════════';

  IF copied_pwds < profiles_with_pwd THEN
    RAISE EXCEPTION 'Password copy mismatch! Aborting.';
  END IF;
END $$;

-- ============================================================================
-- 4. RLS على profile_passwords — aouadmin فقط
-- ============================================================================
ALTER TABLE profile_passwords ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "aouadmin reads passwords"   ON profile_passwords;
DROP POLICY IF EXISTS "aouadmin writes passwords"  ON profile_passwords;
DROP POLICY IF EXISTS "users read own password"    ON profile_passwords;
DROP POLICY IF EXISTS "users write own password"   ON profile_passwords;

-- aouadmin يقرأ كل passwords
CREATE POLICY "aouadmin reads passwords" ON profile_passwords FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
);

-- aouadmin يحدث/يضيف/يحذف passwords
CREATE POLICY "aouadmin writes passwords" ON profile_passwords FOR ALL TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
)
WITH CHECK (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
);

-- المستخدم يقرأ password نفسه (لـ ChangePassword)
CREATE POLICY "users read own password" ON profile_passwords FOR SELECT TO authenticated
USING (user_id = auth.uid());

-- المستخدم يحدث password نفسه
CREATE POLICY "users write own password" ON profile_passwords FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid());

CREATE POLICY "users update own password" ON profile_passwords FOR UPDATE TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

-- ============================================================================
-- 5. RLS شاملة على profiles
-- ============================================================================
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

-- نظّف policies سابقة (من sql_secure_passwords.sql القديم إن وُجد)
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.profiles'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', pol.polname);
  END LOOP;
END $$;

-- ───── SELECT Policies ─────
-- aouadmin يقرأ كل صف
CREATE POLICY "aouadmin reads all profiles" ON profiles FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
);

-- admin/supervisor يقرأ كل صف
CREATE POLICY "admins/supervisors read profiles" ON profiles FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role IN ('admin', 'supervisor'))
);

-- الجميع يقرأ صفّه
CREATE POLICY "users read own profile" ON profiles FOR SELECT TO authenticated
USING (id = auth.uid());

-- ───── INSERT Policies ─────
-- المستخدم يضيف صفّه عند signup (id = auth.uid())
CREATE POLICY "users insert own profile" ON profiles FOR INSERT TO authenticated
WITH CHECK (id = auth.uid());

-- aouadmin/admin بصلاحية students يضيف users
CREATE POLICY "admins insert profiles" ON profiles FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND (
        p.university_id = 'aouadmin'
        OR (p.role = 'admin' AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true))
      )
  )
);

-- ───── UPDATE Policies ─────
-- ⚠️ المستخدم يحدّث صفّه — لكن منع تعديل الأعمدة الحساسة (REVOKE أدناه)
CREATE POLICY "users update own profile" ON profiles FOR UPDATE TO authenticated
USING (id = auth.uid())
WITH CHECK (id = auth.uid());

-- aouadmin يحدّث أي صف بأي عمود
CREATE POLICY "aouadmin updates all profiles" ON profiles FOR UPDATE TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
);

-- admin بـ full_access أو students permission يحدّث أي صف
CREATE POLICY "admins update profiles" ON profiles FOR UPDATE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
  )
);

-- ───── DELETE Policies ─────
CREATE POLICY "aouadmin deletes profiles" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
);

CREATE POLICY "admins delete profiles" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
  )
);

-- ============================================================================
-- 6. منع المستخدم من تعديل الأعمدة الحساسة على نفسه (الثغرة الحرجة!)
-- ============================================================================
-- بدون هذا الـ REVOKE، أي طالب يقدر يفتح console ويعمل:
--   UPDATE profiles SET role='admin', full_access=true WHERE id=auth.uid();
-- المستخدم العادي يقدر فقط يحدّث: full_name, phone, major, nationality,
-- date_of_birth, passport_number, gender, avatar_url
REVOKE UPDATE ON profiles FROM authenticated, anon;
GRANT UPDATE (
  full_name,
  phone,
  major,
  nationality,
  date_of_birth,
  passport_number,
  gender,
  avatar_url,
  email
) ON profiles TO authenticated;

-- منع قراءة عمود password المتبقي (سيُحذف لاحقاً)
REVOKE SELECT (password) ON profiles FROM authenticated, anon;

-- aouadmin و admin بـ full_access يستخدمون RPC admin_upsert_profile
-- (SECURITY DEFINER يتجاوز REVOKE) لتعديل الأعمدة الكاملة.

-- ============================================================================
-- 7. RPCs الآمنة للقراءة
-- ============================================================================

-- list_users_for_caller: قائمة users (بدون password — password يأتي من RPC منفصل)
CREATE OR REPLACE FUNCTION list_users_for_caller()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_uid_text text;
  caller_role text;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role INTO caller_uid_text, caller_role
  FROM profiles p WHERE p.id = caller_uuid;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  -- aouadmin: كل البيانات (password سيُحذف من profiles لاحقاً)
  IF caller_uid_text = 'aouadmin' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb) INTO result
    FROM profiles p;
  -- admin/supervisor: كل البيانات بدون password
  ELSIF caller_role IN ('admin', 'supervisor') THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(p) - 'password'), '[]'::jsonb) INTO result
    FROM profiles p;
  -- student: نفسه فقط
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb) INTO result
    FROM profiles p WHERE p.id = caller_uuid;
  END IF;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION list_users_for_caller() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_users_for_caller() TO authenticated;

-- get_my_profile: المستخدم يقرأ profile نفسه
CREATE OR REPLACE FUNCTION get_my_profile()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT to_jsonb(p) INTO result FROM profiles p WHERE p.id = auth.uid();
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_my_profile() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_profile() TO authenticated;

-- get_passwords_map: aouadmin فقط — يرجع map من user_id → password
CREATE OR REPLACE FUNCTION get_passwords_map()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id INTO caller_uid FROM profiles p WHERE p.id = auth.uid();
  IF caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: only aouadmin can read passwords' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(jsonb_object_agg(user_id::text, password), '{}'::jsonb) INTO result
  FROM profile_passwords;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_passwords_map() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_passwords_map() TO authenticated;

-- ============================================================================
-- 8. RPCs الآمنة للتحديث (تتجاوز REVOKE عبر SECURITY DEFINER)
-- ============================================================================
-- update_user_password: تحديث password (للمستخدم نفسه أو aouadmin)
CREATE OR REPLACE FUNCTION update_user_password(
  p_target_user_id uuid,
  p_new_password text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE caller_uid text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id INTO caller_uid FROM profiles p WHERE p.id = auth.uid();
  IF NOT (caller_uid = 'aouadmin' OR p_target_user_id = auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  INSERT INTO profile_passwords (user_id, password)
  VALUES (p_target_user_id, p_new_password)
  ON CONFLICT (user_id) DO UPDATE SET
    password = EXCLUDED.password,
    updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION update_user_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_user_password(uuid, text) TO authenticated;

-- admin_update_user_role: aouadmin/admin بـ full_access يحدّث role وأعمدة حساسة
-- (يتجاوز REVOKE UPDATE)
CREATE OR REPLACE FUNCTION admin_update_user(
  p_target_id uuid,
  p_changes jsonb  -- {role, full_access, admin_permissions, supervisor_permissions, is_disabled, assigned_courses, can_access_registry}
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  caller_role text;
  caller_full_access boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access INTO caller_uid, caller_role, caller_full_access
  FROM profiles p WHERE p.id = auth.uid();

  -- يجب: aouadmin أو admin بـ full_access
  IF NOT (caller_uid = 'aouadmin'
          OR (caller_role = 'admin' AND caller_full_access = true)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE profiles SET
    role                    = COALESCE(p_changes ->> 'role', role),
    full_access             = COALESCE((p_changes ->> 'full_access')::boolean, full_access),
    admin_permissions       = COALESCE(p_changes -> 'admin_permissions', admin_permissions),
    supervisor_permissions  = COALESCE(p_changes -> 'supervisor_permissions', supervisor_permissions),
    is_disabled             = COALESCE((p_changes ->> 'is_disabled')::boolean, is_disabled),
    can_access_registry     = COALESCE((p_changes ->> 'can_access_registry')::boolean, can_access_registry),
    assigned_courses        = COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_changes -> 'assigned_courses')),
      assigned_courses
    ),
    university_id           = COALESCE(p_changes ->> 'university_id', university_id)
  WHERE id = p_target_id;
END;
$$;

REVOKE ALL ON FUNCTION admin_update_user(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_update_user(uuid, jsonb) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
--   DROP FUNCTION IF EXISTS admin_update_user(uuid, jsonb);
--   DROP FUNCTION IF EXISTS update_user_password(uuid, text);
--   DROP FUNCTION IF EXISTS get_passwords_map();
--   DROP FUNCTION IF EXISTS get_my_profile();
--   DROP FUNCTION IF EXISTS list_users_for_caller();
--
--   ALTER TABLE profiles DISABLE ROW LEVEL SECURITY;
--   -- ALYS سياسات profiles
--   DO $$ DECLARE pol record;
--   BEGIN
--     FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.profiles'::regclass LOOP
--       EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', pol.polname);
--     END LOOP;
--   END $$;
--
--   GRANT UPDATE ON profiles TO authenticated;
--   GRANT SELECT (password) ON profiles TO authenticated;
--
--   ALTER TABLE profile_passwords DISABLE ROW LEVEL SECURITY;
--   DROP POLICY IF EXISTS "aouadmin reads passwords" ON profile_passwords;
--   DROP POLICY IF EXISTS "aouadmin writes passwords" ON profile_passwords;
--   DROP POLICY IF EXISTS "users read own password" ON profile_passwords;
--   DROP POLICY IF EXISTS "users write own password" ON profile_passwords;
--   DROP POLICY IF EXISTS "users update own password" ON profile_passwords;
--   -- ⚠️ لا تحذف الجدول إلا بعد التأكد أنك لست بحاجة للبيانات
--   -- DROP TABLE profile_passwords;
-- COMMIT;
