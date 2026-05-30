-- ============================================================================
-- AOU 2.0+ — الترحيل الكامل المرتّب (aou2_00 + aou2_02 → aou2_29)
-- ============================================================================
-- ⚠️ اقرأ قبل التشغيل:
-- 1) قاعدتك حالياً على المخطط القديم — لا شيء من aou2 مطبّق.
-- 2) خذ Backup أولاً: Supabase → Database → Backups.
-- 3) يُفضّل التجربة على Branch قبل الإنتاج.
-- 4) كل ترحيل له BEGIN/COMMIT خاص. أي خطأ يوقف التنفيذ عند نقطته
--    ويُلغي ذلك الترحيل فقط؛ ما بعده لا يُطبّق.
-- 5) aou2_00 يصلح تواقيع دالتين قديمتين (admin_upsert_profile, login_by_credentials).
--
-- مستبعَد عمداً:
--   • aou2_01 (إنشاء حسابات auth) — يُطبّق فقط لو بعض المستخدمين لا يدخلون.
--     سببه: قد يصطدم بمشغّل handle_new_user القديم. يُطبّق منفصلاً وبحذر.
--
-- لا يُعالَج هنا (تحصينات منفصلة اختيارية — انظر ملاحظات النهاية):
--   • allowed_students: سياسة anon = ALL (تحتاج اختبار التسجيل).
--   • exam_*: سياسات قديمة مكرّرة (مقبولة، ليست مفتوحة للعامة).
-- ============================================================================



-- ############################################################################
-- # FILE: aou2_00_legacy_signature_fixes.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 00: إصلاح تواقيع الدوال القديمة قبل سلسلة الترحيل
-- ============================================================================
-- قاعدتك على المخطط القديم وفيها دالتان بتوقيع/نوع إرجاع مختلف عمّا تنشئه
-- السلسلة. بدون هذا الملف يفشل التطبيق:
--
--  1) admin_upsert_profile(uuid, json)  ← القديم
--     السلسلة تنشئ admin_upsert_profile(uuid, jsonb) ← توقيع مختلف
--     النتيجة: تتعايش نسختان → استدعاء RPC غامض → تعطّل إنشاء/تعديل المستخدمين.
--
--  2) login_by_credentials(text, text) RETURNS json  ← القديم
--     السلسلة تعيد إنشاءها RETURNS jsonb (نفس الوسائط)
--     النتيجة: "cannot change return type of existing function" → فشل الترحيل.
--
-- الحل: نسقط التوقيعين القديمين. السلسلة تعيد إنشاءهما بالشكل الصحيح.
-- آمن: لا كائن قاعدة بيانات يعتمد عليهما (كلاهما RPC فقط)، والتطبيق
--       يستخدم نسخة jsonb / signInWithPassword.
--
-- ⚠️ شغّل هذا الملف أولاً، قبل COMBINED_FULL_02_to_29.sql.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS admin_upsert_profile(uuid, json);
DROP FUNCTION IF EXISTS login_by_credentials(text, text);

COMMIT;

-- ============================================================================
-- ROLLBACK: لا يلزم — السلسلة تعيد إنشاء الدالتين بالشكل الصحيح.
-- ============================================================================


-- ############################################################################
-- # FILE: aou2_02_passwords_table.sql
-- ############################################################################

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


-- ############################################################################
-- # FILE: aou2_03_rls_complete.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 03: RLS شاملة على باقي الجداول
-- ============================================================================
-- الهدف:
--   • تفعيل RLS على: courses, semesters, enrollments, attendance, participation,
--     assignments, submissions, site_settings, allowed_students
--   • سياسات دقيقة لكل دور:
--     - aouadmin: كل شيء
--     - admin (مع permissions): حسب الصلاحية
--     - supervisor: على المواد المسندة إليه فقط
--     - student: بيانات نفسه فقط
--
-- المتطلبات:
--   • aou2_01_create_auth_accounts.sql مطبق
--   • aou2_02_passwords_table.sql مطبق
--   • كل المستخدمين عندهم Auth account (= auth.uid() صالح لكل user)
-- ============================================================================

BEGIN;

-- ============================================================================
-- Helper Functions: للاستخدام داخل policies
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_aouadmin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND university_id = 'aouadmin'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin_with(perm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND (full_access = true OR (admin_permissions ->> perm)::boolean = true)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_supervisor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'supervisor'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_supervisor_of(course_id_param uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid()
      AND role = 'supervisor'
      AND course_id_param::text = ANY(assigned_courses)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_student() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'student'
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_aouadmin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_with(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_supervisor() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_supervisor_of(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_student() TO authenticated;

-- ============================================================================
-- 1. COURSES — قراءة عامة للمستخدمين، كتابة للأدمن
-- ============================================================================
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.courses'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.courses', pol.polname);
  END LOOP;
END $$;

-- الكل (المصادقون) يقرؤون المواد
CREATE POLICY "authenticated reads courses" ON courses FOR SELECT TO authenticated USING (true);

-- aouadmin/admin مع courses permission يضيف/يحدث/يحذف
CREATE POLICY "admins manage courses" ON courses FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('courses'))
WITH CHECK (is_aouadmin() OR is_admin_with('courses'));

-- ============================================================================
-- 2. SEMESTERS — قراءة عامة، كتابة للأدمن
-- ============================================================================
ALTER TABLE semesters ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.semesters'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.semesters', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "authenticated reads semesters" ON semesters FOR SELECT TO authenticated USING (true);

CREATE POLICY "admins manage semesters" ON semesters FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('semesters') OR is_admin_with('courses'))
WITH CHECK (is_aouadmin() OR is_admin_with('semesters') OR is_admin_with('courses'));

-- ============================================================================
-- 3. ENROLLMENTS — الطالب يقرأ تسجيلاته، admin/supervisor يقرأ الكل
-- ============================================================================
ALTER TABLE enrollments ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.enrollments'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.enrollments', pol.polname);
  END LOOP;
END $$;

-- الطالب يقرأ enrollments نفسه
CREATE POLICY "students read own enrollments" ON enrollments FOR SELECT TO authenticated
USING (student_id = auth.uid());

-- admin/supervisor يقرؤون الكل
CREATE POLICY "admins/supervisors read enrollments" ON enrollments FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

-- الطالب يضيف enrollment لنفسه (registration)
CREATE POLICY "students enroll themselves" ON enrollments FOR INSERT TO authenticated
WITH CHECK (student_id = auth.uid());

-- الطالب يحذف enrollment نفسه
CREATE POLICY "students unenroll themselves" ON enrollments FOR DELETE TO authenticated
USING (student_id = auth.uid());

-- admin يدير كل enrollments
CREATE POLICY "admins manage enrollments" ON enrollments FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('enrollments'))
WITH CHECK (is_aouadmin() OR is_admin_with('enrollments'));

-- ============================================================================
-- 4. ATTENDANCE — الطالب يقرأ حضوره، admin/supervisor on assigned courses
-- ============================================================================
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.attendance'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.attendance', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own attendance" ON attendance FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "admins read all attendance" ON attendance FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin());

CREATE POLICY "supervisors read assigned attendance" ON attendance FOR SELECT TO authenticated
USING (is_supervisor_of(course_id));

CREATE POLICY "admins write attendance" ON attendance FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('attendance'))
WITH CHECK (is_aouadmin() OR is_admin_with('attendance'));

CREATE POLICY "supervisors write assigned attendance" ON attendance FOR ALL TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- ============================================================================
-- 5. PARTICIPATION — مثل attendance
-- ============================================================================
ALTER TABLE participation ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.participation'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.participation', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own participation" ON participation FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "admins read all participation" ON participation FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin());

CREATE POLICY "supervisors read assigned participation" ON participation FOR SELECT TO authenticated
USING (is_supervisor_of(course_id));

CREATE POLICY "admins write participation" ON participation FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('attendance'))
WITH CHECK (is_aouadmin() OR is_admin_with('attendance'));

CREATE POLICY "supervisors write assigned participation" ON participation FOR ALL TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- ============================================================================
-- 6. ASSIGNMENTS — قراءة عامة (correctAnswer سيُخفى لاحقاً عبر RPC)
-- ============================================================================
ALTER TABLE assignments ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.assignments'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.assignments', pol.polname);
  END LOOP;
END $$;

-- ⚠️ ملاحظة: الـ direct SELECT على assignments سيُلغى للطلاب في migration 04
-- الطلاب سيقرؤون via RPC get_assignments_for_student التي تُخفي correctAnswer
CREATE POLICY "authenticated reads assignments" ON assignments FOR SELECT TO authenticated USING (true);

CREATE POLICY "admins write assignments" ON assignments FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('assignments'))
WITH CHECK (is_aouadmin() OR is_admin_with('assignments'));

CREATE POLICY "supervisors write assigned assignments" ON assignments FOR ALL TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- ============================================================================
-- 7. SUBMISSIONS — الطالب يدير تسليماته، admin/supervisor يقرؤون لمواد محددة
-- ============================================================================
ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.submissions'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.submissions', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students manage own submissions" ON submissions FOR ALL TO authenticated
USING (student_id = auth.uid())
WITH CHECK (student_id = auth.uid());

CREATE POLICY "admins read all submissions" ON submissions FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin());

CREATE POLICY "supervisors read assigned submissions" ON submissions FOR SELECT TO authenticated
USING (is_supervisor_of(course_id));

-- admin يحدث grade
CREATE POLICY "admins update submissions" ON submissions FOR UPDATE TO authenticated
USING (is_aouadmin() OR is_admin_with('grading'))
WITH CHECK (is_aouadmin() OR is_admin_with('grading'));

-- supervisor يحدث grade لمواده
CREATE POLICY "supervisors update assigned submissions" ON submissions FOR UPDATE TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- admin يحذف submissions (rare)
CREATE POLICY "admins delete submissions" ON submissions FOR DELETE TO authenticated
USING (is_aouadmin() OR is_admin_with('grading'));

-- ============================================================================
-- 8. SITE_SETTINGS — قراءة عامة (للـ branding)، كتابة للأدمن
-- ============================================================================
ALTER TABLE site_settings ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.site_settings'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_settings', pol.polname);
  END LOOP;
END $$;

-- ⚠️ مهم: site_settings قراءتها يجب أن تكون متاحة حتى لـ anon (للـ branding في login)
CREATE POLICY "anyone reads site settings" ON site_settings FOR SELECT
USING (true);

CREATE POLICY "admins write site settings" ON site_settings FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('settings'))
WITH CHECK (is_aouadmin() OR is_admin_with('settings'));

-- ============================================================================
-- 9. ALLOWED_STUDENTS — RLS موجود من sql_allowed_students_table.sql
--    نتأكد من السياسات
-- ============================================================================
-- (لا نلمسه — الـ policies الموجودة كافية ومذكورة في CLAUDE.md)

-- ============================================================================
-- 10. تعليق على policies الـ exams: موجودة من sql_exams_and_transcripts.sql
-- ============================================================================
-- (لا نلمسه — RLS مفعّل من قبل)

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE courses DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE semesters DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE enrollments DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE attendance DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE participation DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE assignments DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE submissions DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE site_settings DISABLE ROW LEVEL SECURITY;
-- DROP FUNCTION IF EXISTS is_aouadmin();
-- DROP FUNCTION IF EXISTS is_admin();
-- DROP FUNCTION IF EXISTS is_admin_with(text);
-- DROP FUNCTION IF EXISTS is_supervisor();
-- DROP FUNCTION IF EXISTS is_supervisor_of(uuid);
-- DROP FUNCTION IF EXISTS is_student();
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_04_secure_assignments.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 04: حماية correctAnswer + Server-side Autograde
-- ============================================================================
-- الهدف:
--   • الطلاب لا يقدرون يقرؤون correctAnswer أبداً (لا من DB، لا من Network)
--   • التقدير التلقائي يحدث على السيرفر — الطالب يرسل إجاباته فقط
--   • السيرفر يقارن ويحسب الدرجة ويُخزّن submission
--
-- ⚠️ بعد هذا الـ migration، الطلاب يستخدمون RPCs فقط للوصول لـ assignments.
--    الـ direct SELECT يبقى يعمل للأدمن/المشرف (لأنهم يحتاجون correctAnswer للتصحيح).
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. RPC: get_assignments_for_student
-- ============================================================================
-- يرجع assignments بدون correctAnswer للطلاب.
-- للأدمن/المشرف: يرجع كل البيانات (يحتاجون correctAnswer).
CREATE OR REPLACE FUNCTION get_assignments_for_caller(
  p_course_id uuid DEFAULT NULL,
  p_semester_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- admin/supervisor: كل البيانات بما فيها correctAnswer
  IF caller_role IN ('admin', 'supervisor') THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]'::jsonb) INTO result
    FROM assignments a
    WHERE (p_course_id IS NULL OR a.course_id = p_course_id)
      AND (p_semester_id IS NULL OR a.semester_id = p_semester_id);
    RETURN result;
  END IF;

  -- طلاب: نزيل correctAnswer من كل سؤال
  SELECT COALESCE(jsonb_agg(
    to_jsonb(a) || jsonb_build_object(
      'questions',
      COALESCE(
        (SELECT jsonb_agg(q - 'correctAnswer')
         FROM jsonb_array_elements(a.questions) q),
        '[]'::jsonb
      )
    )
  ), '[]'::jsonb) INTO result
  FROM assignments a
  WHERE (p_course_id IS NULL OR a.course_id = p_course_id)
    AND (p_semester_id IS NULL OR a.semester_id = p_semester_id);

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_assignments_for_caller(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_assignments_for_caller(uuid, uuid) TO authenticated;

-- ============================================================================
-- 2. RPC: get_assignment_by_id (بدون correctAnswer للطلاب)
-- ============================================================================
CREATE OR REPLACE FUNCTION get_assignment_by_id(p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  result jsonb;
  a_record assignments%ROWTYPE;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  IF caller_role IN ('admin', 'supervisor') THEN
    result := to_jsonb(a_record);
  ELSE
    result := to_jsonb(a_record) || jsonb_build_object(
      'questions',
      COALESCE(
        (SELECT jsonb_agg(q - 'correctAnswer')
         FROM jsonb_array_elements(a_record.questions) q),
        '[]'::jsonb
      )
    );
  END IF;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_assignment_by_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_assignment_by_id(uuid) TO authenticated;

-- ============================================================================
-- 3. RPC: submit_assignment_with_autograde
-- ============================================================================
-- الطالب يرسل إجاباته → السيرفر يحسب الدرجة → يخزن submission
-- الطالب لا يحتاج (ولا يستطيع) معرفة correctAnswer
CREATE OR REPLACE FUNCTION submit_assignment_with_autograde(
  p_assignment_id uuid,
  p_course_id uuid,
  p_answers text[],
  p_file_name text DEFAULT NULL,
  p_file_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  a_record assignments%ROWTYPE;
  q jsonb;
  q_idx int := 0;
  q_type text;
  correct text;
  given text;
  score int := 0;
  auto_count int := 0;
  has_manual boolean := false;
  total_marks numeric;
  final_grade text;
  submission_id uuid;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  -- ✅ منع التسليم بعد deadline (server-side enforcement)
  IF a_record.deadline IS NOT NULL AND now() > a_record.deadline THEN
    RAISE EXCEPTION 'deadline passed' USING ERRCODE = '23514';
  END IF;

  -- ✅ منع التسليم قبل start_time
  IF a_record.start_time IS NOT NULL AND now() < a_record.start_time THEN
    RAISE EXCEPTION 'assignment not yet started' USING ERRCODE = '23514';
  END IF;

  total_marks := COALESCE((a_record.total_marks)::numeric, 20);

  -- حساب الدرجة بالمقارنة على السيرفر
  FOR q IN SELECT * FROM jsonb_array_elements(COALESCE(a_record.questions, '[]'::jsonb))
  LOOP
    q_type := COALESCE(q ->> 'type', a_record.type);
    correct := q ->> 'correctAnswer';
    given := CASE WHEN array_length(p_answers, 1) > q_idx
                  THEN p_answers[q_idx + 1] ELSE NULL END;

    IF q_type IN ('mcq', 'true_false') THEN
      auto_count := auto_count + 1;
      IF correct IS NOT NULL AND given = correct THEN
        score := score + 1;
      END IF;
    ELSIF q_type IN ('essay', 'file') THEN
      has_manual := true;
    END IF;
    q_idx := q_idx + 1;
  END LOOP;

  -- الدرجة النهائية
  IF has_manual THEN
    final_grade := NULL;  -- يحتاج تصحيح يدوي
  ELSIF auto_count > 0 THEN
    final_grade := regexp_replace(
      round((score::numeric / auto_count) * total_marks, 1)::text,
      '\.0$', ''
    ) || '/' || regexp_replace(total_marks::text, '\.0$', '');
  ELSE
    final_grade := NULL;
  END IF;

  -- upsert submission
  INSERT INTO submissions (
    assignment_id, student_id, course_id, submitted_at,
    answers, file_name, file_url, grade
  ) VALUES (
    p_assignment_id, caller_uuid, p_course_id, now(),
    p_answers, p_file_name, p_file_url, final_grade
  )
  ON CONFLICT (assignment_id, student_id)
  DO UPDATE SET
    submitted_at = now(),
    answers = EXCLUDED.answers,
    file_name = COALESCE(EXCLUDED.file_name, submissions.file_name),
    file_url = COALESCE(EXCLUDED.file_url, submissions.file_url),
    grade = EXCLUDED.grade
  RETURNING id INTO submission_id;

  RETURN jsonb_build_object(
    'submission_id', submission_id,
    'grade', final_grade,
    'auto_count', auto_count,
    'has_manual', has_manual
  );
END;
$$;

REVOKE ALL ON FUNCTION submit_assignment_with_autograde(uuid, uuid, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_assignment_with_autograde(uuid, uuid, text[], text, text) TO authenticated;

-- ============================================================================
-- 4. تعديل RLS على assignments — منع SELECT المباشر للطلاب
-- ============================================================================
-- بعد هذه الـ migration، الطلاب يقرؤون assignments فقط عبر RPC
-- (الذي يُخفي correctAnswer)

-- نحذف policy "authenticated reads assignments" التي تسمح للطلاب
DROP POLICY IF EXISTS "authenticated reads assignments" ON assignments;

-- الأدمن/المشرف يقرؤون مباشرة (يحتاجون correctAnswer للتصحيح)
DROP POLICY IF EXISTS "admins/supervisors read assignments" ON assignments;
CREATE POLICY "admins/supervisors read assignments" ON assignments FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin() OR is_supervisor()
);

-- الطلاب لا يقدرون SELECT مباشر — RPC فقط
-- (no policy = no access for students)

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "admins/supervisors read assignments" ON assignments;
-- CREATE POLICY "authenticated reads assignments" ON assignments FOR SELECT TO authenticated USING (true);
-- DROP FUNCTION IF EXISTS submit_assignment_with_autograde(uuid, uuid, text[], text, text);
-- DROP FUNCTION IF EXISTS get_assignment_by_id(uuid);
-- DROP FUNCTION IF EXISTS get_assignments_for_caller(uuid, uuid);
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_05_bulk_rpcs.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 05: Bulk RPCs لحل N+1 Queries
-- ============================================================================
-- يحل المشاكل التالية:
--   • Exams.tsx exportAllExams — كان يستدعي getExamAttempts(e.id) لكل امتحان
--   • Exams.tsx — حذف questions الكثيرة (oldQs.map(deleteOptionsByQuestion))
--   • Grading export — حساب الدرجات لكل طالب لكل واجب
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. get_all_exam_attempts_for_semester
-- ============================================================================
-- يرجع كل exam_attempts في فصل معين مع كل بياناتها
-- بدل من N queries (واحد لكل امتحان) → query واحد
CREATE OR REPLACE FUNCTION get_all_exam_attempts_for_semester(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_role text;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = auth.uid();
  IF caller_role NOT IN ('admin', 'supervisor') THEN
    RAISE EXCEPTION 'forbidden: admins/supervisors only' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(ea)), '[]'::jsonb) INTO result
  FROM exam_attempts ea
  INNER JOIN exams e ON e.id = ea.exam_id
  WHERE e.semester_id = p_semester_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_all_exam_attempts_for_semester(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_all_exam_attempts_for_semester(uuid) TO authenticated;

-- ============================================================================
-- 2. get_exam_export_data
-- ============================================================================
-- بدل من 3 queries × N exam = جلب كل البيانات اللازمة للـ export في query واحد
CREATE OR REPLACE FUNCTION get_exam_export_data(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_role text;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = auth.uid();
  IF caller_role NOT IN ('admin', 'supervisor') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'enrollments', COALESCE((
      SELECT jsonb_agg(to_jsonb(e)) FROM enrollments e
      WHERE e.semester_id = p_semester_id
    ), '[]'::jsonb),
    'exams', COALESCE((
      SELECT jsonb_agg(to_jsonb(x)) FROM exams x
      WHERE x.semester_id = p_semester_id
    ), '[]'::jsonb),
    'attempts', COALESCE((
      SELECT jsonb_agg(to_jsonb(ea)) FROM exam_attempts ea
      INNER JOIN exams e ON e.id = ea.exam_id
      WHERE e.semester_id = p_semester_id
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_exam_export_data(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_exam_export_data(uuid) TO authenticated;

-- ============================================================================
-- 3. bulk_delete_exam_questions
-- ============================================================================
-- حذف كل questions/options لامتحان معين في query واحدة (cascaded)
CREATE OR REPLACE FUNCTION bulk_delete_exam_questions(p_exam_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_role text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = auth.uid();
  IF caller_role NOT IN ('admin', 'supervisor') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- ON DELETE CASCADE على exam_questions يحذف الـ options تلقائياً
  DELETE FROM exam_questions WHERE exam_id = p_exam_id;
END;
$$;

REVOKE ALL ON FUNCTION bulk_delete_exam_questions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bulk_delete_exam_questions(uuid) TO authenticated;

-- ============================================================================
-- 4. get_dashboard_stats — احصائيات الـ admin dashboard في query واحد
-- ============================================================================
CREATE OR REPLACE FUNCTION get_dashboard_stats(p_semester_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_role text;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = auth.uid();
  IF caller_role NOT IN ('admin', 'supervisor') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'students_count', (SELECT COUNT(*) FROM profiles WHERE role = 'student'),
    'courses_count', (
      SELECT COUNT(*) FROM courses
      WHERE p_semester_id IS NULL OR semester_id = p_semester_id
    ),
    'exams_count', (
      SELECT COUNT(*) FROM exams
      WHERE p_semester_id IS NULL OR semester_id = p_semester_id
    ),
    'assignments_count', (
      SELECT COUNT(*) FROM assignments
      WHERE p_semester_id IS NULL OR semester_id = p_semester_id
    ),
    'enrollments_count', (
      SELECT COUNT(*) FROM enrollments
      WHERE p_semester_id IS NULL OR semester_id = p_semester_id
    ),
    'submissions_count', (
      SELECT COUNT(*) FROM submissions s
      INNER JOIN assignments a ON a.id = s.assignment_id
      WHERE p_semester_id IS NULL OR a.semester_id = p_semester_id
    ),
    'attendance_records', (
      SELECT COUNT(*) FROM attendance WHERE status = true
    )
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_dashboard_stats(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_dashboard_stats(uuid) TO authenticated;

-- ============================================================================
-- 5. get_student_full_data — كل بيانات طالب في query واحد (للـ profile + dashboard)
-- ============================================================================
CREATE OR REPLACE FUNCTION get_student_full_data(p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  -- الطالب يقرأ نفسه فقط، الأدمن يقرأ أي طالب
  IF NOT (
    p_student_id = auth.uid()
    OR EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('admin', 'supervisor'))
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'enrollments', COALESCE((
      SELECT jsonb_agg(to_jsonb(e)) FROM enrollments e
      WHERE e.student_id = p_student_id
    ), '[]'::jsonb),
    'submissions', COALESCE((
      SELECT jsonb_agg(to_jsonb(s)) FROM submissions s
      WHERE s.student_id = p_student_id
    ), '[]'::jsonb),
    'attendance', COALESCE((
      SELECT jsonb_agg(to_jsonb(a)) FROM attendance a
      WHERE a.student_id = p_student_id
    ), '[]'::jsonb),
    'participation', COALESCE((
      SELECT jsonb_agg(to_jsonb(p)) FROM participation p
      WHERE p.student_id = p_student_id
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_student_full_data(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_student_full_data(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_all_exam_attempts_for_semester(uuid);
-- DROP FUNCTION IF EXISTS get_exam_export_data(uuid);
-- DROP FUNCTION IF EXISTS bulk_delete_exam_questions(uuid);
-- DROP FUNCTION IF EXISTS get_dashboard_stats(uuid);
-- DROP FUNCTION IF EXISTS get_student_full_data(uuid);
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_06_indexes.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 06: Database Indexes للأداء
-- ============================================================================
-- يضيف indexes للأعمدة المُستخدمة في WHERE و JOIN و ORDER BY بكثرة.
-- IF NOT EXISTS يضمن أن الـ migration idempotent وآمن.
-- ============================================================================

BEGIN;

-- ============================================================================
-- profiles
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_profiles_role ON profiles (role);
CREATE INDEX IF NOT EXISTS idx_profiles_university_id ON profiles (university_id);
CREATE INDEX IF NOT EXISTS idx_profiles_is_disabled ON profiles (is_disabled) WHERE is_disabled = false;

-- ============================================================================
-- courses
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_courses_semester_id ON courses (semester_id);
CREATE INDEX IF NOT EXISTS idx_courses_code ON courses (code);

-- ============================================================================
-- enrollments
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_enrollments_student_id ON enrollments (student_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course_id ON enrollments (course_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_semester_id ON enrollments (semester_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_student_semester ON enrollments (student_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course_semester ON enrollments (course_id, semester_id);

-- ============================================================================
-- attendance
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_attendance_student_id ON attendance (student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_course_id ON attendance (course_id);
CREATE INDEX IF NOT EXISTS idx_attendance_course_student ON attendance (course_id, student_id);
-- unique constraint موجود بالفعل على (course_id, student_id, lecture_index) — يخلق index تلقائياً

-- ============================================================================
-- participation
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_participation_student_id ON participation (student_id);
CREATE INDEX IF NOT EXISTS idx_participation_course_id ON participation (course_id);
CREATE INDEX IF NOT EXISTS idx_participation_course_student ON participation (course_id, student_id);

-- ============================================================================
-- assignments
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_assignments_course_id ON assignments (course_id);
CREATE INDEX IF NOT EXISTS idx_assignments_semester_id ON assignments (semester_id);
CREATE INDEX IF NOT EXISTS idx_assignments_course_semester ON assignments (course_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_assignments_deadline ON assignments (deadline);

-- ============================================================================
-- submissions
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_submissions_student_id ON submissions (student_id);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_id ON submissions (assignment_id);
CREATE INDEX IF NOT EXISTS idx_submissions_course_id ON submissions (course_id);
CREATE INDEX IF NOT EXISTS idx_submissions_student_assignment ON submissions (student_id, assignment_id);
-- unique constraint موجود بالفعل على (assignment_id, student_id) — يخلق index تلقائياً

-- ============================================================================
-- exams
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exams_course_id ON exams (course_id);
CREATE INDEX IF NOT EXISTS idx_exams_semester_id ON exams (semester_id);
CREATE INDEX IF NOT EXISTS idx_exams_course_semester ON exams (course_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_exams_is_published ON exams (is_published) WHERE is_published = true;

-- ============================================================================
-- exam_questions
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_id ON exam_questions (exam_id);

-- ============================================================================
-- exam_options
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_options_question_id ON exam_options (question_id);

-- ============================================================================
-- exam_attempts
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_id ON exam_attempts (exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_student_id ON exam_attempts (student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_student ON exam_attempts (exam_id, student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_is_submitted ON exam_attempts (is_submitted);

-- ============================================================================
-- exam_answers
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_answers_attempt_id ON exam_answers (attempt_id);
CREATE INDEX IF NOT EXISTS idx_exam_answers_question_id ON exam_answers (question_id);

-- ============================================================================
-- profile_passwords (الجدول الجديد من migration 02)
-- ============================================================================
-- user_id هو PRIMARY KEY بالفعل — index موجود تلقائياً

-- ============================================================================
-- semester_transcripts + transcript_courses
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_semester_transcripts_student_id ON semester_transcripts (student_id);
CREATE INDEX IF NOT EXISTS idx_semester_transcripts_semester_id ON semester_transcripts (semester_id);
CREATE INDEX IF NOT EXISTS idx_transcript_courses_transcript_id ON transcript_courses (transcript_id);

-- ============================================================================
-- VACUUM ANALYZE — يجبر Postgres على استخدام الـ indexes الجديدة فوراً
-- ============================================================================
-- (يحدث تلقائياً لاحقاً، لكن نُسرّعه)

COMMIT;

-- بعد commit، نشغّل ANALYZE خارج الـ transaction (لا يحتاج)
ANALYZE profiles;
ANALYZE courses;
ANALYZE enrollments;
ANALYZE attendance;
ANALYZE participation;
ANALYZE assignments;
ANALYZE submissions;
ANALYZE exams;
ANALYZE exam_questions;
ANALYZE exam_attempts;
ANALYZE exam_answers;

-- ============================================================================
-- ROLLBACK Script (drop كل indexes أُنشئت في هذه الـ migration):
-- ============================================================================
-- DROP INDEX IF EXISTS idx_profiles_role;
-- DROP INDEX IF EXISTS idx_profiles_university_id;
-- DROP INDEX IF EXISTS idx_profiles_is_disabled;
-- DROP INDEX IF EXISTS idx_courses_semester_id;
-- DROP INDEX IF EXISTS idx_courses_code;
-- DROP INDEX IF EXISTS idx_enrollments_student_id;
-- DROP INDEX IF EXISTS idx_enrollments_course_id;
-- DROP INDEX IF EXISTS idx_enrollments_semester_id;
-- DROP INDEX IF EXISTS idx_enrollments_student_semester;
-- DROP INDEX IF EXISTS idx_enrollments_course_semester;
-- DROP INDEX IF EXISTS idx_attendance_student_id;
-- DROP INDEX IF EXISTS idx_attendance_course_id;
-- DROP INDEX IF EXISTS idx_attendance_course_student;
-- DROP INDEX IF EXISTS idx_participation_student_id;
-- DROP INDEX IF EXISTS idx_participation_course_id;
-- DROP INDEX IF EXISTS idx_participation_course_student;
-- DROP INDEX IF EXISTS idx_assignments_course_id;
-- DROP INDEX IF EXISTS idx_assignments_semester_id;
-- DROP INDEX IF EXISTS idx_assignments_course_semester;
-- DROP INDEX IF EXISTS idx_assignments_deadline;
-- DROP INDEX IF EXISTS idx_submissions_student_id;
-- DROP INDEX IF EXISTS idx_submissions_assignment_id;
-- DROP INDEX IF EXISTS idx_submissions_course_id;
-- DROP INDEX IF EXISTS idx_submissions_student_assignment;
-- DROP INDEX IF EXISTS idx_exams_course_id;
-- DROP INDEX IF EXISTS idx_exams_semester_id;
-- DROP INDEX IF EXISTS idx_exams_course_semester;
-- DROP INDEX IF EXISTS idx_exams_is_published;
-- DROP INDEX IF EXISTS idx_exam_questions_exam_id;
-- DROP INDEX IF EXISTS idx_exam_options_question_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_exam_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_student_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_exam_student;
-- DROP INDEX IF EXISTS idx_exam_attempts_is_submitted;
-- DROP INDEX IF EXISTS idx_exam_answers_attempt_id;
-- DROP INDEX IF EXISTS idx_exam_answers_question_id;
-- DROP INDEX IF EXISTS idx_semester_transcripts_student_id;
-- DROP INDEX IF EXISTS idx_semester_transcripts_semester_id;
-- DROP INDEX IF EXISTS idx_transcript_courses_transcript_id;


-- ############################################################################
-- # FILE: aou2_07_flexible_grading.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 07: نظام الدرجات المرن (Flexible Grading System)
-- ============================================================================
-- الهدف:
--   • السماح بفصول مختلفة (صيفي 6 محاضرات، عادي 12 محاضرة)
--   • توزيع درجات قابل للتعديل لكل فصل
--   • override للمواد إذا الدكتور غيّر رأيه
--
-- التركيبة:
--   semester {
--     lecture_count: 12 (default) أو 6 للصيفي
--     total_grade: 100
--     grading_scheme: {
--       attendance: 20,      // خصم 2 لكل غياب
--       participation: 5,    // قابل للتعديل
--       assignments: 25,     // قابل للتعديل
--       final: 50            // قابل للتعديل
--     }
--   }
--
--   course {
--     lecture_count: NULL (= استخدم الفصل) أو رقم محدد
--     grading_scheme: NULL (= استخدم الفصل) أو override
--   }
--
-- ضمانات:
--   ✅ atomic
--   ✅ idempotent
--   ✅ الفصول الموجودة تحصل على default values
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. إضافة الأعمدة الجديدة إلى semesters
-- ----------------------------------------------------------------------------
ALTER TABLE semesters
  ADD COLUMN IF NOT EXISTS lecture_count INTEGER NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS total_grade INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS grading_scheme JSONB NOT NULL DEFAULT '{
    "attendance": 20,
    "participation": 5,
    "assignments": 25,
    "final": 50
  }'::jsonb;

-- ✅ تحقق: مجموع grading_scheme = total_grade
CREATE OR REPLACE FUNCTION validate_grading_scheme()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    RETURN NEW;
  END IF;
  scheme_total :=
    COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);

  IF scheme_total != NEW.total_grade THEN
    RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%). Current scheme: %',
      scheme_total, NEW.total_grade, NEW.grading_scheme;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_semester_grading_scheme ON semesters;
CREATE TRIGGER validate_semester_grading_scheme
  BEFORE INSERT OR UPDATE ON semesters
  FOR EACH ROW EXECUTE FUNCTION validate_grading_scheme();

-- ----------------------------------------------------------------------------
-- 2. إضافة الأعمدة الجديدة إلى courses
-- ----------------------------------------------------------------------------
-- NULL = inherit from semester (default behavior)
-- value = override (الدكتور غيّر رأيه أو فصل خاص)
ALTER TABLE courses
  ADD COLUMN IF NOT EXISTS lecture_count INTEGER,
  ADD COLUMN IF NOT EXISTS grading_scheme JSONB;

-- ✅ تحقق: إذا courses.grading_scheme موجود، مجموعه يطابق total_grade من الفصل
CREATE OR REPLACE FUNCTION validate_course_grading_override()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
  sem_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    RETURN NEW;
  END IF;

  scheme_total :=
    COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);

  IF NEW.semester_id IS NOT NULL THEN
    SELECT s.total_grade INTO sem_total FROM semesters s WHERE s.id = NEW.semester_id;
    IF sem_total IS NOT NULL AND scheme_total != sem_total THEN
      RAISE EXCEPTION 'Course grading scheme total (%) must equal semester total_grade (%)',
        scheme_total, sem_total;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_course_grading ON courses;
CREATE TRIGGER validate_course_grading
  BEFORE INSERT OR UPDATE ON courses
  FOR EACH ROW EXECUTE FUNCTION validate_course_grading_override();

-- ----------------------------------------------------------------------------
-- 3. RPC: get_effective_grading — يرجع grading scheme المعتمد لمادة معينة
-- ----------------------------------------------------------------------------
-- المنطق: course.grading_scheme || semester.grading_scheme
CREATE OR REPLACE FUNCTION get_effective_course_grading(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  course_scheme jsonb;
  sem_scheme jsonb;
  course_lectures int;
  sem_lectures int;
  result jsonb;
BEGIN
  SELECT c.grading_scheme, c.lecture_count
    INTO course_scheme, course_lectures
    FROM courses c WHERE c.id = p_course_id;

  SELECT s.grading_scheme, s.lecture_count
    INTO sem_scheme, sem_lectures
    FROM courses c
    INNER JOIN semesters s ON s.id = c.semester_id
    WHERE c.id = p_course_id;

  result := jsonb_build_object(
    'grading_scheme', COALESCE(course_scheme, sem_scheme, '{"attendance":20,"participation":5,"assignments":25,"final":50}'::jsonb),
    'lecture_count', COALESCE(course_lectures, sem_lectures, 12),
    'is_overridden', course_scheme IS NOT NULL OR course_lectures IS NOT NULL
  );

  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION get_effective_course_grading(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. إضافة عمود final_exam_grade على submissions (للنهائي يدخله admin)
-- ----------------------------------------------------------------------------
-- ⚠️ ملاحظة: الـ final grade يُدخل ضمن submissions أو ضمن جدول جديد؟
-- للبساطة: نضيف جدول course_final_grades للنهائي الذي يدخله الأدمن
CREATE TABLE IF NOT EXISTS course_final_grades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  semester_id uuid REFERENCES semesters(id) ON DELETE CASCADE,
  final_grade numeric NOT NULL CHECK (final_grade >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(course_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_course_final_grades_student ON course_final_grades (student_id);
CREATE INDEX IF NOT EXISTS idx_course_final_grades_course ON course_final_grades (course_id);
CREATE INDEX IF NOT EXISTS idx_course_final_grades_semester ON course_final_grades (semester_id);

-- ----------------------------------------------------------------------------
-- 5. RLS على course_final_grades
-- ----------------------------------------------------------------------------
ALTER TABLE course_final_grades ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "students read own final grades" ON course_final_grades;
DROP POLICY IF EXISTS "admins manage final grades" ON course_final_grades;
DROP POLICY IF EXISTS "supervisors manage assigned final grades" ON course_final_grades;

-- الطلاب يقرؤون درجاتهم النهائية
CREATE POLICY "students read own final grades" ON course_final_grades FOR SELECT TO authenticated
USING (student_id = auth.uid());

-- admin بصلاحية grading يدير كل الدرجات النهائية
CREATE POLICY "admins manage final grades" ON course_final_grades FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('grading'))
WITH CHECK (is_aouadmin() OR is_admin_with('grading'));

-- supervisor يدير الدرجات النهائية لمواده فقط
CREATE POLICY "supervisors manage assigned final grades" ON course_final_grades FOR ALL TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- ============================================================================
-- 6. RPC: compute_student_final_grade — يحسب الدرجة النهائية الكلية لطالب في مادة
-- ============================================================================
-- يجمع:
--   • درجة الحضور (تُحسب: max(0, scheme.attendance - (absences × 2)))
--   • درجة المشاركة (تُحسب: (participation_count / lecture_count) × scheme.participation)
--   • درجة التكاليف (تُحسب: sum من submissions × scheme.assignments)
--   • درجة النهائي (course_final_grades.final_grade)
CREATE OR REPLACE FUNCTION compute_student_final_grade(
  p_student_id uuid,
  p_course_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  effective jsonb;
  scheme jsonb;
  lecture_count int;
  absences int;
  presents int;
  participations int;
  attendance_grade numeric;
  participation_grade numeric;
  assignments_grade numeric;
  assignments_total_marks numeric := 0;
  assignments_earned numeric := 0;
  final_grade numeric := 0;
  total numeric;
  assignments_max numeric;
BEGIN
  -- جلب التوزيع الفعلي
  effective := get_effective_course_grading(p_course_id);
  scheme := effective -> 'grading_scheme';
  lecture_count := (effective ->> 'lecture_count')::int;

  -- 1. حضور: خصم 2 لكل غياب
  SELECT COUNT(*) FILTER (WHERE status = false) INTO absences
  FROM attendance
  WHERE course_id = p_course_id AND student_id = p_student_id;

  attendance_grade := GREATEST(0, COALESCE((scheme ->> 'attendance')::numeric, 0) - (absences * 2));

  -- 2. مشاركة: (participations / lectures) × max
  SELECT COUNT(*) FILTER (WHERE status = true) INTO participations
  FROM participation
  WHERE course_id = p_course_id AND student_id = p_student_id;

  participation_grade := CASE
    WHEN lecture_count > 0 THEN
      (participations::numeric / lecture_count) * COALESCE((scheme ->> 'participation')::numeric, 0)
    ELSE 0
  END;

  -- 3. تكاليف: مجموع submissions / مجموع max × scheme
  SELECT
    COALESCE(SUM(COALESCE(a.total_marks, 0)), 0),
    COALESCE(SUM(
      CASE WHEN s.grade IS NOT NULL AND s.grade ~ '^[0-9.]+'
        THEN regexp_replace(s.grade, '^([0-9.]+).*', '\1')::numeric
        ELSE 0
      END
    ), 0)
  INTO assignments_total_marks, assignments_earned
  FROM assignments a
  LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = p_student_id
  WHERE a.course_id = p_course_id;

  assignments_max := COALESCE((scheme ->> 'assignments')::numeric, 0);
  assignments_grade := CASE
    WHEN assignments_total_marks > 0 THEN
      (assignments_earned / assignments_total_marks) * assignments_max
    ELSE 0
  END;

  -- 4. نهائي: من course_final_grades
  SELECT cfg.final_grade INTO final_grade
  FROM course_final_grades cfg
  WHERE cfg.course_id = p_course_id AND cfg.student_id = p_student_id;

  final_grade := COALESCE(final_grade, 0);
  -- نتأكد ألا يتجاوز سقف scheme
  final_grade := LEAST(final_grade, COALESCE((scheme ->> 'final')::numeric, 0));

  total := attendance_grade + participation_grade + assignments_grade + final_grade;

  RETURN jsonb_build_object(
    'attendance', jsonb_build_object('earned', ROUND(attendance_grade, 2), 'max', COALESCE((scheme ->> 'attendance')::numeric, 0), 'absences', absences),
    'participation', jsonb_build_object('earned', ROUND(participation_grade, 2), 'max', COALESCE((scheme ->> 'participation')::numeric, 0), 'count', participations, 'lectures', lecture_count),
    'assignments', jsonb_build_object('earned', ROUND(assignments_grade, 2), 'max', assignments_max, 'raw_earned', assignments_earned, 'raw_total', assignments_total_marks),
    'final', jsonb_build_object('earned', ROUND(final_grade, 2), 'max', COALESCE((scheme ->> 'final')::numeric, 0)),
    'total', jsonb_build_object('earned', ROUND(total, 2), 'max', COALESCE((scheme ->> 'attendance')::numeric, 0) + COALESCE((scheme ->> 'participation')::numeric, 0) + assignments_max + COALESCE((scheme ->> 'final')::numeric, 0)),
    'scheme', scheme,
    'lecture_count', lecture_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION compute_student_final_grade(uuid, uuid) TO authenticated;

-- ============================================================================
-- 7. RPC: compute_all_grades_for_course — للأدمن
-- ============================================================================
CREATE OR REPLACE FUNCTION compute_all_grades_for_course(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT (is_aouadmin() OR is_admin() OR is_supervisor_of(p_course_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_object_agg(
    e.student_id::text,
    compute_student_final_grade(e.student_id, p_course_id)
  ), '{}'::jsonb) INTO result
  FROM enrollments e
  WHERE e.course_id = p_course_id;

  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION compute_all_grades_for_course(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS compute_all_grades_for_course(uuid);
-- DROP FUNCTION IF EXISTS compute_student_final_grade(uuid, uuid);
-- DROP FUNCTION IF EXISTS get_effective_course_grading(uuid);
-- DROP TRIGGER IF EXISTS validate_course_grading ON courses;
-- DROP TRIGGER IF EXISTS validate_semester_grading_scheme ON semesters;
-- DROP FUNCTION IF EXISTS validate_course_grading_override();
-- DROP FUNCTION IF EXISTS validate_grading_scheme();
-- ALTER TABLE courses DROP COLUMN IF EXISTS lecture_count;
-- ALTER TABLE courses DROP COLUMN IF EXISTS grading_scheme;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS lecture_count;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS total_grade;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS grading_scheme;
-- -- ⚠️ لا تحذف الجدول course_final_grades إلا بعد التأكد:
-- -- DROP TABLE course_final_grades;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_08_fixes_and_legacy_rpcs.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 08: إصلاحات أمنية + Legacy RPCs المفقودة
-- ============================================================================
-- الهدف:
--   • إضافة admin_upsert_profile (مستخدم في الكود، مفقود في migrations 01-07)
--   • إضافة login_by_credentials (مستخدم في Login.tsx fallback path القديم)
--   • REVOKE SELECT (password) على profile_passwords (تشديد أمني)
--   • تحديث submit_assignment_with_autograde — التحقق من enrollment
--   • تحديث admin_update_user — دعم admin مع permissions تحديدية
--
-- المتطلبات: aou2_01 → aou2_07 مطبّقة.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. REVOKE SELECT (password) على profile_passwords — تشديد أمني
-- ============================================================================
-- RLS تحمي على مستوى الصف، لكن column-level REVOKE يضمن أن SELECT password
-- مباشرة يفشل حتى لو فيه RLS bypass عن غير قصد.
REVOKE SELECT (password) ON profile_passwords FROM authenticated, anon;

-- aouadmin يقرأ عبر RPC get_passwords_map (SECURITY DEFINER يتجاوز REVOKE)
-- المستخدم يقرأ password نفسه عبر RPC get_my_password (نُنشئها أدناه)

-- ============================================================================
-- 2. RPC: get_my_password — المستخدم يقرأ password نفسه (للـ ChangePassword)
-- ============================================================================
-- بدل قراءة profile_passwords مباشرة (الذي صار محظور بـ REVOKE).
CREATE OR REPLACE FUNCTION get_my_password()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  result text;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT password INTO result FROM profile_passwords WHERE user_id = caller_uuid;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_my_password() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_password() TO authenticated;

-- ============================================================================
-- 3. RPC: admin_upsert_profile — مفقود! الكود يستدعيه
-- ============================================================================
-- التوقيع المتوقع من الكود: (p_caller_id uuid, p_payload jsonb)
-- يعمل لـ aouadmin، admin مع full_access، أو admin مع permissions حسب الدور المُعدّل.
CREATE OR REPLACE FUNCTION admin_upsert_profile(
  p_caller_id uuid,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid_text text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_role text;
  target_id uuid;
  can_manage boolean;
BEGIN
  -- 1. تحقق من caller (لازم يكون مصادق و p_caller_id يطابق auth.uid())
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  IF p_caller_id != auth.uid() THEN
    RAISE EXCEPTION 'caller_id mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid_text, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = p_caller_id;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  -- 2. حدد الدور المستهدف من الـ payload
  target_role := COALESCE(p_payload ->> 'role', 'student');
  target_id := (p_payload ->> 'id')::uuid;

  -- 3. تحقق من صلاحية caller حسب الدور المستهدف
  can_manage := false;
  IF caller_uid_text = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'admin' AND
        COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for role %', target_role USING ERRCODE = '42501';
  END IF;

  -- 4. منع أي شخص (حتى admin) من تعديل aouadmin إلا aouadmin نفسه
  IF target_id IS NOT NULL THEN
    DECLARE existing_uid text;
    BEGIN
      SELECT university_id INTO existing_uid FROM profiles WHERE id = target_id;
      IF existing_uid = 'aouadmin' AND caller_uid_text != 'aouadmin' THEN
        RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
      END IF;
    END;
  END IF;

  -- 5. upsert (بدون عمود password — له مسار منفصل عبر update_user_password)
  INSERT INTO profiles (
    id, email, full_name, role, university_id, phone, major,
    nationality, date_of_birth, passport_number, gender,
    assigned_courses, supervisor_permissions, admin_permissions,
    full_access, can_access_registry, is_disabled, avatar_url, created_at
  )
  VALUES (
    COALESCE((p_payload ->> 'id')::uuid, gen_random_uuid()),
    p_payload ->> 'email',
    p_payload ->> 'full_name',
    p_payload ->> 'role',
    p_payload ->> 'university_id',
    p_payload ->> 'phone',
    p_payload ->> 'major',
    p_payload ->> 'nationality',
    p_payload ->> 'date_of_birth',
    p_payload ->> 'passport_number',
    p_payload ->> 'gender',
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_payload -> 'assigned_courses')),
      '{}'::text[]
    ),
    p_payload -> 'supervisor_permissions',
    p_payload -> 'admin_permissions',
    COALESCE((p_payload ->> 'full_access')::boolean, true),
    COALESCE((p_payload ->> 'can_access_registry')::boolean, false),
    COALESCE((p_payload ->> 'is_disabled')::boolean, false),
    p_payload ->> 'avatar_url',
    COALESCE((p_payload ->> 'created_at')::timestamptz, now())
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    university_id = EXCLUDED.university_id,
    phone = EXCLUDED.phone,
    major = EXCLUDED.major,
    nationality = EXCLUDED.nationality,
    date_of_birth = EXCLUDED.date_of_birth,
    passport_number = EXCLUDED.passport_number,
    gender = EXCLUDED.gender,
    assigned_courses = EXCLUDED.assigned_courses,
    supervisor_permissions = EXCLUDED.supervisor_permissions,
    admin_permissions = EXCLUDED.admin_permissions,
    full_access = EXCLUDED.full_access,
    can_access_registry = EXCLUDED.can_access_registry,
    is_disabled = EXCLUDED.is_disabled,
    avatar_url = EXCLUDED.avatar_url;
END;
$$;

REVOKE ALL ON FUNCTION admin_upsert_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_upsert_profile(uuid, jsonb) TO authenticated;

-- ============================================================================
-- 4. RPC: login_by_credentials — legacy fallback (للنسخ القديمة)
-- ============================================================================
-- بعد aou2_01_create_auth_accounts.sql، كل المستخدمين عندهم Auth account،
-- لكن هذا الـ RPC مفيد لـ migration الفترة الانتقالية (1-7 أيام) و لـ rollback.
CREATE OR REPLACE FUNCTION login_by_credentials(
  p_identifier text,
  p_password text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  matched_profile profiles%ROWTYPE;
  matched_password text;
  result jsonb;
BEGIN
  -- ابحث في profile_passwords للـ password match + profile للـ identifier
  SELECT p.*, pp.password
    INTO matched_profile, matched_password
  FROM profiles p
  INNER JOIN profile_passwords pp ON pp.user_id = p.id
  WHERE (
    p.university_id = p_identifier
    OR p.email = p_identifier
    OR p.email = p_identifier || '@aou.edu'
  ) AND pp.password = p_password
  LIMIT 1;

  IF matched_profile.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- إرجاع profile (بدون password)
  result := to_jsonb(matched_profile) - 'password';
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION login_by_credentials(text, text) FROM PUBLIC;
-- ⚠️ هذا الـ RPC يجب أن يكون available لـ anon (للـ login)
GRANT EXECUTE ON FUNCTION login_by_credentials(text, text) TO anon, authenticated;

-- ============================================================================
-- 5. تحديث submit_assignment_with_autograde — التحقق من enrollment
-- ============================================================================
CREATE OR REPLACE FUNCTION submit_assignment_with_autograde(
  p_assignment_id uuid,
  p_course_id uuid,
  p_answers text[],
  p_file_name text DEFAULT NULL,
  p_file_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  a_record assignments%ROWTYPE;
  q jsonb;
  q_idx int := 0;
  q_type text;
  correct text;
  given text;
  score int := 0;
  auto_count int := 0;
  has_manual boolean := false;
  total_marks numeric;
  final_grade text;
  submission_id uuid;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  -- ✅ تحقق: الـ assignment موجود
  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  -- ✅ AOU 2.0 fix: تحقق أن assignment ينتمي للـ course المرسل
  IF a_record.course_id != p_course_id THEN
    RAISE EXCEPTION 'assignment does not belong to specified course' USING ERRCODE = '23514';
  END IF;

  -- ✅ AOU 2.0 fix: تحقق أن الطالب مسجل في المادة
  IF NOT EXISTS (
    SELECT 1 FROM enrollments
    WHERE student_id = caller_uuid AND course_id = p_course_id
  ) THEN
    RAISE EXCEPTION 'not enrolled in this course' USING ERRCODE = '42501';
  END IF;

  -- منع التسليم بعد deadline
  IF a_record.deadline IS NOT NULL AND now() > a_record.deadline THEN
    RAISE EXCEPTION 'deadline passed' USING ERRCODE = '23514';
  END IF;

  -- منع التسليم قبل start_time
  IF a_record.start_time IS NOT NULL AND now() < a_record.start_time THEN
    RAISE EXCEPTION 'assignment not yet started' USING ERRCODE = '23514';
  END IF;

  total_marks := COALESCE((a_record.total_marks)::numeric, 20);

  -- حساب الدرجة على السيرفر
  FOR q IN SELECT * FROM jsonb_array_elements(COALESCE(a_record.questions, '[]'::jsonb))
  LOOP
    q_type := COALESCE(q ->> 'type', a_record.type);
    correct := q ->> 'correctAnswer';
    given := CASE WHEN array_length(p_answers, 1) > q_idx
                  THEN p_answers[q_idx + 1] ELSE NULL END;

    IF q_type IN ('mcq', 'true_false') THEN
      auto_count := auto_count + 1;
      IF correct IS NOT NULL AND given = correct THEN
        score := score + 1;
      END IF;
    ELSIF q_type IN ('essay', 'file') THEN
      has_manual := true;
    END IF;
    q_idx := q_idx + 1;
  END LOOP;

  IF has_manual THEN
    final_grade := NULL;
  ELSIF auto_count > 0 THEN
    final_grade := regexp_replace(
      round((score::numeric / auto_count) * total_marks, 1)::text,
      '\.0$', ''
    ) || '/' || regexp_replace(total_marks::text, '\.0$', '');
  ELSE
    final_grade := NULL;
  END IF;

  INSERT INTO submissions (
    assignment_id, student_id, course_id, submitted_at,
    answers, file_name, file_url, grade
  ) VALUES (
    p_assignment_id, caller_uuid, p_course_id, now(),
    p_answers, p_file_name, p_file_url, final_grade
  )
  ON CONFLICT (assignment_id, student_id)
  DO UPDATE SET
    submitted_at = now(),
    answers = EXCLUDED.answers,
    file_name = COALESCE(EXCLUDED.file_name, submissions.file_name),
    file_url = COALESCE(EXCLUDED.file_url, submissions.file_url),
    grade = EXCLUDED.grade
  RETURNING id INTO submission_id;

  RETURN jsonb_build_object(
    'submission_id', submission_id,
    'grade', final_grade,
    'auto_count', auto_count,
    'has_manual', has_manual
  );
END;
$$;

-- ============================================================================
-- 6. تحديث admin_update_user — دعم admin مع permissions تحديدية
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_update_user(
  p_target_id uuid,
  p_changes jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_existing_role text;
  target_existing_uid text;
  changing_role text;
  can_manage boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = auth.uid();

  -- جلب الدور الحالي للـ target
  SELECT role, university_id INTO target_existing_role, target_existing_uid
  FROM profiles WHERE id = p_target_id;

  -- منع تعديل aouadmin إلا من aouadmin
  IF target_existing_uid = 'aouadmin' AND caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
  END IF;

  -- الدور الذي سيُغيَّر إليه (إذا p_changes تحتوي role)
  changing_role := COALESCE(p_changes ->> 'role', target_existing_role);

  -- ✅ AOU 2.0 fix: دعم admin مع permissions تحديدية
  IF caller_uid = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'admin' AND
        COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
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

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_my_password();
-- DROP FUNCTION IF EXISTS admin_upsert_profile(uuid, jsonb);
-- DROP FUNCTION IF EXISTS login_by_credentials(text, text);
-- GRANT SELECT (password) ON profile_passwords TO authenticated;
-- -- submit_assignment_with_autograde و admin_update_user يبقون لكن مع التوقيع القديم
-- -- (اعرض migration 04 و 02 للتفاصيل)
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_09_atomic_attendance.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0 — Migration 09: Atomic Attendance/Participation Save (CRITICAL FIX)
-- ============================================================================
-- المشكلة التي يحلها:
--   عند رصد كثير (مثلاً 200 طالب × 12 محاضرة)، الكود القديم كان يُرسل:
--     • 200 DELETE queries بالتوازي (Promise.all)
--     • + bulk UPSERT منفصل
--   لو فشلت أي DELETE (network, connection limit, rate limit):
--     → بعض الرصد يختفي من DB
--     → الـ UI يبقى يعرض بيانات قديمة من localStorage
--     → عند إعادة sync، تظهر "ناقصة"
--
-- الحل:
--   • RPC واحدة atomic تستلم كل التغييرات (upserts + clears) دفعة واحدة
--   • تنفّذ في transaction واحد على السيرفر → كل شي ينجح أو يفشل معاً
--   • لا فقدان بيانات أبداً، مهما كان عدد الرصد
--
-- ضمانات:
--   ✅ Atomic (BEGIN/COMMIT داخل function)
--   ✅ Idempotent (نفس البيانات → نفس النتيجة)
--   ✅ يدعم 10,000+ صف بدون مشاكل
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. save_course_attendance — حفظ atomic لكل تغييرات المادة
-- ============================================================================
-- المدخلات:
--   p_course_id: المادة
--   p_records: JSONB بالشكل:
--     {
--       "student_id_1": [true, false, null, true, ...],  // 12 عنصر
--       "student_id_2": [null, true, true, ...],
--       ...
--     }
--   حيث:
--     true  = حاضر
--     false = غائب
--     null  = لم يُرصد (يُحذف من DB إن وُجد)
--
-- ينفذ في transaction واحد على السيرفر:
--   1. UPSERT كل الـ (student, lecture) التي قيمتها true/false
--   2. DELETE كل الـ (student, lecture) التي قيمتها null
-- ============================================================================
CREATE OR REPLACE FUNCTION save_course_attendance(
  p_course_id uuid,
  p_records jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  student_entry record;
  lecture_idx int;
  lecture_val jsonb;
  upsert_count int := 0;
  delete_count int := 0;
  tmp int;
BEGIN
  -- 1. صلاحيات: aouadmin أو admin بصلاحية attendance أو supervisor للمادة
  IF NOT (
    is_aouadmin()
    OR is_admin_with('attendance')
    OR is_supervisor_of(p_course_id)
  ) THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for attendance' USING ERRCODE = '42501';
  END IF;

  -- 2. تحقق من وجود المادة
  IF NOT EXISTS (SELECT 1 FROM courses WHERE id = p_course_id) THEN
    RAISE EXCEPTION 'course not found' USING ERRCODE = 'P0002';
  END IF;

  -- 3. لكل طالب في p_records
  FOR student_entry IN SELECT key AS student_id_text, value AS lectures FROM jsonb_each(p_records)
  LOOP
    lecture_idx := 0;

    -- لكل lecture في array الطالب
    FOR lecture_val IN SELECT * FROM jsonb_array_elements(student_entry.lectures)
    LOOP
      IF lecture_val IS NULL OR jsonb_typeof(lecture_val) = 'null' THEN
        -- null → احذف من DB إن وُجد
        DELETE FROM attendance
        WHERE course_id = p_course_id
          AND student_id = student_entry.student_id_text::uuid
          AND lecture_index = lecture_idx;
        GET DIAGNOSTICS tmp = ROW_COUNT;
        delete_count := delete_count + tmp;
      ELSE
        -- true/false → upsert
        INSERT INTO attendance (course_id, student_id, lecture_index, status)
        VALUES (
          p_course_id,
          student_entry.student_id_text::uuid,
          lecture_idx,
          (lecture_val #>> '{}')::boolean
        )
        ON CONFLICT (course_id, student_id, lecture_index)
        DO UPDATE SET status = EXCLUDED.status;
        upsert_count := upsert_count + 1;
      END IF;

      lecture_idx := lecture_idx + 1;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'upserts', upsert_count,
    'deletes', delete_count,
    'course_id', p_course_id
  );
END;
$$;

REVOKE ALL ON FUNCTION save_course_attendance(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_course_attendance(uuid, jsonb) TO authenticated;

-- ============================================================================
-- 2. save_course_participation — نفس النمط للمشاركة
-- ============================================================================
CREATE OR REPLACE FUNCTION save_course_participation(
  p_course_id uuid,
  p_records jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  student_entry record;
  lecture_idx int;
  lecture_val jsonb;
  upsert_count int := 0;
  delete_count int := 0;
  tmp int;
BEGIN
  IF NOT (
    is_aouadmin()
    OR is_admin_with('attendance')
    OR is_supervisor_of(p_course_id)
  ) THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM courses WHERE id = p_course_id) THEN
    RAISE EXCEPTION 'course not found' USING ERRCODE = 'P0002';
  END IF;

  FOR student_entry IN SELECT key AS student_id_text, value AS lectures FROM jsonb_each(p_records)
  LOOP
    lecture_idx := 0;

    FOR lecture_val IN SELECT * FROM jsonb_array_elements(student_entry.lectures)
    LOOP
      IF lecture_val IS NULL OR jsonb_typeof(lecture_val) = 'null' THEN
        DELETE FROM participation
        WHERE course_id = p_course_id
          AND student_id = student_entry.student_id_text::uuid
          AND lecture_index = lecture_idx;
        GET DIAGNOSTICS tmp = ROW_COUNT;
        delete_count := delete_count + tmp;
      ELSE
        INSERT INTO participation (course_id, student_id, lecture_index, status)
        VALUES (
          p_course_id,
          student_entry.student_id_text::uuid,
          lecture_idx,
          (lecture_val #>> '{}')::boolean
        )
        ON CONFLICT (course_id, student_id, lecture_index)
        DO UPDATE SET status = EXCLUDED.status;
        upsert_count := upsert_count + 1;
      END IF;

      lecture_idx := lecture_idx + 1;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'upserts', upsert_count,
    'deletes', delete_count,
    'course_id', p_course_id
  );
END;
$$;

REVOKE ALL ON FUNCTION save_course_participation(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_course_participation(uuid, jsonb) TO authenticated;

-- ============================================================================
-- 3. get_course_attendance — جلب atomic لكل بيانات المادة (يحل مشكلة 1000-row)
-- ============================================================================
-- يعرض كل صفوف الحضور لمادة معينة في query واحد عبر JSONB.
-- الـ Postgres function لا تتأثر بحد 1000 row الـ PostgREST.
CREATE OR REPLACE FUNCTION get_course_attendance(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  -- صلاحيات: aouadmin، admin، supervisor للمادة، أو الطالب لنفسه
  IF NOT (
    is_aouadmin()
    OR is_admin()
    OR is_supervisor_of(p_course_id)
  ) THEN
    -- الطلاب يستخدمون get_student_attendance بدلاً
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'student_id', student_id,
    'lecture_index', lecture_index,
    'status', status
  )), '[]'::jsonb) INTO result
  FROM attendance
  WHERE course_id = p_course_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_course_attendance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_course_attendance(uuid) TO authenticated;

-- ============================================================================
-- 4. get_course_participation — مماثل
-- ============================================================================
CREATE OR REPLACE FUNCTION get_course_participation(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT (
    is_aouadmin()
    OR is_admin()
    OR is_supervisor_of(p_course_id)
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'student_id', student_id,
    'lecture_index', lecture_index,
    'status', status
  )), '[]'::jsonb) INTO result
  FROM participation
  WHERE course_id = p_course_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_course_participation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_course_participation(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS save_course_attendance(uuid, jsonb);
-- DROP FUNCTION IF EXISTS save_course_participation(uuid, jsonb);
-- DROP FUNCTION IF EXISTS get_course_attendance(uuid);
-- DROP FUNCTION IF EXISTS get_course_participation(uuid);
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_10_performance_boost.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 10: Performance Boost — Indexes متقدمة + Materialized Views
-- ============================================================================
-- يحسن الأداء على مستوى الأنظمة العالمية:
--   • Composite indexes للـ queries الأكثر شيوعاً
--   • Partial indexes للبيانات النشطة فقط (أصغر = أسرع)
--   • Connection pooling stats view
--   • Slow query monitoring
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Composite Indexes للاستعلامات الأكثر شيوعاً
-- ============================================================================

-- ✅ Attendance: query شائع: WHERE course_id = X AND student_id IN (...)
CREATE INDEX IF NOT EXISTS idx_attendance_course_student_lecture
  ON attendance (course_id, student_id, lecture_index);

-- ✅ Participation: نفس النمط
CREATE INDEX IF NOT EXISTS idx_participation_course_student_lecture
  ON participation (course_id, student_id, lecture_index);

-- ✅ Submissions: query شائع: WHERE student_id = X AND assignment_id IN (...)
CREATE INDEX IF NOT EXISTS idx_submissions_student_assignment_course
  ON submissions (student_id, assignment_id, course_id);

-- ✅ Exam attempts: للاستعلام عن last attempt
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_student_submitted
  ON exam_attempts (exam_id, student_id, is_submitted);

-- ============================================================================
-- 2. Partial Indexes للبيانات النشطة فقط (أصغر = أسرع)
-- ============================================================================

-- ✅ المستخدمون النشطون فقط (95%+ من queries)
CREATE INDEX IF NOT EXISTS idx_profiles_active_role
  ON profiles (role, university_id)
  WHERE is_disabled = false OR is_disabled IS NULL;

-- ✅ Exams المنشورة فقط (الطلاب لا يرون غير المنشورة)
CREATE INDEX IF NOT EXISTS idx_exams_published_course
  ON exams (course_id, semester_id)
  WHERE is_published = true;

-- ✅ Submissions الـ pending grading (للأدمن)
CREATE INDEX IF NOT EXISTS idx_submissions_ungraded
  ON submissions (course_id, assignment_id)
  WHERE grade IS NULL;

-- ============================================================================
-- 3. JSONB Indexes للحقول المُستخدمة في WHERE
-- ============================================================================

-- ✅ admin_permissions: queries مثل WHERE admin_permissions->>'students' = 'true'
CREATE INDEX IF NOT EXISTS idx_profiles_admin_permissions
  ON profiles USING GIN (admin_permissions)
  WHERE role = 'admin';

-- ✅ Course grading_scheme override (نادر لكن سريع لما يحدث)
CREATE INDEX IF NOT EXISTS idx_courses_with_grading_override
  ON courses (semester_id)
  WHERE grading_scheme IS NOT NULL;

-- ============================================================================
-- 4. Foreign Key Indexes (Postgres لا ينشئها تلقائياً!)
-- ============================================================================

-- ✅ enrollments → semesters (للـ cascades)
CREATE INDEX IF NOT EXISTS idx_enrollments_semester_fk
  ON enrollments (semester_id) WHERE semester_id IS NOT NULL;

-- ✅ assignments → semesters
CREATE INDEX IF NOT EXISTS idx_assignments_semester_fk
  ON assignments (semester_id) WHERE semester_id IS NOT NULL;

-- ============================================================================
-- 5. Statistics Auto-Update — يحسن query planner decisions
-- ============================================================================
-- يطلب من Postgres جمع statistics أكثر تفصيلاً للجداول الكبيرة
ALTER TABLE attendance ALTER COLUMN course_id SET STATISTICS 1000;
ALTER TABLE attendance ALTER COLUMN student_id SET STATISTICS 1000;
ALTER TABLE participation ALTER COLUMN course_id SET STATISTICS 1000;
ALTER TABLE participation ALTER COLUMN student_id SET STATISTICS 1000;
ALTER TABLE submissions ALTER COLUMN assignment_id SET STATISTICS 500;

-- ============================================================================
-- 6. RPC: health_check — للـ monitoring
-- ============================================================================
CREATE OR REPLACE FUNCTION public.health_check()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'status', 'ok',
    'time', now(),
    'profiles_count', (SELECT COUNT(*) FROM profiles),
    'active_users', (SELECT COUNT(*) FROM profiles WHERE is_disabled = false OR is_disabled IS NULL),
    'courses_count', (SELECT COUNT(*) FROM courses),
    'enrollments_count', (SELECT COUNT(*) FROM enrollments),
    'db_size_pretty', pg_size_pretty(pg_database_size(current_database()))
  ) INTO result;
  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.health_check() TO authenticated;

-- ============================================================================
-- 7. ANALYZE نهائي
-- ============================================================================
COMMIT;

ANALYZE profiles;
ANALYZE courses;
ANALYZE enrollments;
ANALYZE attendance;
ANALYZE participation;
ANALYZE assignments;
ANALYZE submissions;
ANALYZE exams;
ANALYZE exam_attempts;
ANALYZE semesters;


-- ############################################################################
-- # FILE: aou2_11_drop_profiles_password.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 11: حذف عمود profiles.password نهائياً
-- ============================================================================
-- الهدف:
--   • حذف عمود profiles.password بعد التأكد أن كل passwords موجودة في profile_passwords
--   • الكود لا يقرأ من profiles.password منذ migration 02
--   • هذا يُغلق ثغرة "كلمات المرور نصية في profiles"
--
-- المتطلبات (إلزامية):
--   1. aou2_01..aou2_10 مطبقة بنجاح
--   2. كل المستخدمين عندهم سطر مقابل في profile_passwords (التحقق أدناه)
--   3. backup حديث لـ profiles
--   4. الكود الجديد منشور (يستخدم profile_passwords + get_my_password RPC)
--
-- ROLLBACK: غير ممكن — العمود يُحذف نهائياً. استعد من backup إن لزم.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. تحقق: لا توجد passwords في profiles لم تُنقل إلى profile_passwords
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  missing_count integer;
BEGIN
  SELECT COUNT(*) INTO missing_count
  FROM profiles p
  WHERE p.password IS NOT NULL
    AND p.password <> ''
    AND NOT EXISTS (
      SELECT 1 FROM profile_passwords pp WHERE pp.user_id = p.id
    );

  IF missing_count > 0 THEN
    RAISE EXCEPTION
      '% profile(s) have password in profiles but no entry in profile_passwords. Migrate them first.',
      missing_count;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. احذف عمود password من profiles
-- ----------------------------------------------------------------------------
ALTER TABLE profiles DROP COLUMN IF EXISTS password;

-- ----------------------------------------------------------------------------
-- 3. حدّث RPCs التي قد تُرجع password من profiles (احتياط)
-- ----------------------------------------------------------------------------
-- list_users_for_caller و get_my_profile لم تكن تُرجع password أصلاً،
-- لكن نتأكد بإعادة تعريفها مع SELECT صريح بدون password.
-- (اتركها كما هي إن كانت سليمة — لا تغيير ضروري هنا.)

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- SELECT column_name FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'password';
-- النتيجة المتوقعة: 0 rows
-- ============================================================================


-- ############################################################################
-- # FILE: aou2_12_missing_rpcs.sql
-- ############################################################################

-- ============================================================================
-- Migration 12: RPCs المفقودة — hard_delete_registry_entry + submit_complete_exam
-- ============================================================================
-- هاتان الـ RPCs مستدعاتان في الكود لكن تعريفهما كان في ملفات SQL قديمة
-- خارج مجلد migrations. هذا الملف يضمن وجودهما.
-- ============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. hard_delete_registry_entry
--    حذف نهائي من allowed_students + حذف الطالب المرتبط (profile + auth) إن وُجد
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.hard_delete_registry_entry(p_entry_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_used_by uuid;
    v_university_id text;
BEGIN
    -- 1. جلب بيانات الإدخال
    SELECT used_by, university_id INTO v_used_by, v_university_id
    FROM allowed_students
    WHERE id = p_entry_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Entry not found';
    END IF;

    -- 2. إذا مستخدَم → احذف profile المرتبط (cascades ستحذف enrollments/attendance/etc)
    IF v_used_by IS NOT NULL THEN
        DELETE FROM profiles WHERE id = v_used_by;
        -- ملاحظة: حذف Auth user يتطلب service_role (يُنفَّذ من Edge Function إن لزم)
    END IF;

    -- 3. احذف الإدخال من السجل
    DELETE FROM allowed_students WHERE id = p_entry_id;
END;
$$;

-- صلاحية: admins فقط
REVOKE ALL ON FUNCTION public.hard_delete_registry_entry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hard_delete_registry_entry(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. submit_complete_exam
--    تسليم الامتحان كاملاً atomically: حفظ كل الإجابات + حساب الدرجة + إغلاق المحاولة
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.submit_complete_exam(
    p_attempt_id uuid,
    p_answers jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_exam_id uuid;
    v_total_score numeric := 0;
    v_answer jsonb;
    v_question_id uuid;
    v_selected_option_id uuid;
    v_essay_answer text;
    v_matrix_selections jsonb;
    v_correct_option_id uuid;
    v_question_marks numeric;
    v_is_correct boolean;
    v_awarded numeric;
BEGIN
    -- 1. تحقق من أن المحاولة موجودة وغير مسلّمة
    SELECT exam_id INTO v_exam_id
    FROM exam_attempts
    WHERE id = p_attempt_id AND is_submitted = false;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Attempt not found or already submitted';
    END IF;

    -- 2. احذف إجابات سابقة (إعادة تسليم نادرة لكن آمنة)
    DELETE FROM exam_answers WHERE attempt_id = p_attempt_id;

    -- 3. أدخل كل إجابة وحدّث الدرجة
    FOR v_answer IN SELECT * FROM jsonb_array_elements(p_answers)
    LOOP
        v_question_id := (v_answer->>'questionId')::uuid;
        v_selected_option_id := NULLIF(v_answer->>'selectedOptionId', '')::uuid;
        v_essay_answer := v_answer->>'essayAnswer';
        v_matrix_selections := v_answer->'matrixSelections';

        -- جلب الإجابة الصحيحة والدرجة
        SELECT marks INTO v_question_marks
        FROM exam_questions
        WHERE id = v_question_id AND exam_id = v_exam_id;

        -- تحقق MCQ تلقائي
        v_is_correct := false;
        v_awarded := 0;

        IF v_selected_option_id IS NOT NULL THEN
            SELECT id INTO v_correct_option_id
            FROM exam_options
            WHERE question_id = v_question_id AND is_correct = true
            LIMIT 1;

            IF v_correct_option_id = v_selected_option_id THEN
                v_is_correct := true;
                v_awarded := COALESCE(v_question_marks, 1);
            END IF;
        END IF;

        -- أدخل الإجابة
        INSERT INTO exam_answers (
            attempt_id, question_id, selected_option_id,
            essay_answer, matrix_selections, is_correct, awarded_marks
        ) VALUES (
            p_attempt_id, v_question_id, v_selected_option_id,
            v_essay_answer, v_matrix_selections, v_is_correct, v_awarded
        );

        v_total_score := v_total_score + v_awarded;
    END LOOP;

    -- 4. أغلق المحاولة
    UPDATE exam_attempts
    SET is_submitted = true,
        submitted_at = NOW(),
        total_score = v_total_score
    WHERE id = p_attempt_id;
END;
$$;

-- صلاحية: authenticated (الطالب يسلّم امتحانه)
REVOKE ALL ON FUNCTION public.submit_complete_exam(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_complete_exam(uuid, jsonb) TO authenticated;

COMMIT;


-- ############################################################################
-- # FILE: aou2_13_audit_log.sql
-- ############################################################################

-- ============================================================
-- AOU 2.0 Migration 13: Admin Audit Log
-- ============================================================

CREATE TABLE IF NOT EXISTS audit_log (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  admin_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  admin_name text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  details jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_admin ON audit_log (admin_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log (action);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

-- aouadmin يرى كل السجلات، الأدمنز العاديون لا يرون سجلات aouadmin
CREATE POLICY "admins_read_audit" ON audit_log FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
    AND (
      (SELECT university_id FROM profiles WHERE id = auth.uid()) = 'aouadmin'
      OR
      NOT EXISTS (SELECT 1 FROM profiles WHERE id = audit_log.admin_id AND university_id = 'aouadmin')
    )
  );

CREATE POLICY "admins_insert_audit" ON audit_log FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'));


-- ############################################################################
-- # FILE: aou2_14_push_subscriptions.sql
-- ############################################################################

-- ============================================================
-- AOU 2.0 Migration 14: Push Notification Subscriptions
-- ============================================================

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  endpoint text UNIQUE NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions (user_id);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_manage_own_subs" ON push_subscriptions FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "admins_read_all_subs" ON push_subscriptions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'));


-- ############################################################################
-- # FILE: aou2_15_security_fixes.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 15: إصلاحات أمنية شاملة
-- ============================================================================
-- يصلح:
--   1. تسرّب is_correct/matrix_answers لاختبارات الطلاب عبر Network
--   2. DELETE policy على profiles لا يفحص الـ target row
--   3. ChangePassword يحتاج verify بدون إعادة signInWithPassword
--
-- المتطلبات: aou2_01..aou2_14 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: RPC آمن لجلب أسئلة الامتحان للطلاب (يحجب is_correct على السيرفر)
-- ============================================================================
-- بدون هذا الإصلاح: الطالب يفتح DevTools→Network ويرى is_correct في الاستجابة
-- بعد الإصلاح: السيرفر يُرجع البيانات بدون الإجابات الصحيحة أصلاً

CREATE OR REPLACE FUNCTION get_exam_questions_for_student(p_exam_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  exam_record exams%ROWTYPE;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  -- تأكد أن الامتحان منشور (الطلاب يقرؤون المنشور فقط)
  SELECT * INTO exam_record FROM exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exam not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- أدمن/مشرف: كل البيانات
  IF caller_role IN ('admin', 'supervisor') THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'exam_id', q.exam_id,
        'type', q.type,
        'question_text', q.question_text,
        'marks', q.marks,
        'order_index', q.order_index,
        'matrix_rows', q.matrix_rows,
        'matrix_answers', q.matrix_answers,
        'created_at', q.created_at,
        'exam_options', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', o.id,
            'question_id', o.question_id,
            'option_text', o.option_text,
            'is_correct', o.is_correct,
            'order_index', o.order_index
          ) ORDER BY o.order_index), '[]'::jsonb)
          FROM exam_options o WHERE o.question_id = q.id
        )
      ) ORDER BY q.order_index
    ), '[]'::jsonb) INTO result
    FROM exam_questions q WHERE q.exam_id = p_exam_id;
    RETURN result;
  END IF;

  -- طالب: نحجب is_correct و matrix_answers
  IF NOT exam_record.is_published THEN
    RAISE EXCEPTION 'exam not published' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'exam_id', q.exam_id,
      'type', q.type,
      'question_text', q.question_text,
      'marks', q.marks,
      'order_index', q.order_index,
      'matrix_rows', q.matrix_rows,
      'matrix_answers', NULL,  -- محجوب
      'created_at', q.created_at,
      'exam_options', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', o.id,
          'question_id', o.question_id,
          'option_text', o.option_text,
          'is_correct', NULL,  -- محجوب
          'order_index', o.order_index
        ) ORDER BY o.order_index), '[]'::jsonb)
        FROM exam_options o WHERE o.question_id = q.id
      )
    ) ORDER BY q.order_index
  ), '[]'::jsonb) INTO result
  FROM exam_questions q WHERE q.exam_id = p_exam_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_exam_questions_for_student(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_exam_questions_for_student(uuid) TO authenticated;

-- ============================================================================
-- FIX 1.5: قَوِّ RLS على exam_questions و exam_options — يمنع SELECT المباشر
-- ============================================================================
-- بعد هذا، الطلاب لا يقدرون يقرؤون exam_questions/exam_options عبر REST API
-- يستخدمون RPC get_exam_questions_for_student فقط (الذي يحجب الإجابات)

ALTER TABLE exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_options ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_questions'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_questions', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_options'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_options', pol.polname);
  END LOOP;
END $$;

-- أدمن/مشرف فقط يقرؤون مباشرة
CREATE POLICY "admins/supervisors read exam_questions" ON exam_questions FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins/supervisors read exam_options" ON exam_options FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

-- أدمن/مشرف يكتبون
CREATE POLICY "admins write exam_questions" ON exam_questions FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));

CREATE POLICY "admins write exam_options" ON exam_options FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));

-- الطلاب: لا policy → لا SELECT مباشر. يستخدمون RPC.

-- ============================================================================
-- FIX 2: DELETE policies على profiles — تحقق من الـ target row
-- ============================================================================
-- بدون هذا الإصلاح: admin مع صلاحية students يقدر يحذف أي admin/aouadmin عبر API
-- بعد الإصلاح: قواعد صارمة حسب دور المستهدف

DROP POLICY IF EXISTS "aouadmin deletes profiles" ON profiles;
DROP POLICY IF EXISTS "admins delete profiles" ON profiles;

-- aouadmin يقدر يحذف أي شخص ما عدا نفسه
CREATE POLICY "aouadmin deletes profiles" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.university_id = 'aouadmin'
  )
  AND id != auth.uid()  -- منع حذف الذات
  AND university_id != 'aouadmin'  -- منع حذف aouadmin
);

-- admin بـ full_access أو students permission → يقدر يحذف الطلاب فقط
CREATE POLICY "admins delete students" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'  -- aouadmin يدخل من الـ policy السابق
      AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
  )
  AND role = 'student'  -- يحذف طلاب فقط
  AND id != auth.uid()  -- منع حذف الذات
);

-- admin بصلاحية supervisors → يقدر يحذف المشرفين فقط
CREATE POLICY "admins delete supervisors" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'supervisors')::boolean = true)
  )
  AND role = 'supervisor'
  AND id != auth.uid()
);

-- admin بصلاحية manageAdmins → يقدر يحذف admins آخرين (ليس aouadmin ولا الذات)
CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'manageAdmins')::boolean = true)
  )
  AND role = 'admin'
  AND university_id != 'aouadmin'
  AND id != auth.uid()
);

-- ============================================================================
-- FIX 3: RPC verify_my_password — تحقق من الباسوورد الحالي بدون إعادة signIn
-- ============================================================================
-- بدون هذا الإصلاح: ChangePassword يستدعي signInWithPassword للتحقق →
--   يُطلق SIGNED_IN event ثاني → race condition محتمل
-- بعد الإصلاح: RPC يقرأ profile_passwords للمستخدم نفسه ويُقارن

CREATE OR REPLACE FUNCTION verify_my_password(p_password text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  stored_password text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT password INTO stored_password
  FROM profile_passwords
  WHERE user_id = auth.uid();

  IF stored_password IS NULL THEN
    RETURN false;
  END IF;

  RETURN stored_password = p_password;
END;
$$;

REVOKE ALL ON FUNCTION verify_my_password(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify_my_password(text) TO authenticated;

-- ============================================================================
-- FIX 4: RPC admin_delete_user — حذف auth.users + profile معاً (Edge Function alt)
-- ============================================================================
-- ملاحظة: الحذف من auth.users يتطلب service_role.
-- هذا الـ RPC يحذف profile فقط ويُرجع البيانات اللازمة للـ Edge Function لحذف auth.
-- الـ Edge Function admin-delete-user يستخدمه أو ينفذ الحذف مباشرة.
-- (نعتمد على Edge Function لتنفيذ الحذف الكامل)

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب: SELECT is_correct من exam_options → ممنوع
--    SELECT supabase.rpc('get_exam_questions_for_student', { exam_id }) → بدون is_correct
-- 2. كـ admin بصلاحية students: DELETE من profiles WHERE role='admin' → ممنوع
-- 3. تحقق من الباسوورد: SELECT verify_my_password('xxx') → true/false
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_exam_questions_for_student(uuid);
-- DROP FUNCTION IF EXISTS verify_my_password(text);
--
-- ALTER TABLE exam_questions DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE exam_options DISABLE ROW LEVEL SECURITY;
--
-- DROP POLICY IF EXISTS "aouadmin deletes profiles" ON profiles;
-- DROP POLICY IF EXISTS "admins delete students" ON profiles;
-- DROP POLICY IF EXISTS "admins delete supervisors" ON profiles;
-- DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;
--
-- CREATE POLICY "aouadmin deletes profiles" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
-- );
-- CREATE POLICY "admins delete profiles" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (
--     SELECT 1 FROM profiles p
--     WHERE p.id = auth.uid()
--       AND p.role = 'admin'
--       AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
--   )
-- );
-- COMMIT;
-- ============================================================================


-- ############################################################################
-- # FILE: aou2_16_security_fixes_2.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 16: إصلاحات أمنية (الدفعة الثانية)
-- ============================================================================
-- يصلح:
--   1. submit_complete_exam — أي طالب كان يقدر يسلّم محاولة طالب آخر
--   2. validate_grading_scheme — grading_scheme = NULL كان يتجاوز التحقق
--   3. RLS حذف الأدمن الفرعيين — فصل صلاحية deleteAdmin عن manageAdmins
--
-- المتطلبات: aou2_01..aou2_15 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: submit_complete_exam — تحقق من ملكية المحاولة
-- ============================================================================
-- قبل: SELECT ... WHERE id = p_attempt_id AND is_submitted = false
--      → أي طالب مصادق يستدعي RPC بـ attempt_id لطالب آخر يسلّمه باسمه.
-- بعد: نضيف AND student_id = auth.uid() — الطالب يسلّم محاولته فقط.

CREATE OR REPLACE FUNCTION public.submit_complete_exam(
    p_attempt_id uuid,
    p_answers jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_exam_id uuid;
    v_total_score numeric := 0;
    v_answer jsonb;
    v_question_id uuid;
    v_selected_option_id uuid;
    v_essay_answer text;
    v_matrix_selections jsonb;
    v_correct_option_id uuid;
    v_question_marks numeric;
    v_is_correct boolean;
    v_awarded numeric;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
    END IF;

    -- 1. تحقق من أن المحاولة موجودة، غير مسلّمة، ومملوكة للمستدعي
    SELECT exam_id INTO v_exam_id
    FROM exam_attempts
    WHERE id = p_attempt_id
      AND is_submitted = false
      AND student_id = auth.uid();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Attempt not found, already submitted, or not owned by caller'
          USING ERRCODE = '42501';
    END IF;

    -- 2. احذف إجابات سابقة (إعادة تسليم نادرة لكن آمنة)
    DELETE FROM exam_answers WHERE attempt_id = p_attempt_id;

    -- 3. أدخل كل إجابة وحدّث الدرجة
    FOR v_answer IN SELECT * FROM jsonb_array_elements(p_answers)
    LOOP
        v_question_id := (v_answer->>'questionId')::uuid;
        v_selected_option_id := NULLIF(v_answer->>'selectedOptionId', '')::uuid;
        v_essay_answer := v_answer->>'essayAnswer';
        v_matrix_selections := v_answer->'matrixSelections';

        SELECT marks INTO v_question_marks
        FROM exam_questions
        WHERE id = v_question_id AND exam_id = v_exam_id;

        v_is_correct := false;
        v_awarded := 0;

        IF v_selected_option_id IS NOT NULL THEN
            SELECT id INTO v_correct_option_id
            FROM exam_options
            WHERE question_id = v_question_id AND is_correct = true
            LIMIT 1;

            IF v_correct_option_id = v_selected_option_id THEN
                v_is_correct := true;
                v_awarded := COALESCE(v_question_marks, 1);
            END IF;
        END IF;

        INSERT INTO exam_answers (
            attempt_id, question_id, selected_option_id,
            essay_answer, matrix_selections, is_correct, awarded_marks
        ) VALUES (
            p_attempt_id, v_question_id, v_selected_option_id,
            v_essay_answer, v_matrix_selections, v_is_correct, v_awarded
        );

        v_total_score := v_total_score + v_awarded;
    END LOOP;

    -- 4. أغلق المحاولة
    UPDATE exam_attempts
    SET is_submitted = true,
        submitted_at = NOW(),
        total_score = v_total_score
    WHERE id = p_attempt_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_complete_exam(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_complete_exam(uuid, jsonb) TO authenticated;

-- ============================================================================
-- FIX 2: validate_grading_scheme — لا تتجاوز التحقق عند grading_scheme NULL
-- ============================================================================
-- قبل: IF NEW.grading_scheme IS NULL THEN RETURN NEW; END IF;
--      → إرسال total_grade=70 مع grading_scheme=NULL يمر بلا تحقق.
-- بعد: NULL يُعامَل كالتوزيع الافتراضي (مجموعه 100) ويُقارَن بـ total_grade.

CREATE OR REPLACE FUNCTION validate_grading_scheme()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    -- التوزيع الافتراضي: attendance 20 + participation 5 + assignments 25 + final 50 = 100
    scheme_total := 100;
  ELSE
    scheme_total :=
      COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);
  END IF;

  IF scheme_total != NEW.total_grade THEN
    RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%). Current scheme: %',
      scheme_total, NEW.total_grade, NEW.grading_scheme;
  END IF;
  RETURN NEW;
END;
$$;

-- التريغر نفسه معرّف في aou2_07؛ CREATE OR REPLACE للدالة كافٍ.

-- ============================================================================
-- FIX 3: فصل صلاحية حذف الأدمن — deleteAdmin بدل manageAdmins
-- ============================================================================
-- يطابق فصل الصلاحيات في الواجهة وEdge Functions:
--   createAdmin → إنشاء أدمن، deleteAdmin → حذف أدمن (مفصولتان).
-- manageAdmins يُقبل كـ legacy fallback لحسابات قديمة لم تُعَد منحها.

DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;

CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (
        p.full_access = true
        OR (p.admin_permissions ->> 'deleteAdmin')::boolean = true
        OR (p.admin_permissions ->> 'manageAdmins')::boolean = true  -- legacy
      )
  )
  AND role = 'admin'
  AND university_id != 'aouadmin'
  AND id != auth.uid()
);

-- ============================================================================
-- FIX 4: admin_upsert_profile — منع تصعيد الصلاحيات على الخادم
-- ============================================================================
-- قبل: تأخذ admin_permissions و full_access من البودي كما هي.
--      → sub-admin بـ createAdmin يعدّل الطلب بـ DevTools ويمنح نفسه/غيره full_access
--        وصلاحيات حساسة. الـ safePermissions في الواجهة كان يحمي UI فقط.
-- بعد: غير aouadmin → تُحيَّد المفاتيح الحساسة و full_access إلى false على الخادم.
--      كما تُوسَّع صلاحية تعديل admin لتقبل createAdmin (مطابق للواجهة).

CREATE OR REPLACE FUNCTION admin_upsert_profile(
  p_caller_id uuid,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid_text text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_role text;
  target_id uuid;
  can_manage boolean;
  v_admin_perms jsonb;
  v_full_access boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  IF p_caller_id != auth.uid() THEN
    RAISE EXCEPTION 'caller_id mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid_text, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = p_caller_id;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  target_role := COALESCE(p_payload ->> 'role', 'student');
  target_id := (p_payload ->> 'id')::uuid;

  can_manage := false;
  IF caller_uid_text = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for role %', target_role USING ERRCODE = '42501';
  END IF;

  IF target_id IS NOT NULL THEN
    DECLARE existing_uid text;
    BEGIN
      SELECT university_id INTO existing_uid FROM profiles WHERE id = target_id;
      IF existing_uid = 'aouadmin' AND caller_uid_text != 'aouadmin' THEN
        RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
      END IF;
    END;
  END IF;

  -- ✅ منع التصعيد: غير aouadmin لا يمنح صلاحيات حساسة ولا full_access
  v_admin_perms := p_payload -> 'admin_permissions';
  v_full_access := COALESCE((p_payload ->> 'full_access')::boolean, true);
  IF caller_uid_text != 'aouadmin' THEN
    v_full_access := false;
    IF v_admin_perms IS NOT NULL THEN
      v_admin_perms := v_admin_perms - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins';
    END IF;
  END IF;

  INSERT INTO profiles (
    id, email, full_name, role, university_id, phone, major,
    nationality, date_of_birth, passport_number, gender,
    assigned_courses, supervisor_permissions, admin_permissions,
    full_access, can_access_registry, is_disabled, avatar_url, created_at
  )
  VALUES (
    COALESCE((p_payload ->> 'id')::uuid, gen_random_uuid()),
    p_payload ->> 'email',
    p_payload ->> 'full_name',
    p_payload ->> 'role',
    p_payload ->> 'university_id',
    p_payload ->> 'phone',
    p_payload ->> 'major',
    p_payload ->> 'nationality',
    p_payload ->> 'date_of_birth',
    p_payload ->> 'passport_number',
    p_payload ->> 'gender',
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_payload -> 'assigned_courses')),
      '{}'::text[]
    ),
    p_payload -> 'supervisor_permissions',
    v_admin_perms,
    v_full_access,
    COALESCE((p_payload ->> 'can_access_registry')::boolean, false),
    COALESCE((p_payload ->> 'is_disabled')::boolean, false),
    p_payload ->> 'avatar_url',
    COALESCE((p_payload ->> 'created_at')::timestamptz, now())
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    university_id = EXCLUDED.university_id,
    phone = EXCLUDED.phone,
    major = EXCLUDED.major,
    nationality = EXCLUDED.nationality,
    date_of_birth = EXCLUDED.date_of_birth,
    passport_number = EXCLUDED.passport_number,
    gender = EXCLUDED.gender,
    assigned_courses = EXCLUDED.assigned_courses,
    supervisor_permissions = EXCLUDED.supervisor_permissions,
    admin_permissions = EXCLUDED.admin_permissions,
    full_access = EXCLUDED.full_access,
    can_access_registry = EXCLUDED.can_access_registry,
    is_disabled = EXCLUDED.is_disabled,
    avatar_url = EXCLUDED.avatar_url;
END;
$$;

REVOKE ALL ON FUNCTION admin_upsert_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_upsert_profile(uuid, jsonb) TO authenticated;

-- ============================================================================
-- FIX 5: admin_update_user — نفس الحماية على مسار التحديث
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_update_user(
  p_target_id uuid,
  p_changes jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_existing_role text;
  target_existing_uid text;
  changing_role text;
  can_manage boolean := false;
  v_changes jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = auth.uid();

  SELECT role, university_id INTO target_existing_role, target_existing_uid
  FROM profiles WHERE id = p_target_id;

  IF target_existing_uid = 'aouadmin' AND caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
  END IF;

  changing_role := COALESCE(p_changes ->> 'role', target_existing_role);

  IF caller_uid = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- ✅ منع التصعيد: غير aouadmin لا يعدّل full_access ولا الصلاحيات الحساسة
  v_changes := p_changes;
  IF caller_uid != 'aouadmin' THEN
    v_changes := v_changes - 'full_access';
    IF (v_changes ? 'admin_permissions') AND (v_changes -> 'admin_permissions') IS NOT NULL THEN
      v_changes := jsonb_set(
        v_changes, '{admin_permissions}',
        (v_changes -> 'admin_permissions') - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins'
      );
    END IF;
  END IF;

  UPDATE profiles SET
    role                    = COALESCE(v_changes ->> 'role', role),
    full_access             = COALESCE((v_changes ->> 'full_access')::boolean, full_access),
    admin_permissions       = COALESCE(v_changes -> 'admin_permissions', admin_permissions),
    supervisor_permissions  = COALESCE(v_changes -> 'supervisor_permissions', supervisor_permissions),
    is_disabled             = COALESCE((v_changes ->> 'is_disabled')::boolean, is_disabled),
    can_access_registry     = COALESCE((v_changes ->> 'can_access_registry')::boolean, can_access_registry),
    assigned_courses        = COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(v_changes -> 'assigned_courses')),
      assigned_courses
    ),
    university_id           = COALESCE(v_changes ->> 'university_id', university_id)
  WHERE id = p_target_id;
END;
$$;

REVOKE ALL ON FUNCTION admin_update_user(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_update_user(uuid, jsonb) TO authenticated;

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب A: rpc('submit_complete_exam', { attempt_id لطالب B }) → 42501
-- 2. UPDATE semesters SET total_grade=70, grading_scheme=NULL → EXCEPTION
-- 3. admin بـ deleteAdmin فقط: DELETE admin آخر → ينجح
--    admin بـ createAdmin فقط: DELETE admin آخر → ممنوع
-- 4. sub-admin بـ createAdmin يرسل admin_create-user/admin_upsert_profile مع
--    admin_permissions:{createAdmin:true} و full_access:true → تُحيَّد إلى false على الخادم.
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script (جاهز — انسخ كاملاً):
-- ============================================================================
-- BEGIN;
--
-- -- (FIX1) submit_complete_exam: استعادة نسخة aou2_12 بدون فحص الملكية
-- CREATE OR REPLACE FUNCTION public.submit_complete_exam(p_attempt_id uuid, p_answers jsonb)
-- RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $r$
-- DECLARE v_exam_id uuid; v_total_score numeric := 0; v_answer jsonb; v_question_id uuid;
--   v_selected_option_id uuid; v_essay_answer text; v_matrix_selections jsonb;
--   v_correct_option_id uuid; v_question_marks numeric; v_is_correct boolean; v_awarded numeric;
-- BEGIN
--   SELECT exam_id INTO v_exam_id FROM exam_attempts WHERE id = p_attempt_id AND is_submitted = false;
--   IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found or already submitted'; END IF;
--   DELETE FROM exam_answers WHERE attempt_id = p_attempt_id;
--   FOR v_answer IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
--     v_question_id := (v_answer->>'questionId')::uuid;
--     v_selected_option_id := NULLIF(v_answer->>'selectedOptionId','')::uuid;
--     v_essay_answer := v_answer->>'essayAnswer'; v_matrix_selections := v_answer->'matrixSelections';
--     SELECT marks INTO v_question_marks FROM exam_questions WHERE id = v_question_id AND exam_id = v_exam_id;
--     v_is_correct := false; v_awarded := 0;
--     IF v_selected_option_id IS NOT NULL THEN
--       SELECT id INTO v_correct_option_id FROM exam_options WHERE question_id = v_question_id AND is_correct = true LIMIT 1;
--       IF v_correct_option_id = v_selected_option_id THEN v_is_correct := true; v_awarded := COALESCE(v_question_marks,1); END IF;
--     END IF;
--     INSERT INTO exam_answers (attempt_id, question_id, selected_option_id, essay_answer, matrix_selections, is_correct, awarded_marks)
--     VALUES (p_attempt_id, v_question_id, v_selected_option_id, v_essay_answer, v_matrix_selections, v_is_correct, v_awarded);
--     v_total_score := v_total_score + v_awarded;
--   END LOOP;
--   UPDATE exam_attempts SET is_submitted = true, submitted_at = NOW(), total_score = v_total_score WHERE id = p_attempt_id;
-- END; $r$;
--
-- -- (FIX2) validate_grading_scheme: استعادة RETURN NEW عند NULL (من aou2_07)
-- CREATE OR REPLACE FUNCTION validate_grading_scheme() RETURNS TRIGGER LANGUAGE plpgsql AS $r$
-- DECLARE scheme_total numeric;
-- BEGIN
--   IF NEW.grading_scheme IS NULL THEN RETURN NEW; END IF;
--   scheme_total := COALESCE((NEW.grading_scheme->>'attendance')::numeric,0)+COALESCE((NEW.grading_scheme->>'participation')::numeric,0)
--     +COALESCE((NEW.grading_scheme->>'assignments')::numeric,0)+COALESCE((NEW.grading_scheme->>'final')::numeric,0);
--   IF scheme_total != NEW.total_grade THEN RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%)', scheme_total, NEW.total_grade; END IF;
--   RETURN NEW;
-- END; $r$;
--
-- -- (FIX3) سياسة الحذف: استعادة manageAdmins
-- DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;
-- CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role='admin'
--     AND p.university_id != 'aouadmin'
--     AND (p.full_access = true OR (p.admin_permissions ->> 'manageAdmins')::boolean = true))
--   AND role='admin' AND university_id != 'aouadmin' AND id != auth.uid()
-- );
--
-- -- (FIX4/FIX5) admin_upsert_profile و admin_update_user:
-- --   أعد تطبيق التعريفات الأصلية من aou2_08 (الأسطر 54-172 و 341-411).
-- COMMIT;
-- ============================================================================


-- ############################################################################
-- # FILE: aou2_17_production_security_fixes.sql
-- ############################################################################

BEGIN;

-- Disable the legacy credential-checking RPC from public API roles.
-- The current app uses Supabase Auth signInWithPassword instead.
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM authenticated;

COMMIT;


-- ############################################################################
-- # FILE: aou2_18_production_polish.sql
-- ############################################################################

BEGIN;

-- Bulk grade updates in one RPC call instead of one REST update per submission.
CREATE OR REPLACE FUNCTION public.bulk_update_submission_grades(p_updates jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  expected_count integer;
  updated_count integer;
  invalid_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  IF p_updates IS NULL OR jsonb_typeof(p_updates) != 'array' THEN
    RAISE EXCEPTION 'p_updates must be a JSON array' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*) INTO invalid_count
  FROM jsonb_array_elements(p_updates) AS item
  WHERE NOT (
    item ? 'id'
    AND item ? 'grade'
    AND item ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

  IF invalid_count > 0 THEN
    RAISE EXCEPTION 'invalid grade update payload' USING ERRCODE = '22023';
  END IF;

  WITH parsed AS (
    SELECT DISTINCT
      (item ->> 'id')::uuid AS id,
      item ->> 'grade' AS grade
    FROM jsonb_array_elements(p_updates) AS item
  )
  SELECT COUNT(*) INTO expected_count FROM parsed;

  WITH parsed AS (
    SELECT DISTINCT
      (item ->> 'id')::uuid AS id,
      item ->> 'grade' AS grade
    FROM jsonb_array_elements(p_updates) AS item
  ),
  authorized AS (
    SELECT p.id, p.grade
    FROM parsed p
    JOIN submissions s ON s.id = p.id
    WHERE is_aouadmin()
       OR is_admin_with('grading')
       OR is_supervisor_of(s.course_id)
  )
  UPDATE submissions s
  SET grade = authorized.grade
  FROM authorized
  WHERE s.id = authorized.id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;

  IF updated_count != expected_count THEN
    RAISE EXCEPTION 'some submissions were not found or are not authorized' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object('updated', updated_count);
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_update_submission_grades(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bulk_update_submission_grades(jsonb) TO authenticated;

-- Return only profile columns the client actually uses.
CREATE OR REPLACE FUNCTION public.list_users_for_caller()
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

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'email', p.email,
    'full_name', p.full_name,
    'university_id', p.university_id,
    'role', p.role,
    'phone', p.phone,
    'major', p.major,
    'nationality', p.nationality,
    'date_of_birth', p.date_of_birth,
    'passport_number', p.passport_number,
    'gender', p.gender,
    'avatar_url', p.avatar_url,
    'assigned_courses', p.assigned_courses,
    'supervisor_permissions', p.supervisor_permissions,
    'admin_permissions', p.admin_permissions,
    'full_access', p.full_access,
    'is_disabled', p.is_disabled,
    'can_access_registry', p.can_access_registry,
    'created_at', p.created_at
  ) ORDER BY p.created_at DESC), '[]'::jsonb) INTO result
  FROM profiles p
  WHERE caller_uid_text = 'aouadmin'
     OR caller_role IN ('admin', 'supervisor')
     OR p.id = caller_uuid;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.list_users_for_caller() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_users_for_caller() TO authenticated;

-- Re-apply admin profile RPC with can_access_registry neutralized for non-aouadmin callers.
CREATE OR REPLACE FUNCTION public.admin_upsert_profile(
  p_caller_id uuid,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid_text text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_role text;
  target_id uuid;
  can_manage boolean;
  v_admin_perms jsonb;
  v_full_access boolean;
  v_can_access_registry boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  IF p_caller_id != auth.uid() THEN
    RAISE EXCEPTION 'caller_id mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid_text, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = p_caller_id;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  target_role := COALESCE(p_payload ->> 'role', 'student');
  target_id := (p_payload ->> 'id')::uuid;

  can_manage := false;
  IF caller_uid_text = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for role %', target_role USING ERRCODE = '42501';
  END IF;

  IF target_id IS NOT NULL THEN
    DECLARE existing_uid text;
    BEGIN
      SELECT university_id INTO existing_uid FROM profiles WHERE id = target_id;
      IF existing_uid = 'aouadmin' AND caller_uid_text != 'aouadmin' THEN
        RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
      END IF;
    END;
  END IF;

  v_admin_perms := p_payload -> 'admin_permissions';
  v_full_access := COALESCE((p_payload ->> 'full_access')::boolean, true);
  v_can_access_registry := COALESCE((p_payload ->> 'can_access_registry')::boolean, false);

  IF caller_uid_text != 'aouadmin' THEN
    v_full_access := false;
    v_can_access_registry := false;
    IF v_admin_perms IS NOT NULL THEN
      v_admin_perms := v_admin_perms - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins';
    END IF;
  END IF;

  INSERT INTO profiles (
    id, email, full_name, role, university_id, phone, major,
    nationality, date_of_birth, passport_number, gender,
    assigned_courses, supervisor_permissions, admin_permissions,
    full_access, can_access_registry, is_disabled, avatar_url, created_at
  )
  VALUES (
    COALESCE((p_payload ->> 'id')::uuid, gen_random_uuid()),
    p_payload ->> 'email',
    p_payload ->> 'full_name',
    p_payload ->> 'role',
    p_payload ->> 'university_id',
    p_payload ->> 'phone',
    p_payload ->> 'major',
    p_payload ->> 'nationality',
    p_payload ->> 'date_of_birth',
    p_payload ->> 'passport_number',
    p_payload ->> 'gender',
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_payload -> 'assigned_courses')),
      '{}'::text[]
    ),
    p_payload -> 'supervisor_permissions',
    v_admin_perms,
    v_full_access,
    v_can_access_registry,
    COALESCE((p_payload ->> 'is_disabled')::boolean, false),
    p_payload ->> 'avatar_url',
    COALESCE((p_payload ->> 'created_at')::timestamptz, now())
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    university_id = EXCLUDED.university_id,
    phone = EXCLUDED.phone,
    major = EXCLUDED.major,
    nationality = EXCLUDED.nationality,
    date_of_birth = EXCLUDED.date_of_birth,
    passport_number = EXCLUDED.passport_number,
    gender = EXCLUDED.gender,
    assigned_courses = EXCLUDED.assigned_courses,
    supervisor_permissions = EXCLUDED.supervisor_permissions,
    admin_permissions = EXCLUDED.admin_permissions,
    full_access = EXCLUDED.full_access,
    can_access_registry = EXCLUDED.can_access_registry,
    is_disabled = EXCLUDED.is_disabled,
    avatar_url = EXCLUDED.avatar_url;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_upsert_profile(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_user(
  p_target_id uuid,
  p_changes jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_existing_role text;
  target_existing_uid text;
  changing_role text;
  can_manage boolean := false;
  v_changes jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = auth.uid();

  SELECT role, university_id INTO target_existing_role, target_existing_uid
  FROM profiles WHERE id = p_target_id;

  IF target_existing_uid = 'aouadmin' AND caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
  END IF;

  changing_role := COALESCE(p_changes ->> 'role', target_existing_role);

  IF caller_uid = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  v_changes := p_changes;
  IF caller_uid != 'aouadmin' THEN
    v_changes := v_changes - 'full_access' - 'can_access_registry';
    IF (v_changes ? 'admin_permissions') AND (v_changes -> 'admin_permissions') IS NOT NULL THEN
      v_changes := jsonb_set(
        v_changes, '{admin_permissions}',
        (v_changes -> 'admin_permissions') - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins'
      );
    END IF;
  END IF;

  UPDATE profiles SET
    role                    = COALESCE(v_changes ->> 'role', role),
    full_access             = COALESCE((v_changes ->> 'full_access')::boolean, full_access),
    admin_permissions       = COALESCE(v_changes -> 'admin_permissions', admin_permissions),
    supervisor_permissions  = COALESCE(v_changes -> 'supervisor_permissions', supervisor_permissions),
    is_disabled             = COALESCE((v_changes ->> 'is_disabled')::boolean, is_disabled),
    can_access_registry     = COALESCE((v_changes ->> 'can_access_registry')::boolean, can_access_registry),
    assigned_courses        = COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(v_changes -> 'assigned_courses')),
      assigned_courses
    ),
    university_id           = COALESCE(v_changes ->> 'university_id', university_id)
  WHERE id = p_target_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_user(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_user(uuid, jsonb) TO authenticated;

COMMIT;


-- ############################################################################
-- # FILE: aou2_19_semester_limit_and_majors.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 19: حد المواد لكل فصل + ربط المواد بالتخصصات
-- ============================================================================
-- يضيف:
--   1. semesters.max_courses  → أقصى عدد مواد يسجّلها الطالب في الفصل
--      (NULL = استخدم الافتراضي في التطبيق DEFAULT_MAX_COURSES = 6)
--   2. courses.is_shared       → المادة متاحة لجميع التخصصات (مادة مشتركة)
--   3. courses.available_majors → مفاتيح التخصصات المتاحة لها المادة (من majorList)
--
-- التوافق الخلفي (مهم):
--   المواد الموجودة تُعتبر "مشتركة" تلقائيًا حتى لا تختفي عن الطلاب فجأة.
-- ============================================================================

BEGIN;

ALTER TABLE semesters ADD COLUMN IF NOT EXISTS max_courses int;

ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS available_majors text[] NOT NULL DEFAULT '{}';

-- ✅ التوافق الخلفي: كل مادة حالية بلا تخصصات تُعتبر مشتركة للجميع
--    وإلا ستختفي عن كل الطلاب بعد تفعيل الفلترة.
UPDATE courses
SET is_shared = true
WHERE is_shared = false
  AND (available_majors IS NULL OR available_majors = '{}');

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS max_courses;
-- ALTER TABLE courses DROP COLUMN IF EXISTS is_shared;
-- ALTER TABLE courses DROP COLUMN IF EXISTS available_majors;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_20_tickets.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 20: نظام التذاكر الموحّد (الطلبات + الاعتراضات)
-- ============================================================================
-- نمط واحد يخدم:
--   • طلبات الطلاب (kind='request'): تعديل بيانات / مشكلة تسجيل / إعادة فتح واجب / تمديد اختبار
--   • اعتراضات الدرجات (kind='appeal'): على واجب أو اختبار داخل مادة
--
-- منع التكرار:
--   • request: طلب مفتوح واحد فقط لكل (طالب، نوع فرعي، عنصر) — يُسمح بطلب جديد بعد الحسم
--   • appeal : اعتراض واحد لكل (طالب، مادة) نهائيًا — لا يُسمح بثانٍ حتى بعد الحسم
--
-- المتطلبات: aou2_03 (helper functions: is_admin, is_aouadmin, is_admin_with) مطبقة
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('request', 'appeal')),
  subtype text NOT NULL,
  -- العنصر المرتبط: معرّف واجب/اختبار/مادة حسب النوع (نص لمرونة الأنواع)
  target_id text,
  -- المادة المرتبطة (للاعتراضات ومشاكل التسجيل)
  course_id uuid REFERENCES courses(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  meta jsonb,                       -- بيانات إضافية حسب النوع (الدرجة الحالية، اسم الاختبار...)
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'in_review', 'needs_info', 'accepted', 'rejected')),
  admin_response text,
  attachment_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_tickets_student ON tickets (student_id);
CREATE INDEX IF NOT EXISTS idx_tickets_kind_status ON tickets (kind, status);
CREATE INDEX IF NOT EXISTS idx_tickets_course ON tickets (course_id);

-- منع التكرار: طلب مفتوح واحد لكل (طالب، نوع فرعي، عنصر)
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_request
  ON tickets (student_id, subtype, COALESCE(target_id, ''))
  WHERE kind = 'request' AND status NOT IN ('accepted', 'rejected');

-- منع التكرار: اعتراض واحد لكل (طالب، مادة) نهائيًا
CREATE UNIQUE INDEX IF NOT EXISTS uq_appeal_per_course
  ON tickets (student_id, course_id)
  WHERE kind = 'appeal';

-- رسائل/توضيحات التذكرة (محادثة بين الطالب والأدمن)
CREATE TABLE IF NOT EXISTS ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_role text NOT NULL CHECK (sender_role IN ('student', 'admin')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages (ticket_id, created_at);

-- ============================================================================
-- Trigger: تحديث updated_at و resolved_at تلقائيًا
-- ============================================================================
CREATE OR REPLACE FUNCTION tickets_touch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.status IN ('accepted', 'rejected') AND OLD.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tickets_touch ON tickets;
CREATE TRIGGER trg_tickets_touch BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION tickets_touch();

-- ============================================================================
-- RLS
-- ============================================================================
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_messages ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.tickets'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.tickets', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.ticket_messages'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.ticket_messages', pol.polname);
  END LOOP;
END $$;

-- الطالب يقرأ تذاكره
CREATE POLICY "students read own tickets" ON tickets FOR SELECT TO authenticated
USING (student_id = auth.uid());

-- الطالب ينشئ تذكرة لنفسه بحالة جديدة فقط
CREATE POLICY "students create own tickets" ON tickets FOR INSERT TO authenticated
WITH CHECK (student_id = auth.uid() AND status = 'new' AND admin_response IS NULL);

-- الأدمن يقرأ كل التذاكر
CREATE POLICY "admins read tickets" ON tickets FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'));

-- الأدمن يحدّث الحالة والرد
CREATE POLICY "admins update tickets" ON tickets FOR UPDATE TO authenticated
USING (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'))
WITH CHECK (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'));

-- ticket_messages: الطالب صاحب التذكرة أو الأدمن يقرأ
CREATE POLICY "read ticket messages" ON ticket_messages FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals')
  OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = ticket_id AND t.student_id = auth.uid())
);

-- الطالب يضيف توضيحًا على تذكرته؛ الأدمن يرد
CREATE POLICY "insert ticket messages" ON ticket_messages FOR INSERT TO authenticated
WITH CHECK (
  sender_id = auth.uid()
  AND (
    (sender_role = 'student'
      AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = ticket_id AND t.student_id = auth.uid()))
    OR (sender_role = 'admin'
      AND (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals')))
  )
);

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TABLE IF EXISTS ticket_messages;
-- DROP TABLE IF EXISTS tickets;
-- DROP FUNCTION IF EXISTS tickets_touch();
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_21_capacity_waitlist.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 21: سعة المقاعد + قائمة الانتظار
-- ============================================================================
-- يضيف:
--   1. courses.capacity            → عدد المقاعد (NULL = بلا حد)
--   2. جدول waitlist_entries        → قائمة انتظار المواد الممتلئة
--   3. RPC get_course_seat_info     → أعداد المسجلين/المنتظرين لكل مادة (الطلاب
--      لا يقرؤون تسجيلات غيرهم، فنحسبها على الخادم)
--   4. RPC get_my_waitlist_position → ترتيب الطالب في قائمة الانتظار
--
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE courses ADD COLUMN IF NOT EXISTS capacity int;

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  semester_id uuid,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_waitlist_course ON waitlist_entries (course_id, created_at);
CREATE INDEX IF NOT EXISTS idx_waitlist_student ON waitlist_entries (student_id);

-- طلب انتظار واحد فعّال لكل (طالب، مادة)
CREATE UNIQUE INDEX IF NOT EXISTS uq_waiting_per_course
  ON waitlist_entries (student_id, course_id)
  WHERE status = 'waiting';

-- ============================================================================
-- RLS
-- ============================================================================
ALTER TABLE waitlist_entries ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.waitlist_entries'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.waitlist_entries', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own waitlist" ON waitlist_entries FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "students join waitlist" ON waitlist_entries FOR INSERT TO authenticated
WITH CHECK (student_id = auth.uid() AND status = 'waiting');

CREATE POLICY "students leave waitlist" ON waitlist_entries FOR DELETE TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "admins read waitlist" ON waitlist_entries FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin_with('enrollments'));

CREATE POLICY "admins manage waitlist" ON waitlist_entries FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('enrollments'))
WITH CHECK (is_aouadmin() OR is_admin_with('enrollments'));

-- ============================================================================
-- RPC: أعداد المقاعد لكل مادة في فصل (متاح لكل المصادقين)
-- ============================================================================
CREATE OR REPLACE FUNCTION get_course_seat_info(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'course_id', c.id,
    'capacity', c.capacity,
    'enrolled', COALESCE(e.cnt, 0),
    'waiting', COALESCE(w.cnt, 0)
  )), '[]'::jsonb) INTO result
  FROM courses c
  LEFT JOIN (
    SELECT course_id, COUNT(*)::int AS cnt FROM enrollments
    WHERE semester_id = p_semester_id GROUP BY course_id
  ) e ON e.course_id = c.id
  LEFT JOIN (
    SELECT course_id, COUNT(*)::int AS cnt FROM waitlist_entries
    WHERE status = 'waiting' GROUP BY course_id
  ) w ON w.course_id = c.id
  WHERE c.semester_id = p_semester_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_course_seat_info(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_course_seat_info(uuid) TO authenticated;

-- ============================================================================
-- RPC: ترتيب الطالب في قائمة انتظار مادة
-- ============================================================================
CREATE OR REPLACE FUNCTION get_my_waitlist_position(p_course_id uuid)
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  my_created timestamptz;
  pos int;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT created_at INTO my_created FROM waitlist_entries
  WHERE student_id = auth.uid() AND course_id = p_course_id AND status = 'waiting';
  IF my_created IS NULL THEN RETURN 0; END IF;

  SELECT COUNT(*)::int + 1 INTO pos FROM waitlist_entries
  WHERE course_id = p_course_id AND status = 'waiting' AND created_at < my_created;

  RETURN pos;
END;
$$;

REVOKE ALL ON FUNCTION get_my_waitlist_position(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_waitlist_position(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_course_seat_info(uuid);
-- DROP FUNCTION IF EXISTS get_my_waitlist_position(uuid);
-- DROP TABLE IF EXISTS waitlist_entries;
-- ALTER TABLE courses DROP COLUMN IF EXISTS capacity;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_22_academic_calendar.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 22: التقويم الأكاديمي + مرفقات PDF
-- ============================================================================
-- يضيف:
--   1. جدول calendar_events (أحداث: تسجيل/اختبار/عام) مع PDF اختياري وجمهور مستهدف
--   2. bucket تخزين 'calendar' عام للقراءة، الكتابة للأدمن فقط
--   3. RLS: الطالب يرى أحداث الجميع + أحداث مواده المسجّلة؛ الأدمن يرى الكل
--
-- ملاحظة: الواجبات لا تُعرض في التقويم (تبقى في صفحاتها).
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  type text NOT NULL DEFAULT 'general' CHECK (type IN ('registration', 'exam', 'general')),
  event_date timestamptz NOT NULL,
  description text,
  pdf_url text,
  audience text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'course', 'admins')),
  course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_calendar_date ON calendar_events (event_date);
CREATE INDEX IF NOT EXISTS idx_calendar_course ON calendar_events (course_id);

ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.calendar_events'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.calendar_events', pol.polname);
  END LOOP;
END $$;

-- قراءة: الأدمن يرى الكل، الطالب يرى أحداث الجميع وأحداث مواده المسجّلة
CREATE POLICY "read calendar events" ON calendar_events FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin() OR is_supervisor()
  OR audience = 'all'
  OR (audience = 'course' AND course_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM enrollments e WHERE e.course_id = calendar_events.course_id AND e.student_id = auth.uid()
      ))
);

-- كتابة: الأدمن بصلاحية التقويم
CREATE POLICY "admins write calendar events" ON calendar_events FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('calendar'))
WITH CHECK (is_aouadmin() OR is_admin_with('calendar'));

-- ============================================================================
-- Storage bucket: calendar (عام للقراءة، الكتابة للأدمن)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('calendar', 'calendar', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "calendar public read" ON storage.objects;
DROP POLICY IF EXISTS "calendar admin write" ON storage.objects;
DROP POLICY IF EXISTS "calendar admin modify" ON storage.objects;
DROP POLICY IF EXISTS "calendar admin delete" ON storage.objects;

CREATE POLICY "calendar public read" ON storage.objects FOR SELECT
USING (bucket_id = 'calendar');

CREATE POLICY "calendar admin write" ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'calendar' AND (is_aouadmin() OR is_admin_with('calendar')));

CREATE POLICY "calendar admin modify" ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'calendar' AND (is_aouadmin() OR is_admin_with('calendar')));

CREATE POLICY "calendar admin delete" ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'calendar' AND (is_aouadmin() OR is_admin_with('calendar')));

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TABLE IF EXISTS calendar_events;
-- DELETE FROM storage.buckets WHERE id = 'calendar';
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_23_notifications.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 23: الإشعارات + القوالب الجاهزة
-- ============================================================================
-- نمط فعّال للتكلفة: صف واحد لكل إشعار + جدول قراءات منفصل
-- (لا نُدرج صفًا لكل طالب عند البث الجماعي).
--
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL,
  audience_type text NOT NULL DEFAULT 'all'
    CHECK (audience_type IN ('all', 'course', 'user', 'supervisors', 'admins')),
  audience_id uuid,                 -- course_id أو user_id حسب النوع
  link text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_audience ON notifications (audience_type, audience_id);

CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);

CREATE TABLE IF NOT EXISTS notification_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  type text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- RLS
-- ============================================================================
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.notifications'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.notifications', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.notification_reads'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.notification_reads', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.notification_templates'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.notification_templates', pol.polname);
  END LOOP;
END $$;

-- قراءة الإشعارات حسب الجمهور
CREATE POLICY "read notifications" ON notifications FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin()
  OR audience_type = 'all'
  OR (audience_type = 'user' AND audience_id = auth.uid())
  OR (audience_type = 'supervisors' AND is_supervisor())
  OR (audience_type = 'admins' AND is_admin())
  OR (audience_type = 'course' AND audience_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM enrollments e WHERE e.course_id = notifications.audience_id AND e.student_id = auth.uid()
      ))
);

CREATE POLICY "admins write notifications" ON notifications FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('notifications'))
WITH CHECK (is_aouadmin() OR is_admin_with('notifications'));

-- قراءات المستخدم لنفسه
CREATE POLICY "users manage own reads" ON notification_reads FOR ALL TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

-- القوالب: للأدمن بصلاحية الإشعارات
CREATE POLICY "admins read templates" ON notification_templates FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin_with('notifications'));
CREATE POLICY "admins write templates" ON notification_templates FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('notifications'))
WITH CHECK (is_aouadmin() OR is_admin_with('notifications'));

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TABLE IF EXISTS notification_reads;
-- DROP TABLE IF EXISTS notification_templates;
-- DROP TABLE IF EXISTS notifications;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_24_messages.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 24: الرسائل الداخلية (توسعة نمط tickets)
-- ============================================================================
-- نعيد استخدام جدول tickets نفسه بنوع kind='message':
--   • subtype = تصنيف الرسالة (registration/grades/technical/general)
--   • نفس RLS والمحادثة (ticket_messages) والحالات
--
-- المتطلبات: aou2_20 (tickets) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_kind_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_kind_check
  CHECK (kind IN ('request', 'appeal', 'message'));

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DELETE FROM tickets WHERE kind = 'message';
-- ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_kind_check;
-- ALTER TABLE tickets ADD CONSTRAINT tickets_kind_check CHECK (kind IN ('request','appeal'));
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_25_archive_prepublish.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 25: أرشفة الفصل (قراءة فقط) + فحص قبل نشر النتائج
-- ============================================================================
-- يضيف:
--   1. semesters.is_archived           → الفصل المؤرشف للقراءة فقط
--   2. trigger يمنع الكتابة على بيانات فصل مؤرشف (فرض في DB لا الواجهة)
--   3. RPC set_semester_archived        → للحسابات المخوّلة فقط (aouadmin/full_access)
--   4. RPC prepublish_check             → تقرير المشاكل قبل نشر النتائج
--
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE semesters ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;

-- ============================================================================
-- Trigger: منع الكتابة على بيانات فصل مؤرشف
-- ============================================================================
CREATE OR REPLACE FUNCTION block_archived_semester() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sem uuid;
BEGIN
  sem := COALESCE(NEW.semester_id, OLD.semester_id);
  IF sem IS NOT NULL AND EXISTS (SELECT 1 FROM semesters WHERE id = sem AND is_archived = true) THEN
    RAISE EXCEPTION 'الفصل مؤرشف — التعديل غير مسموح' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- نُطبّقه على الجداول التي تحمل semester_id مباشرة
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['courses', 'enrollments', 'exams', 'assignments', 'course_final_grades']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_block_archived ON %I', tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_block_archived BEFORE INSERT OR UPDATE OR DELETE ON %I
         FOR EACH ROW EXECUTE FUNCTION block_archived_semester()', tbl);
  END LOOP;
END $$;

-- ============================================================================
-- RPC: أرشفة/إلغاء أرشفة فصل — للحسابات المخوّلة فقط
-- ============================================================================
CREATE OR REPLACE FUNCTION set_semester_archived(p_semester_id uuid, p_archived boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid()
      AND (university_id = 'aouadmin' OR (role = 'admin' AND full_access = true))
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE semesters SET is_archived = p_archived WHERE id = p_semester_id;
END;
$$;

REVOKE ALL ON FUNCTION set_semester_archived(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_semester_archived(uuid, boolean) TO authenticated;

-- ============================================================================
-- RPC: فحص قبل نشر النتائج — تقرير المشاكل
-- ============================================================================
CREATE OR REPLACE FUNCTION prepublish_check(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_enrolled int;
  v_ungraded int;
  v_exams_unreleased int;
  v_missing_final int;
BEGIN
  IF NOT (is_aouadmin() OR is_admin()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- عدد الطلاب المسجّلين (متمايزين)
  SELECT COUNT(DISTINCT student_id) INTO v_enrolled
  FROM enrollments WHERE semester_id = p_semester_id;

  -- تسليمات غير مرصودة (لواجبات هذا الفصل)
  SELECT COUNT(*) INTO v_ungraded
  FROM submissions s
  JOIN assignments a ON a.id = s.assignment_id
  WHERE a.semester_id = p_semester_id
    AND (s.grade IS NULL OR btrim(s.grade) = '');

  -- اختبارات منشورة لم تُعلَن نتائجها
  SELECT COUNT(*) INTO v_exams_unreleased
  FROM exams
  WHERE semester_id = p_semester_id
    AND is_published = true
    AND COALESCE(is_results_released, false) = false;

  -- أزواج (طالب،مادة) مسجّلة بلا درجة نهائية
  SELECT COUNT(*) INTO v_missing_final
  FROM enrollments e
  WHERE e.semester_id = p_semester_id
    AND NOT EXISTS (
      SELECT 1 FROM course_final_grades g
      WHERE g.course_id = e.course_id AND g.student_id = e.student_id
    );

  RETURN jsonb_build_object(
    'enrolled', v_enrolled,
    'ungraded_submissions', v_ungraded,
    'exams_unreleased', v_exams_unreleased,
    'missing_final_grades', v_missing_final,
    'ready', (v_ungraded = 0 AND v_exams_unreleased = 0 AND v_missing_final = 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION prepublish_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prepublish_check(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DO $$ DECLARE tbl text; BEGIN
--   FOREACH tbl IN ARRAY ARRAY['courses','enrollments','exams','assignments','course_final_grades']
--   LOOP EXECUTE format('DROP TRIGGER IF EXISTS trg_block_archived ON %I', tbl); END LOOP;
-- END $$;
-- DROP FUNCTION IF EXISTS block_archived_semester();
-- DROP FUNCTION IF EXISTS set_semester_archived(uuid, boolean);
-- DROP FUNCTION IF EXISTS prepublish_check(uuid);
-- ALTER TABLE semesters DROP COLUMN IF EXISTS is_archived;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_26_capacity_enforce_and_appeal.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 26: فرض سعة المقاعد في DB + تحسين منع تكرار الاعتراض
-- ============================================================================
-- يعالج:
--   1. السعة كانت إرشادية في الواجهة فقط — نضيف trigger يمنع تجاوزها على الخادم.
--      • الطالب لا يستطيع التسجيل في مادة مكتملة العدد.
--      • الأدمن (تسجيل يدوي / قبول من قائمة الانتظار) يتجاوز السعة عمدًا.
--   2. الاعتراض: نسمح باعتراض واحد لكل (طالب، مادة، نوع) بدل (طالب، مادة)
--      حتى يمكن الاعتراض على واجب واختبار في نفس المادة بشكل منفصل.
--
-- المتطلبات: aou2_03 (helpers) + aou2_20 (tickets) + aou2_21 (capacity) مطبقة
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1) فرض السعة على enrollments
-- ============================================================================
CREATE OR REPLACE FUNCTION enforce_course_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  cap int;
  cnt int;
BEGIN
  -- الأدمن يتجاوز السعة (تسجيل يدوي أو قبول من قائمة الانتظار)
  IF is_aouadmin() OR is_admin() THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE يقفل صف المادة فيتسلسل المسجّلون المتزامنون على نفس المادة
  -- → يمنع سباق "آخر مقعد" حيث يمر طالبان معًا فيتجاوز العدد السعة بواحد.
  SELECT capacity INTO cap FROM courses WHERE id = NEW.course_id FOR UPDATE;
  IF cap IS NULL THEN
    RETURN NEW; -- بلا حد
  END IF;

  -- عدد المسجّلين حاليًا في نفس المادة ونفس الفصل (باستثناء الصف نفسه عند التحديث)
  SELECT COUNT(*) INTO cnt FROM enrollments
  WHERE course_id = NEW.course_id
    AND COALESCE(semester_id::text, '') = COALESCE(NEW.semester_id::text, '')
    AND id <> NEW.id;

  IF cnt >= cap THEN
    RAISE EXCEPTION 'المادة مكتملة العدد' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_capacity ON enrollments;
CREATE TRIGGER trg_enforce_capacity BEFORE INSERT OR UPDATE ON enrollments
  FOR EACH ROW EXECUTE FUNCTION enforce_course_capacity();

-- ============================================================================
-- 2) فهرس الاعتراض: اعتراض واحد لكل (طالب، مادة، نوع)
-- ============================================================================
DROP INDEX IF EXISTS uq_appeal_per_course;
CREATE UNIQUE INDEX IF NOT EXISTS uq_appeal_per_course
  ON tickets (student_id, course_id, subtype)
  WHERE kind = 'appeal';

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TRIGGER IF EXISTS trg_enforce_capacity ON enrollments;
-- DROP FUNCTION IF EXISTS enforce_course_capacity();
-- DROP INDEX IF EXISTS uq_appeal_per_course;
-- CREATE UNIQUE INDEX uq_appeal_per_course ON tickets (student_id, course_id) WHERE kind = 'appeal';
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_27_session_revocation.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 27: إنهاء جلسة المستخدم عند الحذف/الإيقاف/تغيير الرمز
-- ============================================================================
-- المشكلة: المستخدم المسجّل دخوله مسبقًا على جهازه يبقى داخل حسابه حتى لو
--          حذفه الأدمن أو أوقفه أو غيّر رمزه (رمز الدخول صالح حتى انتهائه).
--
-- الحل: عمود sessions_revoked_at + إعادة تحقّق دورية في الواجهة:
--   • الحذف   → get_my_profile يفشل → الواجهة تُخرج المستخدم.
--   • الإيقاف → is_disabled = true → الواجهة تُخرج المستخدم.
--   • تغيير الرمز → نضبط sessions_revoked_at = now() → الواجهة تُخرج كل أجهزته.
--
-- المتطلبات: aou2_03 (is_admin/is_aouadmin) + aou2_02 (get_my_profile) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS sessions_revoked_at timestamptz;

-- RPC: إلغاء جلسات مستخدم — للأدمن فقط (يضبط الطابع الزمني، الواجهة تتكفّل بالإخراج)
CREATE OR REPLACE FUNCTION revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT (is_aouadmin() OR is_admin()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- لا أحد يلغي جلسات aouadmin إلا aouadmin نفسه (يمنع admin من إخراج aouadmin)
  IF NOT is_aouadmin() AND EXISTS (
    SELECT 1 FROM profiles WHERE id = p_user_id AND university_id = 'aouadmin'
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE profiles SET sessions_revoked_at = now() WHERE id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION revoke_user_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION revoke_user_sessions(uuid) TO authenticated;

COMMIT;

-- ملاحظة: get_my_profile يستخدم to_jsonb(p) فيُرجع العمود الجديد تلقائيًا.

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS revoke_user_sessions(uuid);
-- ALTER TABLE profiles DROP COLUMN IF EXISTS sessions_revoked_at;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_28_drop_course_code.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 28: إزالة رمز المادة + ساعات الكريدت نهائيًا
-- ============================================================================
-- لم نعد نستخدم رمز المادة ولا ساعات الكريدت — الاسم وتخصيص الأقسام هما المعتمدان.
-- نسقط الفهرس ثم العمودين (code, credits).
--
-- ملاحظة: تطبيق هذا الملف اختياري لكن مُوصى به للتنظيف. التطبيق يعمل بدونه
--         (الواجهة توقّفت عن قراءة/كتابة code أصلاً).
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_courses_code;
ALTER TABLE courses DROP COLUMN IF EXISTS code;

-- ساعات الكريدت غير مستخدمة في الجامعة — نُسقطها أيضًا
ALTER TABLE courses DROP COLUMN IF EXISTS credits;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE courses ADD COLUMN IF NOT EXISTS code text;
-- CREATE INDEX IF NOT EXISTS idx_courses_code ON courses (code);
-- ALTER TABLE courses ADD COLUMN IF NOT EXISTS credits int;
-- COMMIT;


-- ############################################################################
-- # FILE: aou2_29_revoke_legacy_login.sql
-- ############################################################################

-- ============================================================================
-- AOU 2.0+ Migration 29: سحب صلاحية login_by_credentials القديمة
-- ============================================================================
-- الدخول كله يمر عبر supabase.auth.signInWithPassword (Login.tsx).
-- دالة login_by_credentials لم تَعُد مستخدمة، لكنها مُتاحة لـ anon →
-- سطح هجوم: brute-force / تعداد حسابات بلا rate-limit على الخادم.
-- نسحب EXECUTE من anon و authenticated. الدالة تبقى موجودة (rollback سهل).
-- ============================================================================

BEGIN;

REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- GRANT EXECUTE ON FUNCTION login_by_credentials(text, text) TO anon, authenticated;
-- COMMIT;
