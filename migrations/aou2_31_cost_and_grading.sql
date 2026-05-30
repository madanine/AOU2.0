-- ============================================================================
-- AOU 2.0+ Migration 31: تقليل التكلفة + تسريع تصحيح الاختبارات
-- ============================================================================
-- يصلح:
--   1. get_assignments_for_caller: الطالب كان يجلب كل تكاليف كل المواد (Egress زائد).
--      الآن يُرجع للطالب فقط تكاليف المواد المسجَّل فيها.
--   2. N+1 عند إصدار/احتساب نتائج الاختبار: كان UPDATE لكل إجابة + لكل محاولة.
--      RPC جديد يطبّق الدرجات المحسوبة دفعة واحدة (لا منطق تصحيح داخله — يطبّق فقط).
--
-- المتطلبات: aou2_01..aou2_30 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: get_assignments_for_caller — فلترة الطلاب حسب التسجيل
--   admin/supervisor: السلوك كما هو (كل البيانات، حسب الفلاتر الاختيارية).
--   student: تكاليف المواد المسجَّل فيها فقط، وبدون correctAnswer.
-- ============================================================================

CREATE OR REPLACE FUNCTION get_assignments_for_caller(
  p_course_id uuid DEFAULT NULL,
  p_semester_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- admin/supervisor: كل البيانات بما فيها correctAnswer
  IF caller_role IN ('admin', 'supervisor') THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]'::jsonb) INTO result
    FROM assignments a
    WHERE (p_course_id IS NULL OR a.course_id = p_course_id)
      AND (p_semester_id IS NULL OR a.semester_id = p_semester_id);
    RETURN result;
  END IF;

  -- طلاب: تكاليف المواد المسجَّل فيها فقط + إزالة correctAnswer من كل سؤال
  SELECT COALESCE(jsonb_agg(
    to_jsonb(a) || jsonb_build_object(
      'questions',
      COALESCE(
        (SELECT jsonb_agg(q - 'correctAnswer')
         FROM jsonb_array_elements(a.questions) q),
        '[]'::jsonb
      )
    )
  ), '[]'::jsonb) INTO result
  FROM assignments a
  WHERE (p_course_id IS NULL OR a.course_id = p_course_id)
    AND (p_semester_id IS NULL OR a.semester_id = p_semester_id)
    AND EXISTS (
      SELECT 1 FROM enrollments e
      WHERE e.student_id = caller_uuid
        AND e.course_id = a.course_id
        AND e.semester_id = a.semester_id
    );

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_assignments_for_caller(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_assignments_for_caller(uuid, uuid) TO authenticated;


-- ============================================================================
-- FIX 2: apply_exam_grades — تطبيق درجات محسوبة مسبقاً دفعة واحدة
--   - لا يحتوي منطق تصحيح (يبقى في العميل لتفادي أي اختلاف عن السلوك الحالي).
--   - يطبّق فقط: awarded_marks/is_correct لكل إجابة، و total_score لكل محاولة.
--   - أدمن فقط (is_admin_with('exams')).
--   - يتحقق أن كل الإجابات/المحاولات تخص نفس الاختبار p_exam_id (حماية).
--
-- p_answer_grades: [{ "id": uuid, "awarded_marks": numeric, "is_correct": bool }, ...]
-- p_attempt_scores: [{ "id": uuid, "total_score": numeric }, ...]
-- ============================================================================

CREATE OR REPLACE FUNCTION apply_exam_grades(
  p_exam_id uuid,
  p_answer_grades jsonb,
  p_attempt_scores jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT (is_aouadmin() OR is_admin_with('exams')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- تطبيق درجات الإجابات (مقيَّد بإجابات محاولات هذا الاختبار فقط)
  IF p_answer_grades IS NOT NULL AND jsonb_typeof(p_answer_grades) = 'array' THEN
    UPDATE exam_answers ea
    SET awarded_marks = (g.value ->> 'awarded_marks')::numeric,
        is_correct    = (g.value ->> 'is_correct')::boolean
    FROM jsonb_array_elements(p_answer_grades) AS g(value)
    WHERE ea.id = (g.value ->> 'id')::uuid
      AND EXISTS (
        SELECT 1 FROM exam_attempts at
        WHERE at.id = ea.attempt_id AND at.exam_id = p_exam_id
      );
  END IF;

  -- تطبيق مجاميع المحاولات (مقيَّد بمحاولات هذا الاختبار فقط)
  IF p_attempt_scores IS NOT NULL AND jsonb_typeof(p_attempt_scores) = 'array' THEN
    UPDATE exam_attempts at
    SET total_score = (s.value ->> 'total_score')::numeric
    FROM jsonb_array_elements(p_attempt_scores) AS s(value)
    WHERE at.id = (s.value ->> 'id')::uuid
      AND at.exam_id = p_exam_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION apply_exam_grades(uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION apply_exam_grades(uuid, jsonb, jsonb) TO authenticated;


COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب مسجَّل في مادة واحدة: rpc get_assignments_for_caller(null,null)
--    يُرجع تكاليف تلك المادة فقط (ليس كل المواد).
-- 2. كأدمن: نفس الـ RPC يُرجع كل التكاليف كما قبل.
-- 3. apply_exam_grades من حساب طالب → forbidden.
-- 4. apply_exam_grades بإجابة لا تخص p_exam_id → لا تتأثر (WHERE يحميها).
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS apply_exam_grades(uuid, jsonb, jsonb);
-- -- لإرجاع get_assignments_for_caller لنسخة aou2_04: أعد تشغيل تعريفها من aou2_04.
-- COMMIT;
-- ============================================================================
