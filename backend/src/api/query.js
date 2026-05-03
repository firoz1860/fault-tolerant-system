
const express = require('express');
const router  = express.Router();
const db      = require('../db/database');


function buildFilter(query) {
  const { client_id, from, to } = query;
  const conditions = [];
  const params     = [];

  if (client_id) {
    conditions.push('client_id = ?');
    params.push(client_id);
  }
  if (from) {
    const d = new Date(from);
    if (!isNaN(d)) { conditions.push('timestamp >= ?'); params.push(d.toISOString()); }
  }
  if (to) {
    const d = new Date(to);
    if (!isNaN(d)) { conditions.push('timestamp <= ?'); params.push(d.toISOString()); }
  }

  return {
    where:  conditions.length ? 'WHERE ' + conditions.join(' AND ') : '',
    params,
  };
}

function clampLimit(raw, defaultVal = 100, max = 500) {
  const n = parseInt(raw, 10);
  if (isNaN(n) || n < 1) return defaultVal;
  return Math.min(n, max);
}


router.get('/aggregations', (req, res) => {
  try {
    const { where, params } = buildFilter(req.query);

    const byClient = db.prepare(`
      SELECT
        client_id,
        COUNT(*)             AS event_count,
        SUM(amount)          AS total_amount,
        AVG(amount)          AS avg_amount,
        MIN(amount)          AS min_amount,
        MAX(amount)          AS max_amount,
        MIN(timestamp)       AS earliest_event,
        MAX(timestamp)       AS latest_event,
        MAX(processed_at)    AS last_seen
      FROM normalized_events
      ${where}
      GROUP BY client_id
      ORDER BY event_count DESC
    `).all(...params);

    const overall = db.prepare(`
      SELECT
        COUNT(*)                  AS total_events,
        COUNT(DISTINCT client_id) AS unique_clients,
        SUM(amount)               AS total_amount,
        AVG(amount)               AS avg_amount
      FROM normalized_events
      ${where}
    `).get(...params);

    res.json({ overall, by_client: byClient });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.get('/events', (req, res) => {
  try {
    const { where, params } = buildFilter(req.query);
    const limit  = clampLimit(req.query.limit);
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

    const events = db.prepare(`
      SELECT
        n.id,
        n.fingerprint,
        n.client_id,
        n.metric,
        n.amount,
        n.timestamp,
        n.extra_fields,
        n.processed_at,
        r.raw_payload
      FROM normalized_events n
      JOIN raw_events r ON r.fingerprint = n.fingerprint
      ${where}
      ORDER BY n.processed_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const total = db.prepare(`
      SELECT COUNT(*) AS cnt FROM normalized_events ${where}
    `).get(...params).cnt;

    res.json({ events, total, limit, offset });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.get('/failed', (req, res) => {
  try {
    const limit  = clampLimit(req.query.limit);
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

    const events = db.prepare(`
      SELECT * FROM failed_events
      ORDER BY failed_at DESC
      LIMIT ? OFFSET ?
    `).all(limit, offset);

    const total = db.prepare(`SELECT COUNT(*) AS cnt FROM failed_events`).get().cnt;

    res.json({ events, total, limit, offset });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.get('/clients', (_req, res) => {
  try {
    const rows = db.prepare(
      `SELECT DISTINCT client_id FROM normalized_events ORDER BY client_id`
    ).all();
    res.json({ clients: rows.map(r => r.client_id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.get('/stats', (_req, res) => {
  try {
    const processed = db.prepare(`SELECT COUNT(*) AS cnt FROM normalized_events`).get().cnt;
    const failed    = db.prepare(`SELECT COUNT(*) AS cnt FROM failed_events`).get().cnt;
    const clients   = db.prepare(`SELECT COUNT(DISTINCT client_id) AS cnt FROM normalized_events`).get().cnt;
    const dupes     = db.prepare(`
      SELECT COUNT(*) AS cnt FROM event_fingerprints fp
      WHERE NOT EXISTS (SELECT 1 FROM normalized_events n WHERE n.fingerprint = fp.fingerprint)
        AND NOT EXISTS (SELECT 1 FROM failed_events f WHERE f.raw_payload LIKE '%' || fp.fingerprint || '%')
    `).get().cnt;

    res.json({ processed, failed, clients, duplicates_blocked: dupes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
