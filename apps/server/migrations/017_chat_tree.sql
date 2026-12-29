-- Conversations become a tree of message versions. The visible thread is the path from the
-- root to conversations.active_leaf_id, so retry, prompt edits and checkpoint restore never
-- delete history. Safe to run repeatedly.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS active_leaf_id uuid;
-- The user turn a run or approval answers, used to hide work that belongs to another version.
ALTER TABLE coding_runs ADD COLUMN IF NOT EXISTS prompt_message_id uuid;
ALTER TABLE shell_approvals ADD COLUMN IF NOT EXISTS prompt_message_id uuid;
CREATE INDEX IF NOT EXISTS messages_parent_idx ON messages (conversation_id, parent_id);

-- Linearize conversations written before versioning (and only those).
WITH untouched AS (
  SELECT c.id FROM conversations c
  WHERE c.active_leaf_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.parent_id IS NOT NULL)
), ordered AS (
  SELECT m.id, m.conversation_id,
    lag(m.id) OVER (PARTITION BY m.conversation_id ORDER BY m.created_at, m.id) AS previous,
    row_number() OVER (PARTITION BY m.conversation_id ORDER BY m.created_at DESC, m.id DESC) AS from_end
  FROM messages m JOIN untouched u ON u.id = m.conversation_id
), linked AS (
  UPDATE messages m SET parent_id = o.previous FROM ordered o
  WHERE m.id = o.id AND o.previous IS NOT NULL
)
UPDATE conversations c SET active_leaf_id = o.id FROM ordered o
WHERE o.conversation_id = c.id AND o.from_end = 1;

-- Every insert path appends to the active leaf, so callers only move the leaf to branch.
CREATE OR REPLACE FUNCTION chat_message_attach() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN
    SELECT active_leaf_id INTO NEW.parent_id FROM conversations
    WHERE id = NEW.conversation_id FOR NO KEY UPDATE;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION chat_message_advance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE conversations SET active_leaf_id = NEW.id WHERE id = NEW.conversation_id;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION chat_anchor_prompt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.prompt_message_id IS NULL THEN
    SELECT active_leaf_id INTO NEW.prompt_message_id FROM conversations WHERE id = NEW.conversation_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS chat_message_attach ON messages;
CREATE TRIGGER chat_message_attach BEFORE INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION chat_message_attach();
DROP TRIGGER IF EXISTS chat_message_advance ON messages;
CREATE TRIGGER chat_message_advance AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION chat_message_advance();
DROP TRIGGER IF EXISTS chat_anchor_prompt ON coding_runs;
CREATE TRIGGER chat_anchor_prompt BEFORE INSERT ON coding_runs
  FOR EACH ROW EXECUTE FUNCTION chat_anchor_prompt();
DROP TRIGGER IF EXISTS chat_anchor_prompt ON shell_approvals;
CREATE TRIGGER chat_anchor_prompt BEFORE INSERT ON shell_approvals
  FOR EACH ROW EXECUTE FUNCTION chat_anchor_prompt();
