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
