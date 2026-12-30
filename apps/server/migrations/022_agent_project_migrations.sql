CREATE TABLE IF NOT EXISTS agent_project_migrations (
  run_id uuid PRIMARY KEY REFERENCES coding_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES coding_projects(id) ON DELETE CASCADE,
  proposal_id text NOT NULL,
  base_revision integer NOT NULL,
  draft_version bigint NOT NULL DEFAULT 0 CHECK(draft_version >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','committed')),
  encrypted_state text NOT NULL,
  committed_revision integer,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK((status='draft' AND committed_revision IS NULL) OR (status='committed' AND committed_revision IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS agent_project_migrations_scope_idx ON agent_project_migrations(organization_id,user_id,project_id);
ALTER TABLE agent_project_migrations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agent_project_migrations;
CREATE POLICY tenant_isolation ON agent_project_migrations
  USING(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK(organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
