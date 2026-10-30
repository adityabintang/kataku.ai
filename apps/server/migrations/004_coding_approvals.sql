ALTER TABLE shell_approvals
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'shell'
    CHECK (kind IN ('shell', 'coding')),
  ADD COLUMN IF NOT EXISTS tool_name text,
  ADD COLUMN IF NOT EXISTS tool_args jsonb,
  ADD COLUMN IF NOT EXISTS workspace_id text;
