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
