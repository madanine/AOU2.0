-- ============================================================================
-- AOU 2.0+ Migration 16: إصلاحات أمنية (الدفعة الثانية)
-- ============================================================================
-- يصلح:
--   1. submit_complete_exam — أي طالب كان يقدر يسلّم محاولة طالب آخر
--   2. validate_grading_scheme — grading_scheme = NULL كان يتجاوز التحقق
--   3. RLS حذف الأدمن الفرعيين — فصل صلاحية deleteAdmin عن manageAdmins
--
-- المتطلبات: aou2_01..aou2_15 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: submit_complete_exam — تحقق من ملكية المحاولة
-- ============================================================================
-- قبل: SELECT ... WHERE id = p_attempt_id AND is_submitted = false
--      → أي طالب مصادق يستدعي RPC بـ attempt_id لطالب آخر يسلّمه باسمه.
-- بعد: نضيف AND student_id = auth.uid() — الطالب يسلّم محاولته فقط.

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
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
    END IF;

    -- 1. تحقق من أن المحاولة موجودة، غير مسلّمة، ومملوكة للمستدعي
    SELECT exam_id INTO v_exam_id
    FROM exam_attempts
    WHERE id = p_attempt_id
      AND is_submitted = false
      AND student_id = auth.uid();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Attempt not found, already submitted, or not owned by caller'
          USING ERRCODE = '42501';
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

        SELECT marks INTO v_question_marks
        FROM exam_questions
        WHERE id = v_question_id AND exam_id = v_exam_id;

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

REVOKE ALL ON FUNCTION public.submit_complete_exam(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_complete_exam(uuid, jsonb) TO authenticated;

-- ============================================================================
-- FIX 2: validate_grading_scheme — لا تتجاوز التحقق عند grading_scheme NULL
-- ============================================================================
-- قبل: IF NEW.grading_scheme IS NULL THEN RETURN NEW; END IF;
--      → إرسال total_grade=70 مع grading_scheme=NULL يمر بلا تحقق.
-- بعد: NULL يُعامَل كالتوزيع الافتراضي (مجموعه 100) ويُقارَن بـ total_grade.

CREATE OR REPLACE FUNCTION validate_grading_scheme()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    -- التوزيع الافتراضي: attendance 20 + participation 5 + assignments 25 + final 50 = 100
    scheme_total := 100;
  ELSE
    scheme_total :=
      COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
      COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);
  END IF;

  IF scheme_total != NEW.total_grade THEN
    RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%). Current scheme: %',
      scheme_total, NEW.total_grade, NEW.grading_scheme;
  END IF;
  RETURN NEW;
END;
$$;

-- التريغر نفسه معرّف في aou2_07؛ CREATE OR REPLACE للدالة كافٍ.

-- ============================================================================
-- FIX 3: فصل صلاحية حذف الأدمن — deleteAdmin بدل manageAdmins
-- ============================================================================
-- يطابق فصل الصلاحيات في الواجهة وEdge Functions:
--   createAdmin → إنشاء أدمن، deleteAdmin → حذف أدمن (مفصولتان).
-- manageAdmins يُقبل كـ legacy fallback لحسابات قديمة لم تُعَد منحها.

DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;

CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (
        p.full_access = true
        OR (p.admin_permissions ->> 'deleteAdmin')::boolean = true
        OR (p.admin_permissions ->> 'manageAdmins')::boolean = true  -- legacy
      )
  )
  AND role = 'admin'
  AND university_id != 'aouadmin'
  AND id != auth.uid()
);

-- ============================================================================
-- FIX 4: admin_upsert_profile — منع تصعيد الصلاحيات على الخادم
-- ============================================================================
-- قبل: تأخذ admin_permissions و full_access من البودي كما هي.
--      → sub-admin بـ createAdmin يعدّل الطلب بـ DevTools ويمنح نفسه/غيره full_access
--        وصلاحيات حساسة. الـ safePermissions في الواجهة كان يحمي UI فقط.
-- بعد: غير aouadmin → تُحيَّد المفاتيح الحساسة و full_access إلى false على الخادم.
--      كما تُوسَّع صلاحية تعديل admin لتقبل createAdmin (مطابق للواجهة).

CREATE OR REPLACE FUNCTION admin_upsert_profile(
  p_caller_id uuid,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid_text text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_role text;
  target_id uuid;
  can_manage boolean;
  v_admin_perms jsonb;
  v_full_access boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  IF p_caller_id != auth.uid() THEN
    RAISE EXCEPTION 'caller_id mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid_text, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = p_caller_id;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  target_role := COALESCE(p_payload ->> 'role', 'student');
  target_id := (p_payload ->> 'id')::uuid;

  can_manage := false;
  IF caller_uid_text = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND target_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for role %', target_role USING ERRCODE = '42501';
  END IF;

  IF target_id IS NOT NULL THEN
    DECLARE existing_uid text;
    BEGIN
      SELECT university_id INTO existing_uid FROM profiles WHERE id = target_id;
      IF existing_uid = 'aouadmin' AND caller_uid_text != 'aouadmin' THEN
        RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
      END IF;
    END;
  END IF;

  -- ✅ منع التصعيد: غير aouadmin لا يمنح صلاحيات حساسة ولا full_access
  v_admin_perms := p_payload -> 'admin_permissions';
  v_full_access := COALESCE((p_payload ->> 'full_access')::boolean, true);
  IF caller_uid_text != 'aouadmin' THEN
    v_full_access := false;
    IF v_admin_perms IS NOT NULL THEN
      v_admin_perms := v_admin_perms - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins';
    END IF;
  END IF;

  INSERT INTO profiles (
    id, email, full_name, role, university_id, phone, major,
    nationality, date_of_birth, passport_number, gender,
    assigned_courses, supervisor_permissions, admin_permissions,
    full_access, can_access_registry, is_disabled, avatar_url, created_at
  )
  VALUES (
    COALESCE((p_payload ->> 'id')::uuid, gen_random_uuid()),
    p_payload ->> 'email',
    p_payload ->> 'full_name',
    p_payload ->> 'role',
    p_payload ->> 'university_id',
    p_payload ->> 'phone',
    p_payload ->> 'major',
    p_payload ->> 'nationality',
    p_payload ->> 'date_of_birth',
    p_payload ->> 'passport_number',
    p_payload ->> 'gender',
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_payload -> 'assigned_courses')),
      '{}'::text[]
    ),
    p_payload -> 'supervisor_permissions',
    v_admin_perms,
    v_full_access,
    COALESCE((p_payload ->> 'can_access_registry')::boolean, false),
    COALESCE((p_payload ->> 'is_disabled')::boolean, false),
    p_payload ->> 'avatar_url',
    COALESCE((p_payload ->> 'created_at')::timestamptz, now())
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    university_id = EXCLUDED.university_id,
    phone = EXCLUDED.phone,
    major = EXCLUDED.major,
    nationality = EXCLUDED.nationality,
    date_of_birth = EXCLUDED.date_of_birth,
    passport_number = EXCLUDED.passport_number,
    gender = EXCLUDED.gender,
    assigned_courses = EXCLUDED.assigned_courses,
    supervisor_permissions = EXCLUDED.supervisor_permissions,
    admin_permissions = EXCLUDED.admin_permissions,
    full_access = EXCLUDED.full_access,
    can_access_registry = EXCLUDED.can_access_registry,
    is_disabled = EXCLUDED.is_disabled,
    avatar_url = EXCLUDED.avatar_url;
END;
$$;

REVOKE ALL ON FUNCTION admin_upsert_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_upsert_profile(uuid, jsonb) TO authenticated;

-- ============================================================================
-- FIX 5: admin_update_user — نفس الحماية على مسار التحديث
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_update_user(
  p_target_id uuid,
  p_changes jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uid text;
  caller_role text;
  caller_full_access boolean;
  caller_perms jsonb;
  target_existing_role text;
  target_existing_uid text;
  changing_role text;
  can_manage boolean := false;
  v_changes jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = auth.uid();

  SELECT role, university_id INTO target_existing_role, target_existing_uid
  FROM profiles WHERE id = p_target_id;

  IF target_existing_uid = 'aouadmin' AND caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
  END IF;

  changing_role := COALESCE(p_changes ->> 'role', target_existing_role);

  IF caller_uid = 'aouadmin' THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND caller_full_access = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'student' AND
        COALESCE((caller_perms ->> 'students')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'supervisor' AND
        COALESCE((caller_perms ->> 'supervisors')::boolean, false) = true THEN
    can_manage := true;
  ELSIF caller_role = 'admin' AND changing_role = 'admin' AND
        (COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true
         OR COALESCE((caller_perms ->> 'createAdmin')::boolean, false) = true) THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- ✅ منع التصعيد: غير aouadmin لا يعدّل full_access ولا الصلاحيات الحساسة
  v_changes := p_changes;
  IF caller_uid != 'aouadmin' THEN
    v_changes := v_changes - 'full_access';
    IF (v_changes ? 'admin_permissions') AND (v_changes -> 'admin_permissions') IS NOT NULL THEN
      v_changes := jsonb_set(
        v_changes, '{admin_permissions}',
        (v_changes -> 'admin_permissions') - 'createAdmin' - 'deleteAdmin' - 'passwords' - 'manageAdmins'
      );
    END IF;
  END IF;

  UPDATE profiles SET
    role                    = COALESCE(v_changes ->> 'role', role),
    full_access             = COALESCE((v_changes ->> 'full_access')::boolean, full_access),
    admin_permissions       = COALESCE(v_changes -> 'admin_permissions', admin_permissions),
    supervisor_permissions  = COALESCE(v_changes -> 'supervisor_permissions', supervisor_permissions),
    is_disabled             = COALESCE((v_changes ->> 'is_disabled')::boolean, is_disabled),
    can_access_registry     = COALESCE((v_changes ->> 'can_access_registry')::boolean, can_access_registry),
    assigned_courses        = COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(v_changes -> 'assigned_courses')),
      assigned_courses
    ),
    university_id           = COALESCE(v_changes ->> 'university_id', university_id)
  WHERE id = p_target_id;
END;
$$;

REVOKE ALL ON FUNCTION admin_update_user(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_update_user(uuid, jsonb) TO authenticated;

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب A: rpc('submit_complete_exam', { attempt_id لطالب B }) → 42501
-- 2. UPDATE semesters SET total_grade=70, grading_scheme=NULL → EXCEPTION
-- 3. admin بـ deleteAdmin فقط: DELETE admin آخر → ينجح
--    admin بـ createAdmin فقط: DELETE admin آخر → ممنوع
-- 4. sub-admin بـ createAdmin يرسل admin_create-user/admin_upsert_profile مع
--    admin_permissions:{createAdmin:true} و full_access:true → تُحيَّد إلى false على الخادم.
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script (جاهز — انسخ كاملاً):
-- ============================================================================
-- BEGIN;
--
-- -- (FIX1) submit_complete_exam: استعادة نسخة aou2_12 بدون فحص الملكية
-- CREATE OR REPLACE FUNCTION public.submit_complete_exam(p_attempt_id uuid, p_answers jsonb)
-- RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $r$
-- DECLARE v_exam_id uuid; v_total_score numeric := 0; v_answer jsonb; v_question_id uuid;
--   v_selected_option_id uuid; v_essay_answer text; v_matrix_selections jsonb;
--   v_correct_option_id uuid; v_question_marks numeric; v_is_correct boolean; v_awarded numeric;
-- BEGIN
--   SELECT exam_id INTO v_exam_id FROM exam_attempts WHERE id = p_attempt_id AND is_submitted = false;
--   IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found or already submitted'; END IF;
--   DELETE FROM exam_answers WHERE attempt_id = p_attempt_id;
--   FOR v_answer IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
--     v_question_id := (v_answer->>'questionId')::uuid;
--     v_selected_option_id := NULLIF(v_answer->>'selectedOptionId','')::uuid;
--     v_essay_answer := v_answer->>'essayAnswer'; v_matrix_selections := v_answer->'matrixSelections';
--     SELECT marks INTO v_question_marks FROM exam_questions WHERE id = v_question_id AND exam_id = v_exam_id;
--     v_is_correct := false; v_awarded := 0;
--     IF v_selected_option_id IS NOT NULL THEN
--       SELECT id INTO v_correct_option_id FROM exam_options WHERE question_id = v_question_id AND is_correct = true LIMIT 1;
--       IF v_correct_option_id = v_selected_option_id THEN v_is_correct := true; v_awarded := COALESCE(v_question_marks,1); END IF;
--     END IF;
--     INSERT INTO exam_answers (attempt_id, question_id, selected_option_id, essay_answer, matrix_selections, is_correct, awarded_marks)
--     VALUES (p_attempt_id, v_question_id, v_selected_option_id, v_essay_answer, v_matrix_selections, v_is_correct, v_awarded);
--     v_total_score := v_total_score + v_awarded;
--   END LOOP;
--   UPDATE exam_attempts SET is_submitted = true, submitted_at = NOW(), total_score = v_total_score WHERE id = p_attempt_id;
-- END; $r$;
--
-- -- (FIX2) validate_grading_scheme: استعادة RETURN NEW عند NULL (من aou2_07)
-- CREATE OR REPLACE FUNCTION validate_grading_scheme() RETURNS TRIGGER LANGUAGE plpgsql AS $r$
-- DECLARE scheme_total numeric;
-- BEGIN
--   IF NEW.grading_scheme IS NULL THEN RETURN NEW; END IF;
--   scheme_total := COALESCE((NEW.grading_scheme->>'attendance')::numeric,0)+COALESCE((NEW.grading_scheme->>'participation')::numeric,0)
--     +COALESCE((NEW.grading_scheme->>'assignments')::numeric,0)+COALESCE((NEW.grading_scheme->>'final')::numeric,0);
--   IF scheme_total != NEW.total_grade THEN RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%)', scheme_total, NEW.total_grade; END IF;
--   RETURN NEW;
-- END; $r$;
--
-- -- (FIX3) سياسة الحذف: استعادة manageAdmins
-- DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;
-- CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role='admin'
--     AND p.university_id != 'aouadmin'
--     AND (p.full_access = true OR (p.admin_permissions ->> 'manageAdmins')::boolean = true))
--   AND role='admin' AND university_id != 'aouadmin' AND id != auth.uid()
-- );
--
-- -- (FIX4/FIX5) admin_upsert_profile و admin_update_user:
-- --   أعد تطبيق التعريفات الأصلية من aou2_08 (الأسطر 54-172 و 341-411).
-- COMMIT;
-- ============================================================================
