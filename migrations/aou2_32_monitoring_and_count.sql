-- ============================================================================
-- AOU 2.0+ Migration 32: مراقبة أخطاء العميل + عدّاد إشعارات خفيف
-- ============================================================================
-- يضيف:
--   1. get_my_unread_notification_count(): يرجّع رقم العدّ فقط (بدل جلب 100 صف
--      + كل القراءات كل دقيقتين لكل مستخدم) → Egress أقل بكثير.
--   2. client_error_log: جدول لأخطاء العميل (الواجهة كانت تجمعها في الذاكرة وتضيع).
--      INSERT للمستخدم المصادق فقط (صفّه)، SELECT للأدمن فقط.
--
-- المتطلبات: aou2_03 (الدوال المساعدة is_admin/is_aouadmin/is_supervisor) + aou2_23
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1) عدّاد الإشعارات غير المقروءة — يطابق سياسة SELECT في notifications تماماً
-- ============================================================================
CREATE OR REPLACE FUNCTION get_my_unread_notification_count()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  cnt integer;
BEGIN
  IF uid IS NULL THEN RETURN 0; END IF;

  SELECT count(*)::int INTO cnt
  FROM notifications n
  WHERE (
        is_aouadmin() OR is_admin()
        OR n.audience_type = 'all'
        OR (n.audience_type = 'user' AND n.audience_id = uid)
        OR (n.audience_type = 'supervisors' AND is_supervisor())
        OR (n.audience_type = 'admins' AND is_admin())
        OR (n.audience_type = 'course' AND n.audience_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM enrollments e
              WHERE e.course_id = n.audience_id AND e.student_id = uid
            ))
      )
    AND NOT EXISTS (
        SELECT 1 FROM notification_reads r
        WHERE r.notification_id = n.id AND r.user_id = uid
      );

  RETURN COALESCE(cnt, 0);
END;
$$;

REVOKE ALL ON FUNCTION get_my_unread_notification_count() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_unread_notification_count() TO authenticated;


-- ============================================================================
-- 2) سجل أخطاء العميل
-- ============================================================================
CREATE TABLE IF NOT EXISTS client_error_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  message text NOT NULL,
  stack text,
  url text,
  user_agent text,
  app_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_error_created ON client_error_log (created_at DESC);

ALTER TABLE client_error_log ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.client_error_log'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.client_error_log', pol.polname);
  END LOOP;
END $$;

-- المستخدم المصادق يُدرج صفّه فقط (يمنع انتحال user_id لغيره)
CREATE POLICY "authenticated insert own errors" ON client_error_log
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() OR user_id IS NULL);

-- الأدمن فقط يقرأ
CREATE POLICY "admins read errors" ON client_error_log
  FOR SELECT TO authenticated
  USING (is_aouadmin() OR is_admin());

COMMIT;

-- ============================================================================
-- صيانة (شغّلها يدوياً أو عبر cron job لتفادي تضخّم الجدول):
--   DELETE FROM client_error_log WHERE created_at < now() - interval '30 days';
-- ============================================================================

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_my_unread_notification_count();
-- DROP TABLE IF EXISTS client_error_log;
-- COMMIT;
