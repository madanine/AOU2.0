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
