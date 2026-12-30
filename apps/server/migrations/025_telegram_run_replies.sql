CREATE TABLE IF NOT EXISTS telegram_run_replies (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  pairing_id uuid NOT NULL REFERENCES channel_users(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','uncertain','revoked')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telegram_run_replies_pending_idx ON telegram_run_replies(created_at) WHERE status='pending';
ALTER TABLE telegram_run_replies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON telegram_run_replies;
CREATE POLICY tenant_isolation ON telegram_run_replies
  USING (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
