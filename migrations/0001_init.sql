-- One row per goal (and one "_profile" row). Each goal is stored whole as JSON, like the app keeps it.
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
