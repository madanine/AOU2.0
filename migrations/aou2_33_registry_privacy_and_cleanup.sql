-- ============================================================================
-- AOU 2.0+ Migration 33: خصوصية سجل الأرقام + تنظيف مجدوَل لسجل الأخطاء
-- ============================================================================
-- يصلح:
--   1. كان التسجيل يقرأ allowed_students مباشرةً كـ anon → أي شخص معه anon key
--      (وهو عام في الواجهة) يقدر يسحب كل الأرقام الجامعية + الأسماء (تسريب خصوصية).
--      الحل: RPC آمن يرجّع { exists, is_used } للرقم المطلوب فقط، ومنع SELECT المباشر للزوار.
--   2. جدولة حذف سجلات client_error_log الأقدم من 30 يوماً (إن كان pg_cron مفعّلاً).
--
-- المتطلبات: aou2_32 مطبقة (لجزء التنظيف). جزء الـ RPC مستقل.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1) RPC آمن للتحقق من الرقم الجامعي (لا يكشف السجل كاملاً)
-- ============================================================================
CREATE OR REPLACE FUNCTION check_university_id_available(p_university_id text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_used boolean;
BEGIN
  SELECT id, is_used INTO v_id, v_used
  FROM allowed_students
  WHERE university_id = btrim(p_university_id)
  LIMIT 1;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('exists', false);
  END IF;

  RETURN jsonb_build_object('exists', true, 'is_used', COALESCE(v_used, false));
END;
$$;

REVOKE ALL ON FUNCTION check_university_id_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION check_university_id_available(text) TO anon, authenticated;

-- منع الزوار (anon) من قراءة الجدول مباشرةً — التحقق يتم عبر الـ RPC أعلاه فقط.
-- (الأدمن المصادق يبقى عبر سياسات RLS الحالية؛ هذا يلغي امتياز anon على مستوى الجدول.)
REVOKE SELECT ON allowed_students FROM anon;

-- ============================================================================
-- 2) تنظيف مجدوَل لسجل أخطاء العميل (إن وُجد pg_cron + الجدول)
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'client_error_log') THEN
    PERFORM cron.schedule(
      'purge-client-error-log',
      '0 3 * * *',
      $cron$DELETE FROM client_error_log WHERE created_at < now() - interval '30 days'$cron$
    );
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
--   1. كزائر (anon): select * from allowed_students  → يجب أن يفشل/يرجع لا شيء.
--   2. كزائر: select check_university_id_available('EXISTING_ID') → { exists:true, is_used:... }
--   3. التسجيل بطالب جديد يعمل (الواجهة تستخدم الـ RPC تلقائياً).
-- ============================================================================

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- GRANT SELECT ON allowed_students TO anon;   -- يعيد السلوك القديم (غير موصى به)
-- DROP FUNCTION IF EXISTS check_university_id_available(text);
-- -- SELECT cron.unschedule('purge-client-error-log');
-- COMMIT;
