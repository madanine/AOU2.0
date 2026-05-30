-- ============================================================================
-- AOU 2.0 — Migration 07: نظام الدرجات المرن (Flexible Grading System)
-- ============================================================================
-- الهدف:
--   • السماح بفصول مختلفة (صيفي 6 محاضرات، عادي 12 محاضرة)
--   • توزيع درجات قابل للتعديل لكل فصل
--   • override للمواد إذا الدكتور غيّر رأيه
--
-- التركيبة:
--   semester {
--     lecture_count: 12 (default) أو 6 للصيفي
--     total_grade: 100
--     grading_scheme: {
--       attendance: 20,      // خصم 2 لكل غياب
--       participation: 5,    // قابل للتعديل
--       assignments: 25,     // قابل للتعديل
--       final: 50            // قابل للتعديل
--     }
--   }
--
--   course {
--     lecture_count: NULL (= استخدم الفصل) أو رقم محدد
--     grading_scheme: NULL (= استخدم الفصل) أو override
--   }
--
-- ضمانات:
--   ✅ atomic
--   ✅ idempotent
--   ✅ الفصول الموجودة تحصل على default values
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. إضافة الأعمدة الجديدة إلى semesters
-- ----------------------------------------------------------------------------
ALTER TABLE semesters
  ADD COLUMN IF NOT EXISTS lecture_count INTEGER NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS total_grade INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS grading_scheme JSONB NOT NULL DEFAULT '{
    "attendance": 20,
    "participation": 5,
    "assignments": 25,
    "final": 50
  }'::jsonb;

-- ✅ تحقق: مجموع grading_scheme = total_grade
CREATE OR REPLACE FUNCTION validate_grading_scheme()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    RETURN NEW;
  END IF;
  scheme_total :=
    COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);

  IF scheme_total != NEW.total_grade THEN
    RAISE EXCEPTION 'Grading scheme total (%) must equal total_grade (%). Current scheme: %',
      scheme_total, NEW.total_grade, NEW.grading_scheme;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_semester_grading_scheme ON semesters;
CREATE TRIGGER validate_semester_grading_scheme
  BEFORE INSERT OR UPDATE ON semesters
  FOR EACH ROW EXECUTE FUNCTION validate_grading_scheme();

-- ----------------------------------------------------------------------------
-- 2. إضافة الأعمدة الجديدة إلى courses
-- ----------------------------------------------------------------------------
-- NULL = inherit from semester (default behavior)
-- value = override (الدكتور غيّر رأيه أو فصل خاص)
ALTER TABLE courses
  ADD COLUMN IF NOT EXISTS lecture_count INTEGER,
  ADD COLUMN IF NOT EXISTS grading_scheme JSONB;

-- ✅ تحقق: إذا courses.grading_scheme موجود، مجموعه يطابق total_grade من الفصل
CREATE OR REPLACE FUNCTION validate_course_grading_override()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  scheme_total numeric;
  sem_total numeric;
BEGIN
  IF NEW.grading_scheme IS NULL THEN
    RETURN NEW;
  END IF;

  scheme_total :=
    COALESCE((NEW.grading_scheme ->> 'attendance')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'participation')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'assignments')::numeric, 0) +
    COALESCE((NEW.grading_scheme ->> 'final')::numeric, 0);

  IF NEW.semester_id IS NOT NULL THEN
    SELECT s.total_grade INTO sem_total FROM semesters s WHERE s.id = NEW.semester_id;
    IF sem_total IS NOT NULL AND scheme_total != sem_total THEN
      RAISE EXCEPTION 'Course grading scheme total (%) must equal semester total_grade (%)',
        scheme_total, sem_total;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_course_grading ON courses;
CREATE TRIGGER validate_course_grading
  BEFORE INSERT OR UPDATE ON courses
  FOR EACH ROW EXECUTE FUNCTION validate_course_grading_override();

-- ----------------------------------------------------------------------------
-- 3. RPC: get_effective_grading — يرجع grading scheme المعتمد لمادة معينة
-- ----------------------------------------------------------------------------
-- المنطق: course.grading_scheme || semester.grading_scheme
CREATE OR REPLACE FUNCTION get_effective_course_grading(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  course_scheme jsonb;
  sem_scheme jsonb;
  course_lectures int;
  sem_lectures int;
  result jsonb;
BEGIN
  SELECT c.grading_scheme, c.lecture_count
    INTO course_scheme, course_lectures
    FROM courses c WHERE c.id = p_course_id;

  SELECT s.grading_scheme, s.lecture_count
    INTO sem_scheme, sem_lectures
    FROM courses c
    INNER JOIN semesters s ON s.id = c.semester_id
    WHERE c.id = p_course_id;

  result := jsonb_build_object(
    'grading_scheme', COALESCE(course_scheme, sem_scheme, '{"attendance":20,"participation":5,"assignments":25,"final":50}'::jsonb),
    'lecture_count', COALESCE(course_lectures, sem_lectures, 12),
    'is_overridden', course_scheme IS NOT NULL OR course_lectures IS NOT NULL
  );

  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION get_effective_course_grading(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. إضافة عمود final_exam_grade على submissions (للنهائي يدخله admin)
-- ----------------------------------------------------------------------------
-- ⚠️ ملاحظة: الـ final grade يُدخل ضمن submissions أو ضمن جدول جديد؟
-- للبساطة: نضيف جدول course_final_grades للنهائي الذي يدخله الأدمن
CREATE TABLE IF NOT EXISTS course_final_grades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  semester_id uuid REFERENCES semesters(id) ON DELETE CASCADE,
  final_grade numeric NOT NULL CHECK (final_grade >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(course_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_course_final_grades_student ON course_final_grades (student_id);
CREATE INDEX IF NOT EXISTS idx_course_final_grades_course ON course_final_grades (course_id);
CREATE INDEX IF NOT EXISTS idx_course_final_grades_semester ON course_final_grades (semester_id);

-- ----------------------------------------------------------------------------
-- 5. RLS على course_final_grades
-- ----------------------------------------------------------------------------
ALTER TABLE course_final_grades ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "students read own final grades" ON course_final_grades;
DROP POLICY IF EXISTS "admins manage final grades" ON course_final_grades;
DROP POLICY IF EXISTS "supervisors manage assigned final grades" ON course_final_grades;

-- الطلاب يقرؤون درجاتهم النهائية
CREATE POLICY "students read own final grades" ON course_final_grades FOR SELECT TO authenticated
USING (student_id = auth.uid());

-- admin بصلاحية grading يدير كل الدرجات النهائية
CREATE POLICY "admins manage final grades" ON course_final_grades FOR ALL TO authenticated
USING (is_aouadmin() OR is_admin_with('grading'))
WITH CHECK (is_aouadmin() OR is_admin_with('grading'));

-- supervisor يدير الدرجات النهائية لمواده فقط
CREATE POLICY "supervisors manage assigned final grades" ON course_final_grades FOR ALL TO authenticated
USING (is_supervisor_of(course_id))
WITH CHECK (is_supervisor_of(course_id));

-- ============================================================================
-- 6. RPC: compute_student_final_grade — يحسب الدرجة النهائية الكلية لطالب في مادة
-- ============================================================================
-- يجمع:
--   • درجة الحضور (تُحسب: max(0, scheme.attendance - (absences × 2)))
--   • درجة المشاركة (تُحسب: (participation_count / lecture_count) × scheme.participation)
--   • درجة التكاليف (تُحسب: sum من submissions × scheme.assignments)
--   • درجة النهائي (course_final_grades.final_grade)
CREATE OR REPLACE FUNCTION compute_student_final_grade(
  p_student_id uuid,
  p_course_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  effective jsonb;
  scheme jsonb;
  lecture_count int;
  absences int;
  presents int;
  participations int;
  attendance_grade numeric;
  participation_grade numeric;
  assignments_grade numeric;
  assignments_total_marks numeric := 0;
  assignments_earned numeric := 0;
  final_grade numeric := 0;
  total numeric;
  assignments_max numeric;
BEGIN
  -- جلب التوزيع الفعلي
  effective := get_effective_course_grading(p_course_id);
  scheme := effective -> 'grading_scheme';
  lecture_count := (effective ->> 'lecture_count')::int;

  -- 1. حضور: خصم 2 لكل غياب
  SELECT COUNT(*) FILTER (WHERE status = false) INTO absences
  FROM attendance
  WHERE course_id = p_course_id AND student_id = p_student_id;

  attendance_grade := GREATEST(0, COALESCE((scheme ->> 'attendance')::numeric, 0) - (absences * 2));

  -- 2. مشاركة: (participations / lectures) × max
  SELECT COUNT(*) FILTER (WHERE status = true) INTO participations
  FROM participation
  WHERE course_id = p_course_id AND student_id = p_student_id;

  participation_grade := CASE
    WHEN lecture_count > 0 THEN
      (participations::numeric / lecture_count) * COALESCE((scheme ->> 'participation')::numeric, 0)
    ELSE 0
  END;

  -- 3. تكاليف: مجموع submissions / مجموع max × scheme
  SELECT
    COALESCE(SUM(COALESCE(a.total_marks, 0)), 0),
    COALESCE(SUM(
      CASE WHEN s.grade IS NOT NULL AND s.grade ~ '^[0-9.]+'
        THEN regexp_replace(s.grade, '^([0-9.]+).*', '\1')::numeric
        ELSE 0
      END
    ), 0)
  INTO assignments_total_marks, assignments_earned
  FROM assignments a
  LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = p_student_id
  WHERE a.course_id = p_course_id;

  assignments_max := COALESCE((scheme ->> 'assignments')::numeric, 0);
  assignments_grade := CASE
    WHEN assignments_total_marks > 0 THEN
      (assignments_earned / assignments_total_marks) * assignments_max
    ELSE 0
  END;

  -- 4. نهائي: من course_final_grades
  SELECT cfg.final_grade INTO final_grade
  FROM course_final_grades cfg
  WHERE cfg.course_id = p_course_id AND cfg.student_id = p_student_id;

  final_grade := COALESCE(final_grade, 0);
  -- نتأكد ألا يتجاوز سقف scheme
  final_grade := LEAST(final_grade, COALESCE((scheme ->> 'final')::numeric, 0));

  total := attendance_grade + participation_grade + assignments_grade + final_grade;

  RETURN jsonb_build_object(
    'attendance', jsonb_build_object('earned', ROUND(attendance_grade, 2), 'max', COALESCE((scheme ->> 'attendance')::numeric, 0), 'absences', absences),
    'participation', jsonb_build_object('earned', ROUND(participation_grade, 2), 'max', COALESCE((scheme ->> 'participation')::numeric, 0), 'count', participations, 'lectures', lecture_count),
    'assignments', jsonb_build_object('earned', ROUND(assignments_grade, 2), 'max', assignments_max, 'raw_earned', assignments_earned, 'raw_total', assignments_total_marks),
    'final', jsonb_build_object('earned', ROUND(final_grade, 2), 'max', COALESCE((scheme ->> 'final')::numeric, 0)),
    'total', jsonb_build_object('earned', ROUND(total, 2), 'max', COALESCE((scheme ->> 'attendance')::numeric, 0) + COALESCE((scheme ->> 'participation')::numeric, 0) + assignments_max + COALESCE((scheme ->> 'final')::numeric, 0)),
    'scheme', scheme,
    'lecture_count', lecture_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION compute_student_final_grade(uuid, uuid) TO authenticated;

-- ============================================================================
-- 7. RPC: compute_all_grades_for_course — للأدمن
-- ============================================================================
CREATE OR REPLACE FUNCTION compute_all_grades_for_course(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT (is_aouadmin() OR is_admin() OR is_supervisor_of(p_course_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_object_agg(
    e.student_id::text,
    compute_student_final_grade(e.student_id, p_course_id)
  ), '{}'::jsonb) INTO result
  FROM enrollments e
  WHERE e.course_id = p_course_id;

  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION compute_all_grades_for_course(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK Script:
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS compute_all_grades_for_course(uuid);
-- DROP FUNCTION IF EXISTS compute_student_final_grade(uuid, uuid);
-- DROP FUNCTION IF EXISTS get_effective_course_grading(uuid);
-- DROP TRIGGER IF EXISTS validate_course_grading ON courses;
-- DROP TRIGGER IF EXISTS validate_semester_grading_scheme ON semesters;
-- DROP FUNCTION IF EXISTS validate_course_grading_override();
-- DROP FUNCTION IF EXISTS validate_grading_scheme();
-- ALTER TABLE courses DROP COLUMN IF EXISTS lecture_count;
-- ALTER TABLE courses DROP COLUMN IF EXISTS grading_scheme;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS lecture_count;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS total_grade;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS grading_scheme;
-- -- ⚠️ لا تحذف الجدول course_final_grades إلا بعد التأكد:
-- -- DROP TABLE course_final_grades;
-- COMMIT;
