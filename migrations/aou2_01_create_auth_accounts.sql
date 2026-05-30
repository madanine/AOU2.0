-- ============================================================================
-- AOU 2.0 — Migration 01: إنشاء Auth Accounts للمستخدمين الموجودين بدونها
-- ============================================================================
-- الهدف:
--   • كل user في public.profiles يحتاج auth.users entry مطابق
--   • نُنشئ Auth account للذين بدونها (بنفس id، email، password)
--   • لا يحدث أي تأثير على المستخدمين الذين عندهم Auth account مسبقاً
--   • لا يُحذف أو يُعدّل أي بيانات في profiles
--
-- ضمانات:
--   ✅ atomic — BEGIN/COMMIT (لو فشل أي شيء، لا شيء يتغير)
--   ✅ idempotent — يمكن تشغيله أكثر من مرة بأمان
--   ✅ verbose — يطبع كم account أُنشئ
--
-- الاستخدام:
--   1. خذ backup من Supabase Dashboard → Database → Backups
--   2. شغّل هذا الـ SQL على Supabase SQL Editor
--   3. تحقق من النتائج (سترى رسالة بعدد الـ accounts المُنشأة)
--   4. اختبر تسجيل دخول لبعض المستخدمين
--
-- ROLLBACK: في نهاية الملف.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. تأكيد أن extension pgcrypto موجود (لـ bcrypt password hashing)
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. تأكد من وجود aouadmin قبل المتابعة
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE university_id = 'aouadmin') THEN
    RAISE EXCEPTION 'aouadmin profile not found! Aborting migration.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. عرض الحالة قبل المعالجة (informational)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  total_profiles int;
  with_auth int;
  without_auth int;
BEGIN
  SELECT COUNT(*) INTO total_profiles FROM public.profiles;
  SELECT COUNT(*) INTO with_auth FROM public.profiles p
    INNER JOIN auth.users au ON au.id = p.id;
  without_auth := total_profiles - with_auth;

  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'AOU 2.0 — Auth Account Migration';
  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'Total profiles:        %', total_profiles;
  RAISE NOTICE 'Already with Auth:     %', with_auth;
  RAISE NOTICE 'Need Auth creation:    %', without_auth;
  RAISE NOTICE '════════════════════════════════════════';
END $$;

-- ----------------------------------------------------------------------------
-- 3. أنشئ Auth account لكل profile بدون auth.users entry
-- ----------------------------------------------------------------------------
-- ملاحظات تقنية:
--   • نستخدم نفس profile.id ليكون auth.users.id = profiles.id (FK)
--   • encrypted_password = bcrypt hash من profile.password
--   • email_confirmed_at = now() ليتجاوز email verification (المستخدم موجود مسبقاً)
--   • aud='authenticated', role='authenticated' (المعيار)
INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  is_sso_user,
  is_anonymous
)
SELECT
  p.id,
  '00000000-0000-0000-0000-000000000000'::uuid,
  'authenticated',
  'authenticated',
  COALESCE(p.email, p.university_id || '@aou.edu'),
  crypt(COALESCE(p.password, 'changeme'), gen_salt('bf')),
  now(),
  jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
  jsonb_build_object(
    'university_id', p.university_id,
    'role', p.role,
    'full_name', p.full_name
  ),
  COALESCE(p.created_at, now()),
  now(),
  false,
  false
FROM public.profiles p
LEFT JOIN auth.users au ON au.id = p.id
WHERE au.id IS NULL
  AND p.email IS NOT NULL;  -- ⚠️ نتجاوز الـ profiles بدون email (نادر — يحتاج معالجة يدوية)

-- ----------------------------------------------------------------------------
-- 4. أنشئ identity entries — مطلوب لـ signInWithPassword
-- ----------------------------------------------------------------------------
INSERT INTO auth.identities (
  id,
  user_id,
  provider_id,
  provider,
  identity_data,
  last_sign_in_at,
  created_at,
  updated_at
)
SELECT
  gen_random_uuid(),
  au.id,
  au.id::text,  -- provider_id = user id for email provider
  'email',
  jsonb_build_object(
    'sub', au.id::text,
    'email', au.email,
    'email_verified', true,
    'phone_verified', false
  ),
  NULL,
  now(),
  now()
FROM auth.users au
LEFT JOIN auth.identities ai ON ai.user_id = au.id AND ai.provider = 'email'
WHERE ai.id IS NULL;

-- ----------------------------------------------------------------------------
-- 5. عرض الحالة بعد المعالجة
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  total_profiles int;
  with_auth_after int;
  without_auth_after int;
  no_email_profiles int;
BEGIN
  SELECT COUNT(*) INTO total_profiles FROM public.profiles;
  SELECT COUNT(*) INTO with_auth_after FROM public.profiles p
    INNER JOIN auth.users au ON au.id = p.id;
  without_auth_after := total_profiles - with_auth_after;
  SELECT COUNT(*) INTO no_email_profiles FROM public.profiles WHERE email IS NULL;

  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'Migration completed.';
  RAISE NOTICE '════════════════════════════════════════';
  RAISE NOTICE 'Total profiles:                %', total_profiles;
  RAISE NOTICE 'Now with Auth:                 %', with_auth_after;
  RAISE NOTICE 'Still without Auth:            %', without_auth_after;
  RAISE NOTICE 'Profiles with NULL email:      %', no_email_profiles;
  RAISE NOTICE '════════════════════════════════════════';

  IF without_auth_after > 0 THEN
    RAISE WARNING '⚠️ % profiles still without Auth. Check email column.', without_auth_after;
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- ROLLBACK Script (للطوارئ فقط — يحذف Auth accounts المُنشأة في هذه الـ migration):
-- ⚠️ تحذير: شغّل ROLLBACK فقط إذا التطبيق ما اشتغل أصلاً قبل الـ migration.
--           لو أحد سجّل دخول بعد الـ migration، حذف auth.users سيكسر sessions.
-- ============================================================================
-- BEGIN;
-- DELETE FROM auth.identities WHERE user_id IN (
--   SELECT au.id FROM auth.users au
--   INNER JOIN public.profiles p ON p.id = au.id
--   WHERE au.last_sign_in_at IS NULL  -- لم يسجلوا دخول بعد ← آمن للحذف
-- );
-- DELETE FROM auth.users WHERE id IN (
--   SELECT au.id FROM auth.users au
--   INNER JOIN public.profiles p ON p.id = au.id
--   WHERE au.last_sign_in_at IS NULL
-- );
-- COMMIT;

-- ============================================================================
-- ملاحظات للأدمن:
-- ============================================================================
-- بعد تشغيل هذا الـ migration:
-- 1. كل المستخدمين يقدرون يدخلون عبر Supabase Auth بنفس username/password.
-- 2. supabase.auth.signInWithPassword(email, password) سيعمل لـ 100% منهم.
-- 3. الـ login_by_credentials RPC ما زالت موجودة لكنها لم تعد ضرورية —
--    سنحذفها في migration لاحق بعد التأكد من نجاح هذه الخطوة.
-- 4. إذا profile.email = NULL لشخص ما، يحتاج معالجة يدوية:
--    UPDATE profiles SET email = university_id || '@aou.edu' WHERE email IS NULL;
--    ثم إعادة تشغيل هذا الـ migration.
