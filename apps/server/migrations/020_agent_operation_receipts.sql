CREATE TABLE IF NOT EXISTS agent_operation_receipts (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  execution_id bigint NOT NULL REFERENCES agent_tool_executions(id) ON DELETE CASCADE,
  operation_key text NOT NULL,
  kind text NOT NULL,
  resource_id text NOT NULL,
  encrypted_receipt text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(execution_id,kind,resource_id)
);
CREATE INDEX IF NOT EXISTS agent_operation_receipts_run_idx ON agent_operation_receipts(run_id,operation_key);
-- Claimed approval execution remains ambiguous until a definitive result is stored.
ALTER TABLE shell_approvals ADD COLUMN IF NOT EXISTS execution_uncertain boolean NOT NULL DEFAULT false;
ALTER TABLE agent_operation_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agent_operation_receipts;
CREATE POLICY tenant_isolation ON agent_operation_receipts
  USING(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
