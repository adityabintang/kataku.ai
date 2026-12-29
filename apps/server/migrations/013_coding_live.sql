ALTER TABLE coding_runs DROP CONSTRAINT IF EXISTS coding_runs_status_check;
ALTER TABLE coding_runs ADD CONSTRAINT coding_runs_status_check CHECK (status IN ('queued','running','retrying','waiting','waiting_input','paused','completed','failed','cancelled'));
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS continuation jsonb;
ALTER TABLE shell_approvals ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES coding_runs ON DELETE SET NULL;
ALTER TABLE shell_approvals ADD COLUMN IF NOT EXISTS tool_call_id text;
ALTER TABLE shell_approvals ADD COLUMN IF NOT EXISTS base_version text;
CREATE INDEX IF NOT EXISTS approval_run ON shell_approvals(run_id);
CREATE TABLE IF NOT EXISTS coding_run_events (
  seq bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  run_id uuid REFERENCES coding_runs ON DELETE CASCADE,
  kind text NOT NULL, payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coding_stream_cursor ON coding_run_events(conversation_id,seq);
CREATE TABLE IF NOT EXISTS coding_file_changes (
  id bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  run_id uuid REFERENCES coding_runs ON DELETE CASCADE,
  approval_id uuid REFERENCES shell_approvals ON DELETE CASCADE,
  stage text NOT NULL, changes jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS coding_changes_approval ON coding_file_changes(approval_id);
CREATE TABLE IF NOT EXISTS coding_previews (
  LIKE coding_projects INCLUDING DEFAULTS INCLUDING INDEXES,
  FOREIGN KEY (conversation_id) REFERENCES conversations ON DELETE CASCADE,
  FOREIGN KEY (organization_id) REFERENCES organizations ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE,
  source_workspace text NOT NULL
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['coding_run_events','coding_file_changes','coding_previews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = NULLIF(current_setting(''app.organization_id'', true),'''')::uuid AND user_id = NULLIF(current_setting(''app.user_id'', true),'''')::uuid)',t);
  END LOOP;
END $$;
