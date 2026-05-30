BEGIN;

-- Bulk grade updates in one RPC call instead of one REST update per submission.
CREATE OR REPLACE FUNCTION public.bulk_update_submission_grades(p_updates jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  expected_count integer;
  updated_count integer;
  invalid_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  IF p_updates IS NULL OR jsonb_typeof(p_updates) != 'array' THEN
    RAISE EXCEPTION 'p_updates must be a JSON array' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*) INTO invalid_count
  FROM jsonb_array_elements(p_updates) AS item
  WHERE NOT (
    item ? 'id'
    AND item ? 'grade'
    AND item ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

  IF invalid_count > 0 THEN
    RAISE EXCEPTION 'invalid grade update payload' USING ERRCODE = '22023';
  END IF;

  WITH parsed AS (
    SELECT DISTINCT
      (item ->> 'id')::uuid AS id,
      item ->> 'grade' AS grade
    FROM jsonb_array_elements(p_updates) AS item
  )
  SELECT COUNT(*) INTO expected_count FROM parsed;

  WITH parsed AS (
    SELECT DISTINCT
      (item ->> 'id')::uuid AS id,
      item ->> 'grade' AS grade
    FROM jsonb_array_elements(p_updates) AS item
  ),
  authorized AS (
    SELECT p.id, p.grade
    FROM parsed p
    JOIN submissions s ON s.id = p.id
    WHERE is_aouadmin()
       OR is_admin_with('grading')
       OR is_supervisor_of(s.course_id)
  )
  UPDATE submissions s
  SET grade = authorized.grade
  FROM authorized
  WHERE s.id = authorized.id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;

  IF updated_count != expected_count THEN
    RAISE EXCEPTION 'some submissions were not found or are not authorized' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object('updated', updated_count);
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_update_submission_grades(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bulk_update_submission_grades(jsonb) TO authenticated;

-- Return only profile columns the client actually uses.
CREATE OR REPLACE FUNCTION public.list_users_for_caller()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_uuid uuid := auth.uid();
  caller_uid_text text;
  caller_role text;
  result jsonb;
BEGIN
  IF caller_uuid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.university_id, p.role INTO caller_uid_text, caller_role
  FROM profiles p WHERE p.id = caller_uuid;

  IF caller_uid_text IS NULL THEN
    RAISE EXCEPTION 'caller profile not found' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'email', p.email,
    'full_name', p.full_name,
    'university_id', p.university_id,
    'role', p.role,
    'phone', p.phone,
    'major', p.major,
    'nationality', p.nationality,
    'date_of_birth', p.date_of_birth,
    'passport_number', p.passport_number,
    'gender', p.gender,
    'avatar_url', p.avatar_url,
    'assigned_courses', p.assigned_courses,
    'supervisor_permissions', p.supervisor_permissions,
    'admin_permissions', p.admin_permissions,
    'full_access', p.full_access,
    'is_disabled', p.is_disabled,
    'can_access_registry', p.can_access_registry,
    'created_at', p.created_at
  ) ORDER BY p.created_at DESC), '[]'::jsonb) INTO result
  FROM profiles p
  WHERE caller_uid_text = 'aouadmin'
     OR caller_role IN ('admin', 'supervisor')
     OR p.id = caller_uuid;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.list_users_for_caller() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_users_for_caller() TO authenticated;

-- Re-apply admin profile RPC with can_access_registry neutralized for non-aouadmin callers.
CREATE OR REPLACE FUNCTION public.admin_upsert_profile(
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
  v_can_access_registry boolean;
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

  v_admin_perms := p_payload -> 'admin_permissions';
  v_full_access := COALESCE((p_payload ->> 'full_access')::boolean, true);
  v_can_access_registry := COALESCE((p_payload ->> 'can_access_registry')::boolean, false);

  IF caller_uid_text != 'aouadmin' THEN
    v_full_access := false;
    v_can_access_registry := false;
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
    v_can_access_registry,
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

REVOKE ALL ON FUNCTION public.admin_upsert_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_upsert_profile(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_user(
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

  v_changes := p_changes;
  IF caller_uid != 'aouadmin' THEN
    v_changes := v_changes - 'full_access' - 'can_access_registry';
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

REVOKE ALL ON FUNCTION public.admin_update_user(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_user(uuid, jsonb) TO authenticated;

COMMIT;
