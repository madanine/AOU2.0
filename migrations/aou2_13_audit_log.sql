-- ============================================================
-- AOU 2.0 Migration 13: Admin Audit Log
-- ============================================================

CREATE TABLE IF NOT EXISTS audit_log (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  admin_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  admin_name text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  details jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_admin ON audit_log (admin_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log (action);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

-- aouadmin يرى كل السجلات، الأدمنز العاديون لا يرون سجلات aouadmin
CREATE POLICY "admins_read_audit" ON audit_log FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
    AND (
      (SELECT university_id FROM profiles WHERE id = auth.uid()) = 'aouadmin'
      OR
      NOT EXISTS (SELECT 1 FROM profiles WHERE id = audit_log.admin_id AND university_id = 'aouadmin')
    )
  );

CREATE POLICY "admins_insert_audit" ON audit_log FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'));
