-- ============================================================================
-- AOU 2.0+ Migration 29: سحب صلاحية login_by_credentials القديمة
-- ============================================================================
-- الدخول كله يمر عبر supabase.auth.signInWithPassword (Login.tsx).
-- دالة login_by_credentials لم تَعُد مستخدمة، لكنها مُتاحة لـ anon →
-- سطح هجوم: brute-force / تعداد حسابات بلا rate-limit على الخادم.
-- نسحب EXECUTE من anon و authenticated. الدالة تبقى موجودة (rollback سهل).
-- ============================================================================

BEGIN;

REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM authenticated;

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- GRANT EXECUTE ON FUNCTION login_by_credentials(text, text) TO anon, authenticated;
-- COMMIT;
