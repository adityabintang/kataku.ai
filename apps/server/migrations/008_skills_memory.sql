-- Skills: description for catalog matching (Nakama-style), usage tracking for staleness.
ALTER TABLE skills ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE skills ADD COLUMN IF NOT EXISTS use_count integer NOT NULL DEFAULT 0;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

-- Memory: pinned entries are always injected into the prompt first.
ALTER TABLE memory_entries ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;
