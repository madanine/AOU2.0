-- ============================================================================
-- AOU 2.0 — Migration 08: إصلاحات أمنية + Legacy RPCs المفقودة
-- ============================================================================
-- الهدف:
--   • إضافة admin_upsert_profile (مستخدم في الكود، مفقود في migrations 01-07)
--   • إضافة login_by_credentials (مستخدم في Login.tsx fallback path القديم)
--   • REVOKE SELECT (password) على profile_passwords (تشديد أمني)
--   • تحديث submit_assignment_with_autograde — التحقق من enrollment
--   • تحديث admin_update_user — دعم admin مع permissions تحديدية
--
-- المتطلبات: aou2_01 → aou2_07 مطبّقة.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. REVOKE SELECT (password) على profile_passwords — تشديد أمني
-- ============================================================================
-- RLS تحمي على مستوى الصف، لكن column-level REVOKE يضمن أن SELECT password
-- مباشرة يفشل حتى لو فيه RLS bypass عن غير قصد.
REVOKE SELECT (password) ON profile_passwords FROM authenticated, anon;

-- aouadmin يقرأ عبر RPC get_passwords_map (SECURITY DEFINER يتجاوز REVOKE)
-- المستخدم يقرأ password نفسه عبر RPC get_my_password (نُنشئها أدناه)

-- ============================================================================
-- 2. RPC: get_my_password — المستخدم يقرأ password نفسه (للـ ChangePassword)
-- ============================================================================
-- بدل قراءة profile_passwords مباشرة (الذي صار محظور بـ REVOKE).
CREATE OR REPLACE FUNCTION get_my_password()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  result text;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT password INTO result FROM profile_passwords WHERE user_id = caller_uuid;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_my_password() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_password() TO authenticated;

-- ============================================================================
-- 3. RPC: admin_upsert_profile — مفقود! الكود يستدعيه
-- ============================================================================
-- التوقيع المتوقع من الكود: (p_caller_id uuid, p_payload jsonb)
-- يعمل لـ aouadmin، admin مع full_access، أو admin مع permissions حسب الدور المُعدّل.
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
BEGIN
  -- 1. تحقق من caller (لازم يكون مصادق و p_caller_id يطابق auth.uid())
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

  -- 2. حدد الدور المستهدف من الـ payload
  target_role := COALESCE(p_payload ->> 'role', 'student');
  target_id := (p_payload ->> 'id')::uuid;

  -- 3. تحقق من صلاحية caller حسب الدور المستهدف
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
        COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden: insufficient permissions for role %', target_role USING ERRCODE = '42501';
  END IF;

  -- 4. منع أي شخص (حتى admin) من تعديل aouadmin إلا aouadmin نفسه
  IF target_id IS NOT NULL THEN
    DECLARE existing_uid text;
    BEGIN
      SELECT university_id INTO existing_uid FROM profiles WHERE id = target_id;
      IF existing_uid = 'aouadmin' AND caller_uid_text != 'aouadmin' THEN
        RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
      END IF;
    END;
  END IF;

  -- 5. upsert (بدون عمود password — له مسار منفصل عبر update_user_password)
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
    p_payload -> 'admin_permissions',
    COALESCE((p_payload ->> 'full_access')::boolean, true),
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
-- 4. RPC: login_by_credentials — legacy fallback (للنسخ القديمة)
-- ============================================================================
-- بعد aou2_01_create_auth_accounts.sql، كل المستخدمين عندهم Auth account،
-- لكن هذا الـ RPC مفيد لـ migration الفترة الانتقالية (1-7 أيام) و لـ rollback.
CREATE OR REPLACE FUNCTION login_by_credentials(
  p_identifier text,
  p_password text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  matched_profile profiles%ROWTYPE;
  matched_password text;
  result jsonb;
BEGIN
  -- ابحث في profile_passwords للـ password match + profile للـ identifier
  SELECT p.*, pp.password
    INTO matched_profile, matched_password
  FROM profiles p
  INNER JOIN profile_passwords pp ON pp.user_id = p.id
  WHERE (
    p.university_id = p_identifier
    OR p.email = p_identifier
    OR p.email = p_identifier || '@aou.edu'
  ) AND pp.password = p_password
  LIMIT 1;

  IF matched_profile.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- إرجاع profile (بدون password)
  result := to_jsonb(matched_profile) - 'password';
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION login_by_credentials(text, text) FROM PUBLIC;
-- ⚠️ هذا الـ RPC يجب أن يكون available لـ anon (للـ login)
GRANT EXECUTE ON FUNCTION login_by_credentials(text, text) TO anon, authenticated;

-- ============================================================================
-- 5. تحديث submit_assignment_with_autograde — التحقق من enrollment
-- ============================================================================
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

  -- ✅ تحقق: الـ assignment موجود
  SELECT * INTO a_record FROM assignments WHERE id = p_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment not found' USING ERRCODE = 'P0002';
  END IF;

  -- ✅ AOU 2.0 fix: تحقق أن assignment ينتمي للـ course المرسل
  IF a_record.course_id != p_course_id THEN
    RAISE EXCEPTION 'assignment does not belong to specified course' USING ERRCODE = '23514';
  END IF;

  -- ✅ AOU 2.0 fix: تحقق أن الطالب مسجل في المادة
  IF NOT EXISTS (
    SELECT 1 FROM enrollments
    WHERE student_id = caller_uuid AND course_id = p_course_id
  ) THEN
    RAISE EXCEPTION 'not enrolled in this course' USING ERRCODE = '42501';
  END IF;

  -- منع التسليم بعد deadline
  IF a_record.deadline IS NOT NULL AND now() > a_record.deadline THEN
    RAISE EXCEPTION 'deadline passed' USING ERRCODE = '23514';
  END IF;

  -- منع التسليم قبل start_time
  IF a_record.start_time IS NOT NULL AND now() < a_record.start_time THEN
    RAISE EXCEPTION 'assignment not yet started' USING ERRCODE = '23514';
  END IF;

  total_marks := COALESCE((a_record.total_marks)::numeric, 20);

  -- حساب الدرجة على السيرفر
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

  IF has_manual THEN
    final_grade := NULL;
  ELSIF auto_count > 0 THEN
    final_grade := regexp_replace(
      round((score::numeric / auto_count) * total_marks, 1)::text,
      '\.0$', ''
    ) || '/' || regexp_replace(total_marks::text, '\.0$', '');
  ELSE
    final_grade := NULL;
  END IF;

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

-- ============================================================================
-- 6. تحديث admin_update_user — دعم admin مع permissions تحديدية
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
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  SELECT p.university_id, p.role, p.full_access, p.admin_permissions
    INTO caller_uid, caller_role, caller_full_access, caller_perms
  FROM profiles p WHERE p.id = auth.uid();

  -- جلب الدور الحالي للـ target
  SELECT role, university_id INTO target_existing_role, target_existing_uid
  FROM profiles WHERE id = p_target_id;

  -- منع تعديل aouadmin إلا من aouadmin
  IF target_existing_uid = 'aouadmin' AND caller_uid != 'aouadmin' THEN
    RAISE EXCEPTION 'forbidden: cannot modify aouadmin' USING ERRCODE = '42501';
  END IF;

  -- الدور الذي سيُغيَّر إليه (إذا p_changes تحتوي role)
  changing_role := COALESCE(p_changes ->> 'role', target_existing_role);

  -- ✅ AOU 2.0 fix: دعم admin مع permissions تحديدية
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
        COALESCE((caller_perms ->> 'manageAdmins')::boolean, false) = true THEN
    can_manage := true;
  END IF;

  IF NOT can_manage THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE profiles SET
    role                    = COALESCE(p_changes ->> 'role', role),
    full_access             = COALESCE((p_changes ->> 'full_access')::boolean, full_access),
    admin_permissions       = COALESCE(p_changes -> 'admin_permissions', admin_permissions),
    supervisor_permissions  = COALESCE(p_changes -> 'supervisor_permissions', supervisor_permissions),
    is_disabled             = COALESCE((p_changes ->> 'is_disabled')::boolean, is_disabled),
    can_access_registry     = COALESCE((p_changes ->> 'can_access_registry')::boolean, can_access_registry),
    assigned_courses        = COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_changes -> 'assigned_courses')),
      assigned_courses
    ),
    university_id           = COALESCE(p_changes ->> 'university_id', university_id)
  WHERE id = p_target_id;
END;
$$;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_my_password();
-- DROP FUNCTION IF EXISTS admin_upsert_profile(uuid, jsonb);
-- DROP FUNCTION IF EXISTS login_by_credentials(text, text);
-- GRANT SELECT (password) ON profile_passwords TO authenticated;
-- -- submit_assignment_with_autograde و admin_update_user يبقون لكن مع التوقيع القديم
-- -- (اعرض migration 04 و 02 للتفاصيل)
-- COMMIT;
