-- ============================================================================
-- AOU 2.0+ Migration 26: فرض سعة المقاعد في DB + تحسين منع تكرار الاعتراض
-- ============================================================================
-- يعالج:
--   1. السعة كانت إرشادية في الواجهة فقط — نضيف trigger يمنع تجاوزها على الخادم.
--      • الطالب لا يستطيع التسجيل في مادة مكتملة العدد.
--      • الأدمن (تسجيل يدوي / قبول من قائمة الانتظار) يتجاوز السعة عمدًا.
--   2. الاعتراض: نسمح باعتراض واحد لكل (طالب، مادة، نوع) بدل (طالب، مادة)
--      حتى يمكن الاعتراض على واجب واختبار في نفس المادة بشكل منفصل.
--
-- المتطلبات: aou2_03 (helpers) + aou2_20 (tickets) + aou2_21 (capacity) مطبقة
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1) فرض السعة على enrollments
-- ============================================================================
CREATE OR REPLACE FUNCTION enforce_course_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  cap int;
  cnt int;
BEGIN
  -- الأدمن يتجاوز السعة (تسجيل يدوي أو قبول من قائمة الانتظار)
  IF is_aouadmin() OR is_admin() THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE يقفل صف المادة فيتسلسل المسجّلون المتزامنون على نفس المادة
  -- → يمنع سباق "آخر مقعد" حيث يمر طالبان معًا فيتجاوز العدد السعة بواحد.
  SELECT capacity INTO cap FROM courses WHERE id = NEW.course_id FOR UPDATE;
  IF cap IS NULL THEN
    RETURN NEW; -- بلا حد
  END IF;

  -- عدد المسجّلين حاليًا في نفس المادة ونفس الفصل (باستثناء الصف نفسه عند التحديث)
  SELECT COUNT(*) INTO cnt FROM enrollments
  WHERE course_id = NEW.course_id
    AND COALESCE(semester_id::text, '') = COALESCE(NEW.semester_id::text, '')
    AND id <> NEW.id;

  IF cnt >= cap THEN
    RAISE EXCEPTION 'المادة مكتملة العدد' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_capacity ON enrollments;
CREATE TRIGGER trg_enforce_capacity BEFORE INSERT OR UPDATE ON enrollments
  FOR EACH ROW EXECUTE FUNCTION enforce_course_capacity();

-- ============================================================================
-- 2) فهرس الاعتراض: اعتراض واحد لكل (طالب، مادة، نوع)
-- ============================================================================
DROP INDEX IF EXISTS uq_appeal_per_course;
CREATE UNIQUE INDEX IF NOT EXISTS uq_appeal_per_course
  ON tickets (student_id, course_id, subtype)
  WHERE kind = 'appeal';

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TRIGGER IF EXISTS trg_enforce_capacity ON enrollments;
-- DROP FUNCTION IF EXISTS enforce_course_capacity();
-- DROP INDEX IF EXISTS uq_appeal_per_course;
-- CREATE UNIQUE INDEX uq_appeal_per_course ON tickets (student_id, course_id) WHERE kind = 'appeal';
-- COMMIT;
