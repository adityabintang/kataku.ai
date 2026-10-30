-- One GitHub App user authorization per Kataku user. Tokens are AES-256-GCM encrypted (see crypto.ts).
CREATE TABLE IF NOT EXISTS github_connections (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  github_user_id bigint NOT NULL,
  github_login text NOT NULL,
  access_token_enc text NOT NULL,
  refresh_token_enc text,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
