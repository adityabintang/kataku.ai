-- Skills can be installed from a conversation and disabled without deleting them.
ALTER TABLE skills ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'user';
