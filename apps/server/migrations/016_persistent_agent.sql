ALTER TABLE coding_runs DROP CONSTRAINT IF EXISTS coding_runs_status_check;
ALTER TABLE coding_runs ADD CONSTRAINT coding_runs_status_check CHECK (
  status IN ('queued', 'running', 'retrying', 'waiting', 'waiting_input', 'paused', 'completed', 'failed', 'cancelled')
);

ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS request_id text;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS persistent boolean NOT NULL DEFAULT false;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS lease_owner text;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS lease_version bigint NOT NULL DEFAULT 0;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS retry_at timestamptz;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS checkpoint_version bigint NOT NULL DEFAULT 0;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS stop_requested_at timestamptz;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS last_progress_at timestamptz;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS completion_reason text;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS input_tokens bigint;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS output_tokens bigint;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS total_tokens bigint;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS usage_estimated boolean NOT NULL DEFAULT false;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS compaction_count integer NOT NULL DEFAULT 0;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS recovery_count integer NOT NULL DEFAULT 0;
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS failure_code text;

CREATE UNIQUE INDEX IF NOT EXISTS coding_runs_request_id_idx
  ON coding_runs (organization_id, user_id, request_id)
  WHERE request_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM coding_runs
    WHERE persistent = true
      AND status IN ('queued', 'running', 'retrying', 'waiting', 'waiting_input')
    GROUP BY conversation_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce one active run per conversation: duplicate active coding_runs exist';
  END IF;
END $$;

DROP INDEX IF EXISTS coding_runs_one_active_conversation_idx;
CREATE UNIQUE INDEX coding_runs_one_active_conversation_idx
  ON coding_runs (conversation_id)
  WHERE persistent = true
    AND status IN ('queued', 'running', 'retrying', 'waiting', 'waiting_input');
CREATE INDEX IF NOT EXISTS coding_runs_ready_queue_idx
  ON coding_runs (COALESCE(retry_at, created_at), created_at)
  WHERE status IN ('queued', 'retrying');
CREATE INDEX IF NOT EXISTS coding_runs_expired_lease_idx
  ON coding_runs (lease_expires_at)
  WHERE status = 'running';

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  version bigint NOT NULL,
  encrypted_state text NOT NULL,
  project_revision text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, version)
);
CREATE INDEX IF NOT EXISTS agent_checkpoints_latest_idx
  ON agent_checkpoints (run_id, version DESC);

CREATE TABLE IF NOT EXISTS agent_tool_executions (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  tool_call_id text NOT NULL,
  operation_key text NOT NULL,
  tool_name text NOT NULL,
  arguments_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'uncertain')),
  encrypted_result text,
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, operation_key),
  UNIQUE (run_id, tool_call_id)
);
CREATE INDEX IF NOT EXISTS agent_tool_executions_run_idx
  ON agent_tool_executions (run_id, created_at);

CREATE TABLE IF NOT EXISTS agent_context_summaries (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  run_id uuid REFERENCES coding_runs(id) ON DELETE SET NULL,
  encrypted_summary text NOT NULL,
  through_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  tokens_before integer,
  tokens_after integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_context_summaries_latest_idx
  ON agent_context_summaries (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_model_requests (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  round integer NOT NULL,
  request_kind text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  finish_reason text,
  input_tokens integer,
  output_tokens integer,
  total_tokens integer,
  usage_source text CHECK (usage_source IN ('provider', 'estimated')),
  tool_count integer NOT NULL DEFAULT 0,
  response_length integer,
  duration_ms integer,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_model_requests_run_idx
  ON agent_model_requests (run_id, round, created_at);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'agent_checkpoints',
    'agent_tool_executions',
    'agent_context_summaries',
    'agent_model_requests'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = NULLIF(current_setting(''app.organization_id'', true), '''')::uuid AND user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.organization_id'', true), '''')::uuid AND user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid)',
      table_name
    );
  END LOOP;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON coding_runs;
CREATE POLICY tenant_isolation ON coding_runs
  USING (
    organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  );
