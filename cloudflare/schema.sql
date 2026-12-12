-- Casting Admin only. Apply exclusively to database
-- 8e6247ba-96eb-4ca7-b5d8-4ac5fa50675f (EU).
-- No seed row: an unimported database must fail closed, not appear empty.
CREATE TABLE casting_head (
  id TEXT PRIMARY KEY CHECK (id = 'selfcast'),
  version INTEGER NOT NULL,
  mutation_id TEXT NOT NULL,
  metadata TEXT NOT NULL
);
CREATE TABLE casting_records (
  bucket TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (bucket, id)
);
CREATE TABLE casting_media (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  base64 TEXT NOT NULL
);
CREATE TABLE casting_events (
  id TEXT PRIMARY KEY,
  production_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX casting_events_production ON casting_events (production_id, at, id);
CREATE TABLE casting_commit_guard (
  id TEXT PRIMARY KEY,
  expected INTEGER NOT NULL,
  actual INTEGER NOT NULL,
  CONSTRAINT casting_version_match CHECK (expected = actual)
);
