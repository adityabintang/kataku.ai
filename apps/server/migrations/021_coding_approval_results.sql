-- Definitive execution proof is separate from the retryable publication transaction.
CREATE TABLE IF NOT EXISTS coding_approval_results (
  approval_id uuid PRIMARY KEY REFERENCES shell_approvals(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  encrypted_result text NOT NULL,
  finalized_at timestamptz,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coding_approval_results_pending_idx ON coding_approval_results(organization_id,user_id)
  WHERE finalized_at IS NULL;
ALTER TABLE coding_approval_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON coding_approval_results;
CREATE POLICY tenant_isolation ON coding_approval_results
  USING(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
