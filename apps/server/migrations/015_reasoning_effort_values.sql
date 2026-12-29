ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_reasoning_effort_check;
ALTER TABLE messages ADD CONSTRAINT messages_reasoning_effort_check CHECK (reasoning_effort IN ('auto', 'none', 'low', 'medium', 'high', 'max'));
