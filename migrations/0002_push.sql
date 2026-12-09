-- Reminder settings and the phone's push address. One row: this is a one-person app.
CREATE TABLE IF NOT EXISTS push (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  tz TEXT NOT NULL DEFAULT 'Africa/Lusaka',
  morning TEXT NOT NULL DEFAULT '07:00',
  evening TEXT,
  last_morning TEXT,
  last_evening TEXT
);
