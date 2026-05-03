

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs   = require('fs');

const DB_PATH = path.join(__dirname, '../../data/events.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const _db = new DatabaseSync(DB_PATH);

_db.exec("PRAGMA journal_mode = WAL");
_db.exec("PRAGMA foreign_keys = ON");

_db.exec(`
  CREATE TABLE IF NOT EXISTS event_fingerprints (
    fingerprint TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS raw_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT    NOT NULL,
    source      TEXT    NOT NULL,
    raw_payload TEXT    NOT NULL,
    received_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS normalized_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint  TEXT    NOT NULL UNIQUE,
    client_id    TEXT    NOT NULL,
    metric       TEXT,
    amount       REAL,
    timestamp    TEXT,
    extra_fields TEXT,
    processed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS failed_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT,
    raw_payload TEXT NOT NULL,
    error       TEXT NOT NULL,
    failed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS idx_norm_client    ON normalized_events(client_id);
  CREATE INDEX IF NOT EXISTS idx_norm_timestamp ON normalized_events(timestamp);
  CREATE INDEX IF NOT EXISTS idx_raw_fp         ON raw_events(fingerprint);
`);

function toPlain(val) {
  if (val == null) return val;
  if (Array.isArray(val)) return val.map(toPlain);
  if (typeof val === 'object') return Object.assign({}, val);
  return val;
}

function prepare(sql) {
  const stmt = _db.prepare(sql);
  return {
    run(...params) { return stmt.run(...params); },
    get(...params) { return toPlain(stmt.get(...params)); },
    all(...params) { return toPlain(stmt.all(...params)); },
  };
}

function transaction(fn) {
  return function (...args) {
    _db.exec('BEGIN');
    try {
      const result = fn(...args);
      _db.exec('COMMIT');
      return result;
    } catch (err) {
      _db.exec('ROLLBACK');
      throw err;
    }
  };
}

function exec(sql) { return _db.exec(sql); }

module.exports = { prepare, transaction, exec };
