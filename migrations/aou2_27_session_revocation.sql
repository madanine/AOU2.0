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
