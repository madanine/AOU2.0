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
