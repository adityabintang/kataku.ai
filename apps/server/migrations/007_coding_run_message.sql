ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS assistant_message_id uuid REFERENCES messages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS coding_runs_message_idx ON coding_runs (assistant_message_id);
