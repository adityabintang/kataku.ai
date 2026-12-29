CREATE TABLE IF NOT EXISTS coding_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'standalone' CHECK (mode IN ('standalone', 'repository')),
  stack jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  files jsonb,
  source_key text,
  CHECK ((files IS NULL) <> (source_key IS NULL)),
  workspace_id text,
  build_status text NOT NULL DEFAULT 'idle' CHECK (build_status IN ('idle', 'building', 'ready', 'failed')),
  build_error text,
  preview_url text,
  preview_expires_at timestamptz,
  build_started_at timestamptz,
  build_attempt uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE coding_projects ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON coding_projects;
CREATE POLICY tenant_isolation ON coding_projects
  USING (
    organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  );
