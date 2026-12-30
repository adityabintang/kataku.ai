ALTER TABLE coding_runs
  ADD COLUMN IF NOT EXISTS runtime text NOT NULL DEFAULT 'legacy'
  CHECK (runtime IN ('legacy', 'openai-agents'));
