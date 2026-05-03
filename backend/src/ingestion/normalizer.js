/**
 * normalizer.js
 *
 * Converts an arbitrary raw client event into the canonical internal format:
 *   { client_id, metric, amount, timestamp, extra_fields }
 *
 * Design decisions:
 *   - Alias tables map many client field names to canonical names.
 *     This lives in one place and is easily extended without touching
 *     ingestion or storage code.
 *   - Unknown fields are preserved in `extra_fields` (JSON blob) so
 *     future schema evolution doesn't lose data.
 *   - Parsing is lenient by default: missing optional fields produce
 *     null, not an error. Only `source` and `payload` are required.
 *   - Date parsing tries multiple common formats. If none match the
 *     field is stored as null rather than crashing.
 *   - Amount coercion strips common non-numeric characters (commas,
 *     currency symbols, whitespace) before parsing.
 */

// ---------------------------------------------------------------------------
// Field alias configuration
// Add new aliases here when a client uses a non-standard field name.
// ---------------------------------------------------------------------------
const FIELD_ALIASES = {
  metric: [
    'metric', 'metric_name', 'name', 'event_type',
    'type', 'key', 'event_name', 'category',
  ],
  amount: [
    'amount', 'value', 'count', 'total', 'qty',
    'quantity', 'num', 'number', 'score', 'price',
  ],
  timestamp: [
    'timestamp', 'time', 'date', 'event_time',
    'created_at', 'ts', 'event_date', 'occurred_at',
  ],
};

// Flat set of all aliases for identifying "extra" (unknown) fields
const ALL_KNOWN_ALIASES = new Set(Object.values(FIELD_ALIASES).flat());

// ---------------------------------------------------------------------------
// Type coercers
// ---------------------------------------------------------------------------

/**
 * Tries to parse a date string in various formats.
 * Returns an ISO-8601 string or null.
 */
function coerceTimestamp(raw) {
  if (raw == null || raw === '') return null;

  const s = String(raw).trim();

  // Attempt 1: native Date parse (handles ISO, RFC 2822, etc.)
  const d1 = new Date(s);
  if (!isNaN(d1.getTime())) return d1.toISOString();

  // Attempt 2: slash-separated dates  "2024/01/15" → "2024-01-15"
  const slashFixed = s.replace(/^(\d{4})\/(\d{2})\/(\d{2})(.*)$/, '$1-$2-$3$4');
  const d2 = new Date(slashFixed);
  if (!isNaN(d2.getTime())) return d2.toISOString();

  // Attempt 3: DD-MM-YYYY or DD/MM/YYYY (European format)
  const euroMatch = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (euroMatch) {
    const d3 = new Date(`${euroMatch[3]}-${euroMatch[2]}-${euroMatch[1]}`);
    if (!isNaN(d3.getTime())) return d3.toISOString();
  }

  // Attempt 4: Unix epoch (number as string)
  const epoch = Number(s);
  if (!isNaN(epoch) && epoch > 0) {
    // Heuristic: if > 1e10 treat as milliseconds, else seconds
    const ms = epoch > 1e10 ? epoch : epoch * 1000;
    const d4 = new Date(ms);
    if (!isNaN(d4.getTime())) return d4.toISOString();
  }

  return null; // unrecognised — store null, don't crash
}

/**
 * Coerces a value to a finite number, stripping common formatting chars.
 * Returns null if unparseable.
 */
function coerceAmount(raw) {
  if (raw == null || raw === '') return null;
  const cleaned = String(raw).replace(/[$,€£¥\s_]/g, '');
  const n = parseFloat(cleaned);
  return isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Field resolution
// ---------------------------------------------------------------------------

/**
 * Finds the first matching alias in `payload` and returns [canonicalKey, value].
 * Returns [canonicalKey, undefined] if none found.
 */
function resolveField(payload, canonicalKey) {
  for (const alias of FIELD_ALIASES[canonicalKey]) {
    if (Object.prototype.hasOwnProperty.call(payload, alias)) {
      return payload[alias];
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Normalises a raw event into the canonical format.
 *
 * @param {object} rawEvent         — { source, payload, ...rest }
 * @param {boolean} simulateFailure — if true, throws to test failure paths
 * @returns {{ client_id, metric, amount, timestamp, extra_fields }}
 * @throws {Error} for missing required fields or simulated failures
 */
function normalize(rawEvent, simulateFailure = false) {
  if (simulateFailure) {
    throw new Error('[Simulated] Database write failure triggered by client');
  }

  const { source, payload } = rawEvent;

  // --- Required field validation ---
  if (!source || typeof source !== 'string' || !source.trim()) {
    throw new Error('Validation failed: "source" is required and must be a non-empty string');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Validation failed: "payload" is required and must be an object');
  }

  // --- Canonical field extraction ---
  const rawMetric    = resolveField(payload, 'metric');
  const rawAmount    = resolveField(payload, 'amount');
  const rawTimestamp = resolveField(payload, 'timestamp');

  // --- Collect unknown / extra fields ---
  const extra = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!ALL_KNOWN_ALIASES.has(k)) {
      extra[k] = v;
    }
  }

  return {
    client_id:    source.trim(),
    metric:       rawMetric    != null ? String(rawMetric).trim() : null,
    amount:       coerceAmount(rawAmount),
    timestamp:    coerceTimestamp(rawTimestamp),
    extra_fields: Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
  };
}

module.exports = { normalize, FIELD_ALIASES };
