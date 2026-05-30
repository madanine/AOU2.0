-- ============================================================================
-- AOU 2.0+ Migration 21: سعة المقاعد + قائمة الانتظار
-- ============================================================================
-- يضيف:
--   1. courses.capacity            → عدد المقاعد (NULL = بلا حد)
--   2. جدول waitlist_entries        → قائمة انتظار المواد الممتلئة
--   3. RPC get_course_seat_info     → أعداد المسجلين/المنتظرين لكل مادة (الطلاب
--      لا يقرؤون تسجيلات غيرهم، فنحسبها على الخادم)
--   4. RPC get_my_waitlist_position → ترتيب الطالب في قائمة الانتظار
--
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE courses ADD COLUMN IF NOT EXISTS capacity int;

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  semester_id uuid,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_waitlist_course ON waitlist_entries (course_id, created_at);
CREATE INDEX IF NOT EXISTS idx_waitlist_student ON waitlist_entries (student_id);

-- طلب انتظار واحد فعّال لكل (طالب، مادة)
CREATE UNIQUE INDEX IF NOT EXISTS uq_waiting_per_course
  ON waitlist_entries (student_id, course_id)
  WHERE status = 'waiting';

-- ============================================================================
-- RLS
-- ============================================================================
ALTER TABLE waitlist_entries ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.waitlist_entries'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.waitlist_entries', pol.polname);
  END LOOP;
END $$;

CREATE POLICY "students read own waitlist" ON waitlist_entries FOR SELECT TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "students join waitlist" ON waitlist_entries FOR INSERT TO authenticated
WITH CHECK (student_id = auth.uid() AND status = 'waiting');

CREATE POLICY "students leave waitlist" ON waitlist_entries FOR DELETE TO authenticated
USING (student_id = auth.uid());

CREATE POLICY "admins read waitlist" ON waitlist_entries FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin_with('enrollments'));

CREATE POLICY "admins manage waitlist" ON waitlist_entries FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('enrollments'))
WITH CHECK (is_aouadmin() OR is_admin_with('enrollments'));

-- ============================================================================
-- RPC: أعداد المقاعد لكل مادة في فصل (متاح لكل المصادقين)
-- ============================================================================
CREATE OR REPLACE FUNCTION get_course_seat_info(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'course_id', c.id,
    'capacity', c.capacity,
    'enrolled', COALESCE(e.cnt, 0),
    'waiting', COALESCE(w.cnt, 0)
  )), '[]'::jsonb) INTO result
  FROM courses c
  LEFT JOIN (
    SELECT course_id, COUNT(*)::int AS cnt FROM enrollments
    WHERE semester_id = p_semester_id GROUP BY course_id
  ) e ON e.course_id = c.id
  LEFT JOIN (
    SELECT course_id, COUNT(*)::int AS cnt FROM waitlist_entries
    WHERE status = 'waiting' GROUP BY course_id
  ) w ON w.course_id = c.id
  WHERE c.semester_id = p_semester_id;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION get_course_seat_info(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_course_seat_info(uuid) TO authenticated;

-- ============================================================================
-- RPC: ترتيب الطالب في قائمة انتظار مادة
-- ============================================================================
CREATE OR REPLACE FUNCTION get_my_waitlist_position(p_course_id uuid)
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  my_created timestamptz;
  pos int;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;

  SELECT created_at INTO my_created FROM waitlist_entries
  WHERE student_id = auth.uid() AND course_id = p_course_id AND status = 'waiting';
  IF my_created IS NULL THEN RETURN 0; END IF;

  SELECT COUNT(*)::int + 1 INTO pos FROM waitlist_entries
  WHERE course_id = p_course_id AND status = 'waiting' AND created_at < my_created;

  RETURN pos;
END;
$$;

REVOKE ALL ON FUNCTION get_my_waitlist_position(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_my_waitlist_position(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS get_course_seat_info(uuid);
-- DROP FUNCTION IF EXISTS get_my_waitlist_position(uuid);
-- DROP TABLE IF EXISTS waitlist_entries;
-- ALTER TABLE courses DROP COLUMN IF EXISTS capacity;
-- COMMIT;
