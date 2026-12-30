CREATE TABLE IF NOT EXISTS restaurants (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, username TEXT NOT NULL, name TEXT, role TEXT, pin_hash TEXT, pin_salt TEXT, active INTEGER DEFAULT 1, updated_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS users_uniq ON users(restaurant_id, username);
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, name TEXT, secret TEXT NOT NULL, created_at TEXT, last_seen TEXT, revoked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, restaurant_id TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, payload TEXT, device_id TEXT, updated_at TEXT, op TEXT DEFAULT 'put');
CREATE INDEX IF NOT EXISTS changes_rest ON changes(restaurant_id, seq);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS changes_pay_uniq ON changes(restaurant_id, entity_id) WHERE entity = 'payments';
CREATE TABLE IF NOT EXISTS ai_usage (device_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER DEFAULT 0, PRIMARY KEY (device_id, day));
