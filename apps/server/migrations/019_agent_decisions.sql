CREATE TABLE IF NOT EXISTS agent_run_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  step_number bigint NOT NULL,
  encrypted_decision text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (run_id, step_number)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_run_decisions_pending_idx
  ON agent_run_decisions(run_id) WHERE status='pending';

ALTER TABLE agent_model_requests ADD COLUMN IF NOT EXISTS decision_id uuid
  REFERENCES agent_run_decisions(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agent_model_requests_decision_idx ON agent_model_requests(decision_id);

-- Provider call IDs are correlation data. Stored step + tool position identify an operation.
ALTER TABLE agent_tool_executions DROP CONSTRAINT IF EXISTS agent_tool_executions_run_id_tool_call_id_key;
CREATE INDEX IF NOT EXISTS agent_tool_executions_call_idx ON agent_tool_executions(run_id,tool_call_id);

ALTER TABLE agent_run_decisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agent_run_decisions;
CREATE POLICY tenant_isolation ON agent_run_decisions
  USING (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid
    AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid
    AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
