CREATE TABLE IF NOT EXISTS coding_project_cleanup (
  project_id uuid PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION enqueue_coding_project_cleanup() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.source_key IS NOT NULL THEN
    INSERT INTO coding_project_cleanup (project_id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS coding_project_cleanup_on_delete ON coding_projects;
CREATE TRIGGER coding_project_cleanup_on_delete AFTER DELETE ON coding_projects
  FOR EACH ROW EXECUTE FUNCTION enqueue_coding_project_cleanup();
