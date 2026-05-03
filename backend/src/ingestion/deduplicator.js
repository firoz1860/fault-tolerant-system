/**
 * deduplicator.js
 *
 * Generates a deterministic SHA-256 fingerprint from a raw event.
 *
 * Design decisions:
 *   - Object keys are sorted before hashing so field ordering doesn't
 *     produce different fingerprints for the same logical event.
 *   - The hash covers both `source` and `payload` so events from
 *     different sources with identical payloads are NOT deduplicated.
 *   - We deliberately exclude request-level metadata (IP, headers,
 *     ingest time) to ensure retries always produce the same hash.
 *
 * Limitation: two genuinely distinct events with identical content
 * from the same source will be treated as duplicates. Acceptable
 * given no reliable unique ID is provided by clients.
 */

const crypto = require('crypto');

/**
 * Recursively sorts object keys so JSON.stringify is stable.
 */
function deepSort(value) {
  if (Array.isArray(value)) return value.map(deepSort);
  if (value !== null && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((acc, k) => { acc[k] = deepSort(value[k]); return acc; }, {});
  }
  return value;
}

/**
 * Returns a hex SHA-256 fingerprint for the given raw event.
 * @param {object} rawEvent  — the original client payload (source + payload)
 * @returns {string}
 */
function generateFingerprint(rawEvent) {
  const canonical = JSON.stringify(deepSort({
    source:  rawEvent.source  ?? null,
    payload: rawEvent.payload ?? {},
  }));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

module.exports = { generateFingerprint };
