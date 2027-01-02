CREATE TABLE IF NOT EXISTS agent_quality_evaluations (
 run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 checkpoint_version integer NOT NULL,
 evaluator text NOT NULL,
 mode text NOT NULL,
 verdict text NOT NULL CHECK(verdict IN ('pass','fail','unknown')),
 reason text NOT NULL,
 checks jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(run_id,checkpoint_version,evaluator)
);
CREATE INDEX IF NOT EXISTS agent_quality_evaluations_owner_idx
 ON agent_quality_evaluations(organization_id,user_id,created_at DESC);
ALTER TABLE agent_quality_evaluations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agent_quality_evaluations;
CREATE POLICY tenant_isolation ON agent_quality_evaluations
 USING (organization_id=current_setting('app.organization_id',true)::uuid
 AND user_id=current_setting('app.user_id',true)::uuid);
