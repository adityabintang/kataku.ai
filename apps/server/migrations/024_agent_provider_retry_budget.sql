-- Retry budgets belong to the run, not to a worker process. Explicit user
-- resume starts a new budget; claiming an expired lease does not.
ALTER TABLE coding_runs
  ADD COLUMN IF NOT EXISTS provider_retry_count integer NOT NULL DEFAULT 0
    CHECK (provider_retry_count >= 0);

-- Fence SDK attempts created before inline leases existed. Their encrypted
-- checkpoint remains authoritative; incomplete checkpoints pause on recovery.
UPDATE coding_runs SET lease_owner='legacy-inline-unowned',lease_version=lease_version+1,
  lease_expires_at=now()+interval '60 seconds'
  WHERE persistent=false AND runtime='openai-agents' AND status='running' AND lease_owner IS NULL;

-- Earlier Stop implementations left running rows stopped but unclaimable.
UPDATE coding_runs SET status='cancelled',completion_reason='user_stop',completed_at=now(),
  lease_owner=NULL,lease_expires_at=NULL,lease_version=lease_version+1,retry_at=NULL,updated_at=now()
  WHERE stop_requested_at IS NOT NULL AND status NOT IN ('completed','failed','cancelled');
