-- Each person's own Claude API key, stored encrypted (AES-GCM) with the SETTINGS_KEY secret.
CREATE TABLE IF NOT EXISTS user_keys (
  user_id TEXT PRIMARY KEY,
  key_enc TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
