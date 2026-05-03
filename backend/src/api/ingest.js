/**
 * api/ingest.js
 *
 * POST /api/events
 *
 * Ingestion pipeline (per request):
 *
 *   1. Generate fingerprint from raw payload (before any DB touch)
 *   2. Validate & normalise (throws → stored in failed_events, 422 returned)
 *   3. Open a SQLite transaction:
 *        a. INSERT OR IGNORE fingerprint → if 0 changes, it's a duplicate
 *        b. INSERT raw_events  (append-only log)
 *        c. INSERT normalized_events
 *        d. COMMIT
 *   4. If the transaction throws, SQLite rolls back atomically.
 *      The client receives a 500 and can safely retry — the next
 *      attempt will try to re-insert the fingerprint and succeed.
 *
 * Idempotency guarantee:
 *   The fingerprint UNIQUE constraint + INSERT OR IGNORE makes the
 *   fingerprint check and insertion atomic within the transaction.
 *   A retry after a partial failure (e.g. step 3b crashed) will:
 *     - Re-generate the same fingerprint
 *     - Find it already in event_fingerprints (changes = 0)
 *     - Return 200 duplicate — preventing double counting.
 *
 * Simulate failure:
 *   Send header  X-Simulate-Failure: true  to trigger a deliberate
 *   error after validation, simulating a DB crash mid-request.
 */

const express   = require('express');
const router    = express.Router();
const db        = require('../db/database');
const { normalize }           = require('../ingestion/normalizer');
const { generateFingerprint } = require('../ingestion/deduplicator');

// ---------------------------------------------------------------------------
// Prepared statements (compiled once, reused efficiently)
// ---------------------------------------------------------------------------
const stmts = {
  insertFingerprint: db.prepare(
    `INSERT OR IGNORE INTO event_fingerprints (fingerprint) VALUES (?)`
  ),
  insertRaw: db.prepare(
    `INSERT INTO raw_events (fingerprint, source, raw_payload) VALUES (?, ?, ?)`
  ),
  insertNormalized: db.prepare(
    `INSERT OR IGNORE INTO normalized_events
       (fingerprint, client_id, metric, amount, timestamp, extra_fields)
     VALUES (?, ?, ?, ?, ?, ?)`
  ),
  insertFailed: db.prepare(
    `INSERT INTO failed_events (source, raw_payload, error) VALUES (?, ?, ?)`
  ),
};

// ---------------------------------------------------------------------------
// Atomic transaction function
// Returns { duplicate: true } or { duplicate: false, fingerprint }
// ---------------------------------------------------------------------------
const processEventTx = db.transaction((rawEvent, fingerprint, norm) => {
  // Step A — claim the fingerprint slot
  const fpResult = stmts.insertFingerprint.run(fingerprint);
  if (fpResult.changes === 0) {
    return { duplicate: true }; // already processed — safe to return 200
  }

  // Step B — persist raw payload (immutable log)
  stmts.insertRaw.run(fingerprint, rawEvent.source, JSON.stringify(rawEvent));

  // Step C — persist normalised event
  stmts.insertNormalized.run(
    fingerprint,
    norm.client_id,
    norm.metric,
    norm.amount,
    norm.timestamp,
    norm.extra_fields,
  );

  return { duplicate: false, fingerprint };
});

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------
router.post('/', (req, res) => {
  const rawEvent       = req.body;
  const simulateFailure = req.headers['x-simulate-failure'] === 'true';

  // --- Step 1: generate fingerprint (pure, no I/O) ---
  let fingerprint;
  try {
    fingerprint = generateFingerprint(rawEvent);
  } catch (err) {
    return res.status(400).json({ status: 'error', message: 'Could not fingerprint event: ' + err.message });
  }

  // --- Step 2: validate & normalise ---
  let norm;
  try {
    norm = normalize(rawEvent, simulateFailure);
  } catch (normErr) {
    // Store rejection for observability; not a system error
    try {
      stmts.insertFailed.run(
        rawEvent?.source ?? 'unknown',
        JSON.stringify(rawEvent ?? {}),
        normErr.message,
      );
    } catch (_) { /* best-effort */ }

    return res.status(422).json({
      status:  'rejected',
      reason:  normErr.message,
      fingerprint,
    });
  }

  // --- Step 3: atomic transaction ---
  try {
    const result = processEventTx(rawEvent, fingerprint, norm);

    if (result.duplicate) {
      return res.status(200).json({
        status:      'duplicate',
        message:     'Event already processed — safe to ignore (idempotent response)',
        fingerprint,
      });
    }

    return res.status(201).json({
      status:      'accepted',
      fingerprint,
      normalized:  norm,
    });

  } catch (dbErr) {
    // Transaction rolled back by SQLite; client should retry
    try {
      stmts.insertFailed.run(
        rawEvent?.source ?? 'unknown',
        JSON.stringify(rawEvent ?? {}),
        'DB error: ' + dbErr.message,
      );
    } catch (_) { /* best-effort */ }

    return res.status(500).json({
      status:  'error',
      message: 'Transient failure — please retry. The event has not been processed.',
      detail:  dbErr.message,
    });
  }
});

module.exports = router;
