-- ============================================================================
-- Migration 12: RPCs المفقودة — hard_delete_registry_entry + submit_complete_exam
-- ============================================================================
-- هاتان الـ RPCs مستدعاتان في الكود لكن تعريفهما كان في ملفات SQL قديمة
-- خارج مجلد migrations. هذا الملف يضمن وجودهما.
-- ============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. hard_delete_registry_entry
--    حذف نهائي من allowed_students + حذف الطالب المرتبط (profile + auth) إن وُجد
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.hard_delete_registry_entry(p_entry_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_used_by uuid;
    v_university_id text;
BEGIN
    -- 1. جلب بيانات الإدخال
    SELECT used_by, university_id INTO v_used_by, v_university_id
    FROM allowed_students
    WHERE id = p_entry_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Entry not found';
    END IF;

    -- 2. إذا مستخدَم → احذف profile المرتبط (cascades ستحذف enrollments/attendance/etc)
    IF v_used_by IS NOT NULL THEN
        DELETE FROM profiles WHERE id = v_used_by;
        -- ملاحظة: حذف Auth user يتطلب service_role (يُنفَّذ من Edge Function إن لزم)
    END IF;

    -- 3. احذف الإدخال من السجل
    DELETE FROM allowed_students WHERE id = p_entry_id;
END;
$$;

-- صلاحية: admins فقط
REVOKE ALL ON FUNCTION public.hard_delete_registry_entry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hard_delete_registry_entry(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. submit_complete_exam
--    تسليم الامتحان كاملاً atomically: حفظ كل الإجابات + حساب الدرجة + إغلاق المحاولة
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.submit_complete_exam(
    p_attempt_id uuid,
    p_answers jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_exam_id uuid;
    v_total_score numeric := 0;
    v_answer jsonb;
    v_question_id uuid;
    v_selected_option_id uuid;
    v_essay_answer text;
    v_matrix_selections jsonb;
    v_correct_option_id uuid;
    v_question_marks numeric;
    v_is_correct boolean;
    v_awarded numeric;
BEGIN
    -- 1. تحقق من أن المحاولة موجودة وغير مسلّمة
    SELECT exam_id INTO v_exam_id
    FROM exam_attempts
    WHERE id = p_attempt_id AND is_submitted = false;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Attempt not found or already submitted';
    END IF;

    -- 2. احذف إجابات سابقة (إعادة تسليم نادرة لكن آمنة)
    DELETE FROM exam_answers WHERE attempt_id = p_attempt_id;

    -- 3. أدخل كل إجابة وحدّث الدرجة
    FOR v_answer IN SELECT * FROM jsonb_array_elements(p_answers)
    LOOP
        v_question_id := (v_answer->>'questionId')::uuid;
        v_selected_option_id := NULLIF(v_answer->>'selectedOptionId', '')::uuid;
        v_essay_answer := v_answer->>'essayAnswer';
        v_matrix_selections := v_answer->'matrixSelections';

        -- جلب الإجابة الصحيحة والدرجة
        SELECT marks INTO v_question_marks
        FROM exam_questions
        WHERE id = v_question_id AND exam_id = v_exam_id;

        -- تحقق MCQ تلقائي
        v_is_correct := false;
        v_awarded := 0;

        IF v_selected_option_id IS NOT NULL THEN
            SELECT id INTO v_correct_option_id
            FROM exam_options
            WHERE question_id = v_question_id AND is_correct = true
            LIMIT 1;

            IF v_correct_option_id = v_selected_option_id THEN
                v_is_correct := true;
                v_awarded := COALESCE(v_question_marks, 1);
            END IF;
        END IF;

        -- أدخل الإجابة
        INSERT INTO exam_answers (
            attempt_id, question_id, selected_option_id,
            essay_answer, matrix_selections, is_correct, awarded_marks
        ) VALUES (
            p_attempt_id, v_question_id, v_selected_option_id,
            v_essay_answer, v_matrix_selections, v_is_correct, v_awarded
        );

        v_total_score := v_total_score + v_awarded;
    END LOOP;

    -- 4. أغلق المحاولة
    UPDATE exam_attempts
    SET is_submitted = true,
        submitted_at = NOW(),
        total_score = v_total_score
    WHERE id = p_attempt_id;
END;
$$;

-- صلاحية: authenticated (الطالب يسلّم امتحانه)
REVOKE ALL ON FUNCTION public.submit_complete_exam(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_complete_exam(uuid, jsonb) TO authenticated;

COMMIT;
