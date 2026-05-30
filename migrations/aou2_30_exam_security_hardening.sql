-- ============================================================================
-- AOU 2.0+ Migration 30: تشديد أمان نظام الاختبارات
-- ============================================================================
-- يصلح:
--   1. get_exam_questions_for_student لا يفحص: التسجيل، الوقت، المحاولة → أي طالب
--      authenticated يقدر يطلب أسئلة اختبار منشور قبل وقته.
--   2. عرض نتائج الطالب يستدعي getExamQuestions المباشر بينما RLS يحجبه.
--   3. exams / exam_attempts / exam_answers / exam_exceptions بدون RLS.
--
-- المتطلبات: aou2_01..aou2_29 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: تشديد get_exam_questions_for_student
--   - يفحص دور المستدعي
--   - للطلاب: تسجيل في المادة + الفصل، الاختبار منشور، الوقت ضمن النطاق
--             (مع احترام exam_exceptions)، والمحاولة ليست مسلمة.
-- ============================================================================

CREATE OR REPLACE FUNCTION get_exam_questions_for_student(p_exam_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  exam_record exams%ROWTYPE;
  enrollment_exists boolean;
  attempt_submitted boolean;
  exception_end timestamptz;
  effective_end timestamptz;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO exam_record FROM exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exam not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- أدمن/مشرف: كل البيانات بدون قيود
  IF caller_role IN ('admin', 'supervisor') THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'exam_id', q.exam_id,
        'type', q.type,
        'question_text', q.question_text,
        'marks', q.marks,
        'order_index', q.order_index,
        'matrix_rows', q.matrix_rows,
        'matrix_answers', q.matrix_answers,
        'created_at', q.created_at,
        'exam_options', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', o.id,
            'question_id', o.question_id,
            'option_text', o.option_text,
            'is_correct', o.is_correct,
            'order_index', o.order_index
          ) ORDER BY o.order_index), '[]'::jsonb)
          FROM exam_options o WHERE o.question_id = q.id
        )
      ) ORDER BY q.order_index
    ), '[]'::jsonb) INTO result
    FROM exam_questions q WHERE q.exam_id = p_exam_id;
    RETURN result;
  END IF;

  -- طالب: شروط صارمة على السيرفر
  IF NOT exam_record.is_published THEN
    RAISE EXCEPTION 'exam not published' USING ERRCODE = '42501';
  END IF;

  -- التسجيل في نفس المادة + الفصل
  SELECT EXISTS (
    SELECT 1 FROM enrollments e
    WHERE e.student_id = caller_uuid
      AND e.course_id = exam_record.course_id
      AND e.semester_id = exam_record.semester_id
  ) INTO enrollment_exists;

  IF NOT enrollment_exists THEN
    RAISE EXCEPTION 'not enrolled' USING ERRCODE = '42501';
  END IF;

  -- وقت الاختبار (مع امتداد exception)
  SELECT extended_until INTO exception_end
  FROM exam_exceptions
  WHERE exam_id = p_exam_id AND student_id = caller_uuid;

  effective_end := COALESCE(exception_end, exam_record.end_at);

  IF NOW() < exam_record.start_at THEN
    RAISE EXCEPTION 'exam not started' USING ERRCODE = '42501';
  END IF;
  IF NOW() > effective_end THEN
    RAISE EXCEPTION 'exam ended' USING ERRCODE = '42501';
  END IF;

  -- لو سلّم بالفعل، النتائج تأتي من RPC منفصل
  SELECT is_submitted INTO attempt_submitted
  FROM exam_attempts
  WHERE exam_id = p_exam_id AND student_id = caller_uuid;

  IF attempt_submitted = true THEN
    RAISE EXCEPTION 'already submitted' USING ERRCODE = '42501';
  END IF;

  -- إرجاع الأسئلة بدون الإجابات الصحيحة
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'exam_id', q.exam_id,
      'type', q.type,
      'question_text', q.question_text,
      'marks', q.marks,
      'order_index', q.order_index,
      'matrix_rows', q.matrix_rows,
      'matrix_answers', NULL,
      'created_at', q.created_at,
      'exam_options', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', o.id,
          'question_id', o.question_id,
          'option_text', o.option_text,
          'is_correct', NULL,
          'order_index', o.order_index
        ) ORDER BY o.order_index), '[]'::jsonb)
        FROM exam_options o WHERE o.question_id = q.id
      )
    ) ORDER BY q.order_index
  ), '[]'::jsonb) INTO result
  FROM exam_questions q WHERE q.exam_id = p_exam_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_exam_questions_for_student(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_exam_questions_for_student(uuid) TO authenticated;


-- ============================================================================
-- FIX 2: RPC لعرض نتائج الطالب بعد is_results_released
--   يرجع: المحاولة، الأسئلة الكاملة (مع الإجابات الصحيحة)، إجابات الطالب.
--   شروط الطالب: محاولة مسلمة + النتائج معلنة.
-- ============================================================================

CREATE OR REPLACE FUNCTION get_exam_results_for_student(p_exam_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  exam_record exams%ROWTYPE;
  attempt_record exam_attempts%ROWTYPE;
  questions jsonb;
  answers jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO exam_record FROM exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exam not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- محاولة الطالب نفسه
  IF caller_role NOT IN ('admin', 'supervisor') THEN
    IF NOT exam_record.is_results_released THEN
      RAISE EXCEPTION 'results not released' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO attempt_record FROM exam_attempts
    WHERE exam_id = p_exam_id AND student_id = caller_uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'attempt not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT attempt_record.is_submitted THEN
      RAISE EXCEPTION 'attempt not submitted' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- الأسئلة (مع الإجابات الصحيحة لأنها بعد الإعلان)
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'exam_id', q.exam_id,
      'type', q.type,
      'question_text', q.question_text,
      'marks', q.marks,
      'order_index', q.order_index,
      'matrix_rows', q.matrix_rows,
      'matrix_answers', q.matrix_answers,
      'created_at', q.created_at,
      'exam_options', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', o.id,
          'question_id', o.question_id,
          'option_text', o.option_text,
          'is_correct', o.is_correct,
          'order_index', o.order_index
        ) ORDER BY o.order_index), '[]'::jsonb)
        FROM exam_options o WHERE o.question_id = q.id
      )
    ) ORDER BY q.order_index
  ), '[]'::jsonb) INTO questions
  FROM exam_questions q WHERE q.exam_id = p_exam_id;

  -- إجابات الطالب لمحاولته
  IF attempt_record.id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'attempt_id', a.attempt_id,
        'question_id', a.question_id,
        'selected_option_id', a.selected_option_id,
        'essay_answer', a.essay_answer,
        'matrix_selections', a.matrix_selections,
        'is_correct', a.is_correct,
        'awarded_marks', a.awarded_marks,
        'created_at', a.created_at
      )
    ), '[]'::jsonb) INTO answers
    FROM exam_answers a WHERE a.attempt_id = attempt_record.id;
  ELSE
    answers := '[]'::jsonb;
  END IF;

  RETURN jsonb_build_object(
    'attempt', CASE WHEN attempt_record.id IS NOT NULL THEN
      jsonb_build_object(
        'id', attempt_record.id,
        'exam_id', attempt_record.exam_id,
        'student_id', attempt_record.student_id,
        'started_at', attempt_record.started_at,
        'submitted_at', attempt_record.submitted_at,
        'total_score', attempt_record.total_score,
        'is_submitted', attempt_record.is_submitted,
        'created_at', attempt_record.created_at
      )
    ELSE NULL END,
    'questions', questions,
    'answers', answers
  );
END;
$$;

REVOKE ALL ON FUNCTION get_exam_results_for_student(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_exam_results_for_student(uuid) TO authenticated;


-- ============================================================================
-- FIX 3: تفعيل RLS على exams
--   - الطلاب يرون فقط الاختبارات المنشورة لمواد مسجلين فيها.
--   - الأدمن/المشرف يرون الجميع.
--   - الكتابة للأدمن فقط.
-- ============================================================================

ALTER TABLE exams ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exams'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exams', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read enrolled published exams" ON exams FOR SELECT TO authenticated
USING (
  is_published = true
  AND EXISTS (
    SELECT 1 FROM enrollments e
    WHERE e.student_id = auth.uid()
      AND e.course_id = exams.course_id
      AND e.semester_id = exams.semester_id
  )
);

CREATE POLICY "admins/supervisors read all exams" ON exams FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins write exams" ON exams FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));


-- ============================================================================
-- FIX 4: تفعيل RLS على exam_attempts
--   - الطالب يقرأ/يكتب محاولاته فقط، وُيقفل التعديل بعد التسليم.
--   - submit_complete_exam RPC (SECURITY DEFINER) يكمل التسليم بتجاوز RLS.
-- ============================================================================

ALTER TABLE exam_attempts ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_attempts'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_attempts', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own attempts" ON exam_attempts FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "students insert own attempts" ON exam_attempts FOR INSERT TO authenticated
WITH CHECK (
  student_id = auth.uid()
  AND EXISTS (
    SELECT 1 FROM exams x
    JOIN enrollments e ON e.course_id = x.course_id AND e.semester_id = x.semester_id
    WHERE x.id = exam_attempts.exam_id
      AND x.is_published = true
      AND e.student_id = auth.uid()
  )
);

CREATE POLICY "admins/supervisors read all attempts" ON exam_attempts FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins manage attempts" ON exam_attempts FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));


-- ============================================================================
-- FIX 5: تفعيل RLS على exam_answers
--   - الطالب يقرأ/يكتب إجابات محاولاته فقط (قبل التسليم).
-- ============================================================================

ALTER TABLE exam_answers ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_answers'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_answers', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own answers" ON exam_answers FOR SELECT TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM exam_attempts ea
    WHERE ea.id = exam_answers.attempt_id
      AND ea.student_id = auth.uid()
  )
);

CREATE POLICY "students insert own answers" ON exam_answers FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM exam_attempts ea
    WHERE ea.id = exam_answers.attempt_id
      AND ea.student_id = auth.uid()
      AND ea.is_submitted = false
  )
);

CREATE POLICY "students update own answers" ON exam_answers FOR UPDATE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM exam_attempts ea
    WHERE ea.id = exam_answers.attempt_id
      AND ea.student_id = auth.uid()
      AND ea.is_submitted = false
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1 FROM exam_attempts ea
    WHERE ea.id = exam_answers.attempt_id
      AND ea.student_id = auth.uid()
      AND ea.is_submitted = false
  )
);

CREATE POLICY "students delete own answers" ON exam_answers FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM exam_attempts ea
    WHERE ea.id = exam_answers.attempt_id
      AND ea.student_id = auth.uid()
      AND ea.is_submitted = false
  )
);

CREATE POLICY "admins/supervisors read all answers" ON exam_answers FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins manage answers" ON exam_answers FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));


-- ============================================================================
-- FIX 6: تفعيل RLS على exam_exceptions
--   - الطالب يقرأ امتداداته الخاصة فقط.
--   - الأدمن يدير الجميع.
-- ============================================================================

ALTER TABLE exam_exceptions ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_exceptions'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_exceptions', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own exceptions" ON exam_exceptions FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "admins/supervisors read all exceptions" ON exam_exceptions FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins manage exceptions" ON exam_exceptions FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));


COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب غير مسجل في مادة: SELECT من exams لاختبار مادة أخرى → صفر صفوف.
-- 2. كطالب: rpc get_exam_questions_for_student قبل start_at → خطأ exam not started.
-- 3. كطالب: rpc get_exam_questions_for_student بعد end_at → خطأ exam ended.
-- 4. كطالب: rpc get_exam_questions_for_student لاختبار غير مسجل فيه → not enrolled.
-- 5. كطالب مسلّم: rpc get_exam_questions_for_student → already submitted.
-- 6. كطالب: rpc get_exam_results_for_student قبل is_results_released → results not released.
-- 7. كطالب: INSERT exam_attempts لطالب آخر → ممنوع (WITH CHECK).
-- 8. submit_complete_exam كـ SECURITY DEFINER يكمل بتجاوز RLS → يعمل طبيعي.
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE exams DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE exam_attempts DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE exam_answers DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE exam_exceptions DISABLE ROW LEVEL SECURITY;
-- DROP FUNCTION IF EXISTS get_exam_results_for_student(uuid);
-- -- (get_exam_questions_for_student يبقى لكن يعود لنسخة aou2_15)
-- COMMIT;
-- ============================================================================
