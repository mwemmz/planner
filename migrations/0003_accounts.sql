-- Accounts and logins. Every goal and reminder now belongs to a user.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  iters INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
-- Only a hash of each login token is stored, so a leaked database cannot be used to log in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

-- Goals from before accounts existed are kept under user 'legacy'; the first account to sign up takes them over.
CREATE TABLE docs_new (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
INSERT INTO docs_new (user_id, id, data, updated_at) SELECT 'legacy', id, data, updated_at FROM docs;
DROP TABLE docs;
ALTER TABLE docs_new RENAME TO docs;

CREATE TABLE push_new (
  user_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  tz TEXT NOT NULL DEFAULT 'Africa/Lusaka',
  morning TEXT NOT NULL DEFAULT '07:00',
  evening TEXT,
  last_morning TEXT,
  last_evening TEXT
);
INSERT INTO push_new (user_id, endpoint, enabled, tz, morning, evening, last_morning, last_evening)
  SELECT 'legacy', endpoint, enabled, tz, morning, evening, last_morning, last_evening FROM push;
DROP TABLE push;
ALTER TABLE push_new RENAME TO push;
