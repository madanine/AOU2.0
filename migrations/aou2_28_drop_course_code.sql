-- ============================================================================
-- AOU 2.0+ Migration 28: إزالة رمز المادة + ساعات الكريدت نهائيًا
-- ============================================================================
-- لم نعد نستخدم رمز المادة ولا ساعات الكريدت — الاسم وتخصيص الأقسام هما المعتمدان.
-- نسقط الفهرس ثم العمودين (code, credits).
--
-- ملاحظة: تطبيق هذا الملف اختياري لكن مُوصى به للتنظيف. التطبيق يعمل بدونه
--         (الواجهة توقّفت عن قراءة/كتابة code أصلاً).
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_courses_code;
ALTER TABLE courses DROP COLUMN IF EXISTS code;

-- ساعات الكريدت غير مستخدمة في الجامعة — نُسقطها أيضًا
ALTER TABLE courses DROP COLUMN IF EXISTS credits;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- ALTER TABLE courses ADD COLUMN IF NOT EXISTS code text;
-- CREATE INDEX IF NOT EXISTS idx_courses_code ON courses (code);
-- ALTER TABLE courses ADD COLUMN IF NOT EXISTS credits int;
-- COMMIT;
