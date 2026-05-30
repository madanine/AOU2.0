-- ============================================================================
-- AOU 2.0+ Migration 25: أرشفة الفصل (قراءة فقط) + فحص قبل نشر النتائج
-- ============================================================================
-- يضيف:
--   1. semesters.is_archived           → الفصل المؤرشف للقراءة فقط
--   2. trigger يمنع الكتابة على بيانات فصل مؤرشف (فرض في DB لا الواجهة)
--   3. RPC set_semester_archived        → للحسابات المخوّلة فقط (aouadmin/full_access)
--   4. RPC prepublish_check             → تقرير المشاكل قبل نشر النتائج
--
-- المتطلبات: aou2_03 (helpers) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE semesters ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;

-- ============================================================================
-- Trigger: منع الكتابة على بيانات فصل مؤرشف
-- ============================================================================
CREATE OR REPLACE FUNCTION block_archived_semester() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sem uuid;
BEGIN
  sem := COALESCE(NEW.semester_id, OLD.semester_id);
  IF sem IS NOT NULL AND EXISTS (SELECT 1 FROM semesters WHERE id = sem AND is_archived = true) THEN
    RAISE EXCEPTION 'الفصل مؤرشف — التعديل غير مسموح' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- نُطبّقه على الجداول التي تحمل semester_id مباشرة
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['courses', 'enrollments', 'exams', 'assignments', 'course_final_grades']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_block_archived ON %I', tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_block_archived BEFORE INSERT OR UPDATE OR DELETE ON %I
         FOR EACH ROW EXECUTE FUNCTION block_archived_semester()', tbl);
  END LOOP;
END $$;

-- ============================================================================
-- RPC: أرشفة/إلغاء أرشفة فصل — للحسابات المخوّلة فقط
-- ============================================================================
CREATE OR REPLACE FUNCTION set_semester_archived(p_semester_id uuid, p_archived boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid()
      AND (university_id = 'aouadmin' OR (role = 'admin' AND full_access = true))
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE semesters SET is_archived = p_archived WHERE id = p_semester_id;
END;
$$;

REVOKE ALL ON FUNCTION set_semester_archived(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_semester_archived(uuid, boolean) TO authenticated;

-- ============================================================================
-- RPC: فحص قبل نشر النتائج — تقرير المشاكل
-- ============================================================================
CREATE OR REPLACE FUNCTION prepublish_check(p_semester_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_enrolled int;
  v_ungraded int;
  v_exams_unreleased int;
  v_missing_final int;
BEGIN
  IF NOT (is_aouadmin() OR is_admin()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- عدد الطلاب المسجّلين (متمايزين)
  SELECT COUNT(DISTINCT student_id) INTO v_enrolled
  FROM enrollments WHERE semester_id = p_semester_id;

  -- تسليمات غير مرصودة (لواجبات هذا الفصل)
  SELECT COUNT(*) INTO v_ungraded
  FROM submissions s
  JOIN assignments a ON a.id = s.assignment_id
  WHERE a.semester_id = p_semester_id
    AND (s.grade IS NULL OR btrim(s.grade) = '');

  -- اختبارات منشورة لم تُعلَن نتائجها
  SELECT COUNT(*) INTO v_exams_unreleased
  FROM exams
  WHERE semester_id = p_semester_id
    AND is_published = true
    AND COALESCE(is_results_released, false) = false;

  -- أزواج (طالب،مادة) مسجّلة بلا درجة نهائية
  SELECT COUNT(*) INTO v_missing_final
  FROM enrollments e
  WHERE e.semester_id = p_semester_id
    AND NOT EXISTS (
      SELECT 1 FROM course_final_grades g
      WHERE g.course_id = e.course_id AND g.student_id = e.student_id
    );

  RETURN jsonb_build_object(
    'enrolled', v_enrolled,
    'ungraded_submissions', v_ungraded,
    'exams_unreleased', v_exams_unreleased,
    'missing_final_grades', v_missing_final,
    'ready', (v_ungraded = 0 AND v_exams_unreleased = 0 AND v_missing_final = 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION prepublish_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prepublish_check(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DO $$ DECLARE tbl text; BEGIN
--   FOREACH tbl IN ARRAY ARRAY['courses','enrollments','exams','assignments','course_final_grades']
--   LOOP EXECUTE format('DROP TRIGGER IF EXISTS trg_block_archived ON %I', tbl); END LOOP;
-- END $$;
-- DROP FUNCTION IF EXISTS block_archived_semester();
-- DROP FUNCTION IF EXISTS set_semester_archived(uuid, boolean);
-- DROP FUNCTION IF EXISTS prepublish_check(uuid);
-- ALTER TABLE semesters DROP COLUMN IF EXISTS is_archived;
-- COMMIT;
