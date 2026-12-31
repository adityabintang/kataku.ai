BEGIN;

-- Session rows survive conversation/run deletion until their sandbox is deleted.
CREATE TABLE IF NOT EXISTS browser_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  run_id uuid REFERENCES coding_runs(id) ON DELETE SET NULL,
  sandbox_id text UNIQUE,
  engine text NOT NULL CHECK (engine IN ('blood','chromium')),
  status text NOT NULL DEFAULT 'provisioning' CHECK (status IN ('provisioning','ready','closing','closed','failed')),
  lease_owner text NOT NULL,
  lease_version bigint NOT NULL DEFAULT 1 CHECK (lease_version > 0),
  lease_expires_at timestamptz NOT NULL,
  run_lease_owner text,
  run_lease_version bigint NOT NULL DEFAULT 0 CHECK (run_lease_version >= 0),
  last_url text,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  cleanup_attempts integer NOT NULL DEFAULT 0 CHECK (cleanup_attempts >= 0),
  cleanup_retry_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS run_lease_owner text;
ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS run_lease_version bigint NOT NULL DEFAULT 0 CHECK (run_lease_version >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS browser_sessions_active_run_idx
  ON browser_sessions(organization_id,user_id,conversation_id,run_id)
  WHERE status IN ('provisioning','ready','closing');
CREATE INDEX IF NOT EXISTS browser_sessions_cleanup_idx
  ON browser_sessions(cleanup_retry_at,lease_expires_at) WHERE status <> 'closed';

CREATE TABLE IF NOT EXISTS browser_screenshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES coding_runs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES browser_sessions(id),
  tool_call_id text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  page_url text NOT NULL,
  page_title text NOT NULL DEFAULT '',
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1440),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 900),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(run_id,tool_call_id),
  CHECK (storage_key = 'browser-screenshots/' || organization_id::text || '/' || conversation_id::text || '/' || run_id::text || '/' || id::text || '.png')
);
CREATE INDEX IF NOT EXISTS browser_screenshots_conversation_idx ON browser_screenshots(conversation_id,created_at);

-- No cascading foreign keys: the worker must retain object keys until R2 confirms deletion.
CREATE TABLE IF NOT EXISTS browser_screenshot_cleanup (
  storage_key text PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS browser_screenshot_cleanup_retry_idx ON browser_screenshot_cleanup(retry_at);

CREATE OR REPLACE FUNCTION browser_validate_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE owner_valid boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'browser_screenshots' THEN
      RAISE EXCEPTION 'browser screenshot metadata is immutable';
    END IF;
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'browser identity is immutable';
    END IF;
    IF (NEW.conversation_id IS DISTINCT FROM OLD.conversation_id AND NEW.conversation_id IS NOT NULL)
       OR (NEW.run_id IS DISTINCT FROM OLD.run_id AND NEW.run_id IS NOT NULL) THEN
      RAISE EXCEPTION 'browser run/conversation is immutable';
    END IF;
    IF TG_TABLE_NAME = 'browser_sessions' AND (NEW.conversation_id IS NULL OR NEW.run_id IS NULL) THEN
      NEW.status := CASE WHEN OLD.status = 'closed' THEN 'closed' ELSE 'closing' END;
      RETURN NEW;
    END IF;
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.coding_runs r JOIN %I.conversations c ON c.id=r.conversation_id WHERE r.id=$1 AND c.id=$2 AND r.organization_id=$3 AND r.user_id=$4 AND c.organization_id=$3 AND c.user_id=$4)', TG_TABLE_SCHEMA, TG_TABLE_SCHEMA)
    INTO owner_valid USING NEW.run_id, NEW.conversation_id, NEW.organization_id, NEW.user_id;
  IF NOT owner_valid THEN RAISE EXCEPTION 'browser owner/run/conversation mismatch'; END IF;
  IF TG_TABLE_NAME = 'browser_screenshots' THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.browser_sessions WHERE id=$1 AND organization_id=$2 AND user_id=$3 AND conversation_id=$4 AND run_id=$5)', TG_TABLE_SCHEMA)
      INTO owner_valid USING NEW.session_id, NEW.organization_id, NEW.user_id, NEW.conversation_id, NEW.run_id;
    IF NOT owner_valid THEN RAISE EXCEPTION 'browser screenshot session mismatch'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS browser_sessions_owner ON browser_sessions;
CREATE TRIGGER browser_sessions_owner BEFORE INSERT OR UPDATE OF organization_id,user_id,conversation_id,run_id
  ON browser_sessions FOR EACH ROW EXECUTE FUNCTION browser_validate_owner();
DROP TRIGGER IF EXISTS browser_screenshots_owner ON browser_screenshots;
CREATE TRIGGER browser_screenshots_owner BEFORE INSERT OR UPDATE
  ON browser_screenshots FOR EACH ROW EXECUTE FUNCTION browser_validate_owner();

CREATE OR REPLACE FUNCTION browser_queue_screenshot_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  EXECUTE format('INSERT INTO %I.browser_screenshot_cleanup(storage_key) VALUES ($1) ON CONFLICT (storage_key) DO NOTHING', TG_TABLE_SCHEMA) USING OLD.storage_key;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION browser_queue_screenshot_delete() FROM PUBLIC;
DROP TRIGGER IF EXISTS browser_screenshot_delete ON browser_screenshots;
CREATE TRIGGER browser_screenshot_delete BEFORE DELETE ON browser_screenshots
  FOR EACH ROW EXECUTE FUNCTION browser_queue_screenshot_delete();

ALTER TABLE browser_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE browser_screenshots ENABLE ROW LEVEL SECURITY;
-- No client policy for the cleanup queue: backend service worker only.
ALTER TABLE browser_screenshot_cleanup ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON browser_sessions;
CREATE POLICY tenant_isolation ON browser_sessions
  USING (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);
DROP POLICY IF EXISTS tenant_isolation ON browser_screenshots;
CREATE POLICY tenant_isolation ON browser_screenshots
  USING (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK (organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.user_id',true),'')::uuid);

COMMIT;
