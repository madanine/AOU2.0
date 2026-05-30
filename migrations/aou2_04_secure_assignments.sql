-- ============================================================================
-- AOU 2.0 — Migration 04: حماية correctAnswer + Server-side Autograde
-- ============================================================================
-- الهدف:
--   • الطلاب لا يقدرون يقرؤون correctAnswer أبداً (لا من DB، لا من Network)
--   • التقدير التلقائي يحدث على السيرفر — الطالب يرسل إجاباته فقط
--   • السيرفر يقارن ويحسب الدرجة ويُخزّن submission
--
-- ⚠️ بعد هذا الـ migration، الطلاب يستخدمون RPCs فقط للوصول لـ assignments.
--    الـ direct SELECT يبقى يعمل للأدمن/المشرف (لأنهم يحتاجون correctAnswer للتصحيح).
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. RPC: get_assignments_for_student
-- ============================================================================
-- يرجع assignments بدون correctAnswer للطلاب.
-- للأدمن/المشرف: يرجع كل البيانات (يحتاجون correctAnswer).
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

  -- طلاب: نزيل correctAnswer من كل سؤال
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
    AND (p_semester_id IS NULL OR a.semester_id = p_semester_id);

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_assignments_for_caller(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_assignments_for_caller(uuid, uuid) TO authenticated;

-- ============================================================================
-- 2. RPC: get_assignment_by_id (بدون correctAnswer للطلاب)
-- ============================================================================
CREATE OR REPLACE FUNCTION get_assignment_by_id(p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  result jsonb;
  a_record assignments%ROWTYPE;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  IF caller_role IN ('admin', 'supervisor') THEN
    result := to_jsonb(a_record);
  ELSE
    result := to_jsonb(a_record) || jsonb_build_object(
      'questions',
      COALESCE(
        (SELECT jsonb_agg(q - 'correctAnswer')
         FROM jsonb_array_elements(a_record.questions) q),
        '[]'::jsonb
      )
    );
  END IF;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_assignment_by_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_assignment_by_id(uuid) TO authenticated;

-- ============================================================================
-- 3. RPC: submit_assignment_with_autograde
-- ============================================================================
-- الطالب يرسل إجاباته → السيرفر يحسب الدرجة → يخزن submission
-- الطالب لا يحتاج (ولا يستطيع) معرفة correctAnswer
CREATE OR REPLACE FUNCTION submit_assignment_with_autograde(
  p_assignment_id uuid,
  p_course_id uuid,
  p_answers text[],
  p_file_name text DEFAULT NULL,
  p_file_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  a_record assignments%ROWTYPE;
  q jsonb;
  q_idx int := 0;
  q_type text;
  correct text;
  given text;
  score int := 0;
  auto_count int := 0;
  has_manual boolean := false;
  total_marks numeric;
  final_grade text;
  submission_id uuid;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  -- ✅ منع التسليم بعد deadline (server-side enforcement)
  IF a_record.deadline IS NOT NULL AND now() > a_record.deadline THEN
    RAISE EXCEPTION 'deadline passed' USING ERRCODE = '23514';
  END IF;

  -- ✅ منع التسليم قبل start_time
  IF a_record.start_time IS NOT NULL AND now() < a_record.start_time THEN
    RAISE EXCEPTION 'assignment not yet started' USING ERRCODE = '23514';
  END IF;

  total_marks := COALESCE((a_record.total_marks)::numeric, 20);

  -- حساب الدرجة بالمقارنة على السيرفر
  FOR q IN SELECT * FROM jsonb_array_elements(COALESCE(a_record.questions, '[]'::jsonb))
  LOOP
    q_type := COALESCE(q ->> 'type', a_record.type);
    correct := q ->> 'correctAnswer';
    given := CASE WHEN array_length(p_answers, 1) > q_idx
                  THEN p_answers[q_idx + 1] ELSE NULL END;

    IF q_type IN ('mcq', 'true_false') THEN
      auto_count := auto_count + 1;
      IF correct IS NOT NULL AND given = correct THEN
        score := score + 1;
      END IF;
    ELSIF q_type IN ('essay', 'file') THEN
      has_manual := true;
    END IF;
    q_idx := q_idx + 1;
  END LOOP;

  -- الدرجة النهائية
  IF has_manual THEN
    final_grade := NULL;  -- يحتاج تصحيح يدوي
  ELSIF auto_count > 0 THEN
    final_grade := regexp_replace(
      round((score::numeric / auto_count) * total_marks, 1)::text,
      '\.0$', ''
    ) || '/' || regexp_replace(total_marks::text, '\.0$', '');
  ELSE
    final_grade := NULL;
  END IF;

  -- upsert submission
  INSERT INTO submissions (
    assignment_id, student_id, course_id, submitted_at,
    answers, file_name, file_url, grade
  ) VALUES (
    p_assignment_id, caller_uuid, p_course_id, now(),
    p_answers, p_file_name, p_file_url, final_grade
  )
  ON CONFLICT (assignment_id, student_id)
  DO UPDATE SET
    submitted_at = now(),
    answers = EXCLUDED.answers,
    file_name = COALESCE(EXCLUDED.file_name, submissions.file_name),
    file_url = COALESCE(EXCLUDED.file_url, submissions.file_url),
    grade = EXCLUDED.grade
  RETURNING id INTO submission_id;

  RETURN jsonb_build_object(
    'submission_id', submission_id,
    'grade', final_grade,
    'auto_count', auto_count,
    'has_manual', has_manual
  );
END;
$$;

REVOKE ALL ON FUNCTION submit_assignment_with_autograde(uuid, uuid, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_assignment_with_autograde(uuid, uuid, text[], text, text) TO authenticated;

-- ============================================================================
-- 4. تعديل RLS على assignments — منع SELECT المباشر للطلاب
-- ============================================================================
-- بعد هذه الـ migration، الطلاب يقرؤون assignments فقط عبر RPC
-- (الذي يُخفي correctAnswer)

-- نحذف policy "authenticated reads assignments" التي تسمح للطلاب
DROP POLICY IF EXISTS "authenticated reads assignments" ON assignments;

-- الأدمن/المشرف يقرؤون مباشرة (يحتاجون correctAnswer للتصحيح)
DROP POLICY IF EXISTS "admins/supervisors read assignments" ON assignments;
CREATE POLICY "admins/supervisors read assignments" ON assignments FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin() OR is_supervisor()
);

-- الطلاب لا يقدرون SELECT مباشر — RPC فقط
-- (no policy = no access for students)

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "admins/supervisors read assignments" ON assignments;
-- CREATE POLICY "authenticated reads assignments" ON assignments FOR SELECT TO authenticated USING (true);
-- DROP FUNCTION IF EXISTS submit_assignment_with_autograde(uuid, uuid, text[], text, text);
-- DROP FUNCTION IF EXISTS get_assignment_by_id(uuid);
-- DROP FUNCTION IF EXISTS get_assignments_for_caller(uuid, uuid);
-- COMMIT;
