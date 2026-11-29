CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('superadmin','festadmin')),
  key_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by_username TEXT,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  owner TEXT REFERENCES admins(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','verified','rejected','needs_changes')),
  revision INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL CHECK (json_valid(data))
);
CREATE INDEX IF NOT EXISTS events_status ON events(status);
CREATE INDEX IF NOT EXISTS events_owner ON events(owner);
CREATE TABLE IF NOT EXISTS closures (
  id TEXT PRIMARY KEY,
  closed INTEGER NOT NULL CHECK (closed IN (0,1))
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  is_poster INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS media_event ON media(event_id);
CREATE TABLE IF NOT EXISTS menus (
  venue_id TEXT NOT NULL,
  date TEXT NOT NULL,
  media_id TEXT NOT NULL REFERENCES media(id),
  data TEXT NOT NULL CHECK (json_valid(data)),
  PRIMARY KEY (venue_id, date)
);
CREATE INDEX IF NOT EXISTS upcoming_menus ON menus(date);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  data TEXT NOT NULL CHECK (json_valid(data))
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS request_limits (
  key TEXT PRIMARY KEY,
  reset_at INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS request_limits_expiry ON request_limits(reset_at);
CREATE TABLE IF NOT EXISTS analytics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  event_type TEXT NOT NULL,
  dimension TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  UNIQUE (day, event_type, dimension)
);
CREATE INDEX IF NOT EXISTS analytics_days ON analytics(day);

CREATE TABLE IF NOT EXISTS snapshot_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  version INTEGER NOT NULL
);
INSERT OR IGNORE INTO snapshot_state VALUES (1, unixepoch() * 1000);
CREATE TRIGGER IF NOT EXISTS event_insert AFTER INSERT ON events BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS event_update AFTER UPDATE ON events BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS event_delete AFTER DELETE ON events BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS closure_insert AFTER INSERT ON closures BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS closure_update AFTER UPDATE ON closures BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS menu_insert AFTER INSERT ON menus BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS menu_update AFTER UPDATE ON menus BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS menu_delete AFTER DELETE ON menus BEGIN
  UPDATE snapshot_state SET version=max(version+1, unixepoch()*1000);
END;
