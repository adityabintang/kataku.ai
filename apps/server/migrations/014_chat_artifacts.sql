ALTER TABLE conversations ADD COLUMN IF NOT EXISTS chat_mode text CHECK (chat_mode IN ('plan', 'agent'));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS chat_mode text CHECK (chat_mode IN ('plan', 'agent'));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reasoning_effort text CHECK (reasoning_effort IN ('auto', 'low', 'medium', 'high'));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS tool_events jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS chat_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  source_key text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('document', 'code')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id, source_key)
);

CREATE TABLE IF NOT EXISTS chat_artifact_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL REFERENCES chat_artifacts ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  content text NOT NULL,
  bytes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (artifact_id, version)
);

ALTER TABLE chat_artifact_revisions DROP CONSTRAINT IF EXISTS chat_artifact_revisions_bytes_check;
ALTER TABLE chat_artifact_revisions ADD CONSTRAINT chat_artifact_revisions_bytes_check CHECK (bytes BETWEEN 0 AND 5000000);

CREATE TABLE IF NOT EXISTS chat_message_artifacts (
  message_id uuid NOT NULL REFERENCES messages ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES chat_artifact_revisions ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reference', 'output')),
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (message_id, kind, revision_id)
);

CREATE INDEX IF NOT EXISTS chat_artifact_owner_updated ON chat_artifacts (organization_id, user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS chat_artifact_message_order ON chat_message_artifacts (message_id, kind, position);

ALTER TABLE chat_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_artifact_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_artifacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS artifact_scope ON chat_artifacts;
CREATE POLICY artifact_scope ON chat_artifacts USING (
  organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
  AND user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
);

DROP POLICY IF EXISTS artifact_scope ON chat_artifact_revisions;
CREATE POLICY artifact_scope ON chat_artifact_revisions USING (
  EXISTS (SELECT 1 FROM chat_artifacts a WHERE a.id = artifact_id)
);

DROP POLICY IF EXISTS artifact_scope ON chat_message_artifacts;
CREATE POLICY artifact_scope ON chat_message_artifacts USING (
  EXISTS (SELECT 1 FROM chat_artifact_revisions r WHERE r.id = revision_id)
  AND EXISTS (
    SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = message_id AND c.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  )
);
