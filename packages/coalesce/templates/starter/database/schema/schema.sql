-- Coalesce forward-only schema dump (`coalesce schema:dump`)

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chirps (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chirps_created_cursor
  ON chirps (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY NOT NULL,
  queue TEXT NOT NULL,
  name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  unique_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  reserved_at TEXT,
  created_at TEXT NOT NULL
);

-- Canonical 5-table durable workflow persistence
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_name TEXT NOT NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_steps (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  status TEXT NOT NULL,
  output_json TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  completed_at TEXT,
  PRIMARY KEY (run_id, step_key)
);

CREATE TABLE IF NOT EXISTS workflow_waits (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  wake_at TEXT NOT NULL,
  resumed_at TEXT
);

CREATE TABLE IF NOT EXISTS workflow_tokens (
  token_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  token_name TEXT NOT NULL,
  payload_json TEXT,
  expires_at TEXT,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS workflow_inbox (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  inbox_name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
