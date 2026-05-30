BEGIN;

-- Disable the legacy credential-checking RPC from public API roles.
-- The current app uses Supabase Auth signInWithPassword instead.
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION login_by_credentials(text, text) FROM authenticated;

COMMIT;
