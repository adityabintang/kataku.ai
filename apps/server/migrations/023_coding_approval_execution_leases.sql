ALTER TABLE shell_approvals
  ADD COLUMN IF NOT EXISTS execution_owner text,
  ADD COLUMN IF NOT EXISTS execution_version bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS execution_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS execution_stop_requested_at timestamptz;
CREATE INDEX IF NOT EXISTS coding_approval_execution_expiry_idx ON shell_approvals(execution_expires_at)
  WHERE kind='coding' AND status='approved';

-- Previously claimed operations have no heartbeat. Give an in-flight legacy
-- process a grace period to save its result, then reconcile as uncertain.
UPDATE shell_approvals SET execution_owner='legacy-unowned',
  execution_version=execution_version+1,execution_expires_at=now()+interval '60 seconds',execution_uncertain=true
  WHERE kind='coding' AND status='approved' AND execution_owner IS NULL;
