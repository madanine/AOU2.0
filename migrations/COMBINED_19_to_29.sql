-- ============================================================================
-- AOU 2.0+ — ملف الترحيلات المُجمّع (aou2_19 → aou2_29)
-- ============================================================================
-- الصق هذا الملف كاملاً في Supabase SQL Editor ونفّذه مرة واحدة.
-- مرتب بالتسلسل. كل الملفات idempotent (IF NOT EXISTS / CREATE OR REPLACE).
-- يتطلب أن تكون aou2_02 + aou2_03 + aou2_06 مطبّقة مسبقاً.
-- ============================================================================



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
