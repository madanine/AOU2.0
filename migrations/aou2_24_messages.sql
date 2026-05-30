-- ============================================================================
-- AOU 2.0+ Migration 24: الرسائل الداخلية (توسعة نمط tickets)
-- ============================================================================
-- نعيد استخدام جدول tickets نفسه بنوع kind='message':
--   • subtype = تصنيف الرسالة (registration/grades/technical/general)
--   • نفس RLS والمحادثة (ticket_messages) والحالات
--
-- المتطلبات: aou2_20 (tickets) مطبقة
-- ============================================================================

BEGIN;

ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_kind_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_kind_check
  CHECK (kind IN ('request', 'appeal', 'message'));

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DELETE FROM tickets WHERE kind = 'message';
-- ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_kind_check;
-- ALTER TABLE tickets ADD CONSTRAINT tickets_kind_check CHECK (kind IN ('request','appeal'));
-- COMMIT;
