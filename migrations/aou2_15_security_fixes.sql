-- ============================================================================
-- AOU 2.0+ Migration 15: إصلاحات أمنية شاملة
-- ============================================================================
-- يصلح:
--   1. تسرّب is_correct/matrix_answers لاختبارات الطلاب عبر Network
--   2. DELETE policy على profiles لا يفحص الـ target row
--   3. ChangePassword يحتاج verify بدون إعادة signInWithPassword
--
-- المتطلبات: aou2_01..aou2_14 مطبقة بنجاح
-- ============================================================================

BEGIN;

-- ============================================================================
-- FIX 1: RPC آمن لجلب أسئلة الامتحان للطلاب (يحجب is_correct على السيرفر)
-- ============================================================================
-- بدون هذا الإصلاح: الطالب يفتح DevTools→Network ويرى is_correct في الاستجابة
-- بعد الإصلاح: السيرفر يُرجع البيانات بدون الإجابات الصحيحة أصلاً

CREATE OR REPLACE FUNCTION get_exam_questions_for_student(p_exam_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_role text;
  exam_record exams%ROWTYPE;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  -- تأكد أن الامتحان منشور (الطلاب يقرؤون المنشور فقط)
  SELECT * INTO exam_record FROM exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exam not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.role INTO caller_role FROM profiles p WHERE p.id = caller_uuid;

  -- أدمن/مشرف: كل البيانات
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

  -- طالب: نحجب is_correct و matrix_answers
  IF NOT exam_record.is_published THEN
    RAISE EXCEPTION 'exam not published' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'exam_id', q.exam_id,
      'type', q.type,
      'question_text', q.question_text,
      'marks', q.marks,
      'order_index', q.order_index,
      'matrix_rows', q.matrix_rows,
      'matrix_answers', NULL,  -- محجوب
      'created_at', q.created_at,
      'exam_options', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', o.id,
          'question_id', o.question_id,
          'option_text', o.option_text,
          'is_correct', NULL,  -- محجوب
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
-- FIX 1.5: قَوِّ RLS على exam_questions و exam_options — يمنع SELECT المباشر
-- ============================================================================
-- بعد هذا، الطلاب لا يقدرون يقرؤون exam_questions/exam_options عبر REST API
-- يستخدمون RPC get_exam_questions_for_student فقط (الذي يحجب الإجابات)

ALTER TABLE exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_options ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_questions'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_questions', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.exam_options'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.exam_options', pol.polname);
  END LOOP;
END $$;

-- أدمن/مشرف فقط يقرؤون مباشرة
CREATE POLICY "admins/supervisors read exam_questions" ON exam_questions FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

CREATE POLICY "admins/supervisors read exam_options" ON exam_options FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin() OR is_supervisor());

-- أدمن/مشرف يكتبون
CREATE POLICY "admins write exam_questions" ON exam_questions FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));

CREATE POLICY "admins write exam_options" ON exam_options FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('exams'))
WITH CHECK (is_aouadmin() OR is_admin_with('exams'));

-- الطلاب: لا policy → لا SELECT مباشر. يستخدمون RPC.

-- ============================================================================
-- FIX 2: DELETE policies على profiles — تحقق من الـ target row
-- ============================================================================
-- بدون هذا الإصلاح: admin مع صلاحية students يقدر يحذف أي admin/aouadmin عبر API
-- بعد الإصلاح: قواعد صارمة حسب دور المستهدف

DROP POLICY IF EXISTS "aouadmin deletes profiles" ON profiles;
DROP POLICY IF EXISTS "admins delete profiles" ON profiles;

-- aouadmin يقدر يحذف أي شخص ما عدا نفسه
CREATE POLICY "aouadmin deletes profiles" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.university_id = 'aouadmin'
  )
  AND id != auth.uid()  -- منع حذف الذات
  AND university_id != 'aouadmin'  -- منع حذف aouadmin
);

-- admin بـ full_access أو students permission → يقدر يحذف الطلاب فقط
CREATE POLICY "admins delete students" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'  -- aouadmin يدخل من الـ policy السابق
      AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
  )
  AND role = 'student'  -- يحذف طلاب فقط
  AND id != auth.uid()  -- منع حذف الذات
);

-- admin بصلاحية supervisors → يقدر يحذف المشرفين فقط
CREATE POLICY "admins delete supervisors" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'supervisors')::boolean = true)
  )
  AND role = 'supervisor'
  AND id != auth.uid()
);

-- admin بصلاحية manageAdmins → يقدر يحذف admins آخرين (ليس aouadmin ولا الذات)
CREATE POLICY "admins delete sub_admins" ON profiles FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.university_id != 'aouadmin'
      AND (p.full_access = true OR (p.admin_permissions ->> 'manageAdmins')::boolean = true)
  )
  AND role = 'admin'
  AND university_id != 'aouadmin'
  AND id != auth.uid()
);

-- ============================================================================
-- FIX 3: RPC verify_my_password — تحقق من الباسوورد الحالي بدون إعادة signIn
-- ============================================================================
-- بدون هذا الإصلاح: ChangePassword يستدعي signInWithPassword للتحقق →
--   يُطلق SIGNED_IN event ثاني → race condition محتمل
-- بعد الإصلاح: RPC يقرأ profile_passwords للمستخدم نفسه ويُقارن

CREATE OR REPLACE FUNCTION verify_my_password(p_password text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  stored_password text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT password INTO stored_password
  FROM profile_passwords
  WHERE user_id = auth.uid();

  IF stored_password IS NULL THEN
    RETURN false;
  END IF;

  RETURN stored_password = p_password;
END;
$$;

REVOKE ALL ON FUNCTION verify_my_password(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify_my_password(text) TO authenticated;

-- ============================================================================
-- FIX 4: RPC admin_delete_user — حذف auth.users + profile معاً (Edge Function alt)
-- ============================================================================
-- ملاحظة: الحذف من auth.users يتطلب service_role.
-- هذا الـ RPC يحذف profile فقط ويُرجع البيانات اللازمة للـ Edge Function لحذف auth.
-- الـ Edge Function admin-delete-user يستخدمه أو ينفذ الحذف مباشرة.
-- (نعتمد على Edge Function لتنفيذ الحذف الكامل)

COMMIT;

-- ============================================================================
-- التحقق بعد التطبيق:
-- ============================================================================
-- 1. كطالب: SELECT is_correct من exam_options → ممنوع
--    SELECT supabase.rpc('get_exam_questions_for_student', { exam_id }) → بدون is_correct
-- 2. كـ admin بصلاحية students: DELETE من profiles WHERE role='admin' → ممنوع
-- 3. تحقق من الباسوورد: SELECT verify_my_password('xxx') → true/false
-- ============================================================================

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_exam_questions_for_student(uuid);
-- DROP FUNCTION IF EXISTS verify_my_password(text);
--
-- ALTER TABLE exam_questions DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE exam_options DISABLE ROW LEVEL SECURITY;
--
-- DROP POLICY IF EXISTS "aouadmin deletes profiles" ON profiles;
-- DROP POLICY IF EXISTS "admins delete students" ON profiles;
-- DROP POLICY IF EXISTS "admins delete supervisors" ON profiles;
-- DROP POLICY IF EXISTS "admins delete sub_admins" ON profiles;
--
-- CREATE POLICY "aouadmin deletes profiles" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.university_id = 'aouadmin')
-- );
-- CREATE POLICY "admins delete profiles" ON profiles FOR DELETE TO authenticated
-- USING (
--   EXISTS (
--     SELECT 1 FROM profiles p
--     WHERE p.id = auth.uid()
--       AND p.role = 'admin'
--       AND (p.full_access = true OR (p.admin_permissions ->> 'students')::boolean = true)
--   )
-- );
-- COMMIT;
-- ============================================================================
