-- ============================================================================
-- AOU 2.0+ Migration 19: حد المواد لكل فصل + ربط المواد بالتخصصات
-- ============================================================================
-- يضيف:
--   1. semesters.max_courses  → أقصى عدد مواد يسجّلها الطالب في الفصل
--      (NULL = استخدم الافتراضي في التطبيق DEFAULT_MAX_COURSES = 6)
--   2. courses.is_shared       → المادة متاحة لجميع التخصصات (مادة مشتركة)
--   3. courses.available_majors → مفاتيح التخصصات المتاحة لها المادة (من majorList)
--
-- التوافق الخلفي (مهم):
--   المواد الموجودة تُعتبر "مشتركة" تلقائيًا حتى لا تختفي عن الطلاب فجأة.
-- ============================================================================

BEGIN;

ALTER TABLE semesters ADD COLUMN IF NOT EXISTS max_courses int;

ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS available_majors text[] NOT NULL DEFAULT '{}';

-- ✅ التوافق الخلفي: كل مادة حالية بلا تخصصات تُعتبر مشتركة للجميع
--    وإلا ستختفي عن كل الطلاب بعد تفعيل الفلترة.
UPDATE courses
SET is_shared = true
WHERE is_shared = false
  AND (available_majors IS NULL OR available_majors = '{}');

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE semesters DROP COLUMN IF EXISTS max_courses;
-- ALTER TABLE courses DROP COLUMN IF EXISTS is_shared;
-- ALTER TABLE courses DROP COLUMN IF EXISTS available_majors;
-- COMMIT;
