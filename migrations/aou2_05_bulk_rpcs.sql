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
