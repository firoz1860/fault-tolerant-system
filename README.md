# Fault-Tolerant Data Processing System

A production-grade event ingestion, normalisation, and aggregation service built with Node.js + SQLite + vanilla JS.

---

## Quick Start

```bash
cd backend
npm install
npm start
# → http://localhost:3000
```

---

![alt text](image.png)
![alt text](image-1.png)
![alt text](image-2.png)

## Folder Structure

```
fault-tolerant-system/
├── backend/
│   ├── src/
│   │   ├── db/
│   │   │   └── database.js        # SQLite setup, schema, indices
│   │   ├── ingestion/
│   │   │   ├── normalizer.js      # Field alias mapping, type coercion
│   │   │   └── deduplicator.js    # SHA-256 fingerprint generation
│   │   ├── api/
│   │   │   ├── ingest.js          # POST /api/events
│   │   │   └── query.js           # GET aggregations, events, stats
│   │   └── server.js              # Express entry point
│   ├── data/                      # SQLite database file (auto-created)
│   └── package.json
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── app.js
└── README.md
```

---

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/events` | Ingest a raw event |
| `GET` | `/api/aggregations` | Totals/counts grouped by client |
| `GET` | `/api/query/events` | Paginated normalised events |
| `GET` | `/api/query/failed` | Failed/rejected events |
| `GET` | `/api/query/clients` | Distinct client IDs |
| `GET` | `/api/query/stats` | System-level counts |
| `GET` | `/api/health` | Health check |

**Simulate failure:** add header `X-Simulate-Failure: true` to any `POST /api/events` request.

**Filters:** `?client_id=`, `?from=`, `?to=`, `?limit=`, `?offset=`

---

## Required Questions

### What assumptions did you make?

1. **Fingerprint uniqueness is content-based.** Since clients provide no reliable unique ID, I hash the full canonical form of `{ source, payload }` with SHA-256. This means two semantically identical events from the same source are treated as the same event — an acceptable trade-off given the spec's constraints.

2. **`source` and `payload` are required.** All other fields (metric, amount, timestamp) are optional. The system stores `null` for missing fields rather than rejecting the event.

3. **Timestamps are best-effort.** The normaliser tries six different parsing strategies (ISO, slashes, European DD/MM/YYYY, Unix epoch) and stores `null` if none match. Aggregations still work; timestamp-based filters simply exclude rows with `null`.

4. **"Extra" unknown fields are preserved.** Any payload field not in the canonical alias table is stored as a JSON blob in `extra_fields`. This ensures forward compatibility when clients add new fields without notice.

5. **Amounts can be dirty strings.** Currency symbols, commas, and whitespace are stripped before numeric parsing. `"$1,250.50"` → `1250.5`.

6. **A single-process SQLite deployment is acceptable.** The spec explicitly excludes Docker and microservices. SQLite in WAL mode handles concurrent reads well and its ACID transactions make the failure-handling story simple and correct.

7. **No authentication.** As instructed.

---

### How does your system prevent double counting?

**Three-layer defence:**

```
Request A (first attempt)         Request A (retry after crash)
─────────────────────────         ──────────────────────────────
1. Hash payload → fp_abc          1. Hash payload → fp_abc  (same)
2. BEGIN TRANSACTION               2. BEGIN TRANSACTION
3. INSERT OR IGNORE                3. INSERT OR IGNORE
   event_fingerprints(fp_abc)         event_fingerprints(fp_abc)
   → changes = 1 ✓                    → changes = 0 ✗ DUPLICATE
4. INSERT raw_events               4. Return { status: "duplicate" }
5. INSERT normalized_events           → 200 OK, no DB writes
6. COMMIT
```

**Key mechanisms:**

- **Deterministic fingerprint** — `SHA-256(JSON.stringify({ source, sorted(payload) }))`. Sorting object keys ensures field ordering differences don't produce different hashes.
- **`INSERT OR IGNORE` + `UNIQUE` constraint** on `event_fingerprints.fingerprint` — the database enforces uniqueness atomically. No race condition is possible because the check and claim happen in a single statement inside a transaction.
- **SQLite serialised transactions** — SQLite's default locking model means only one write transaction runs at a time; two concurrent retries can't both "win" the fingerprint race.
- **All three inserts in one transaction** — fingerprint, raw log, and normalised row are written atomically. If the transaction rolls back (crash between writes), the fingerprint was never committed, so the retry successfully re-claims it.

---

### What happens if the database fails mid-request?

The pipeline is designed so that any DB failure leaves the system in a consistent state that tolerates retry:

```
Step 1  Generate fingerprint          ← pure computation, no I/O
Step 2  Validate & normalise          ← pure computation, no I/O
Step 3  BEGIN TRANSACTION
  3a    INSERT fingerprint
  3b    INSERT raw_events
  3c    INSERT normalized_events
        COMMIT  ← all-or-nothing
```

**Scenario: crash between 3a and 3c**

SQLite rolls back the entire transaction automatically. The fingerprint row was never committed, so it does not exist in `event_fingerprints`. When the client retries:
- Steps 1–2 produce the same fingerprint and same normalised data.
- Step 3a inserts the fingerprint successfully (changes = 1).
- Steps 3b–3c complete normally.
- The event is processed **exactly once**.

**Scenario: crash after COMMIT, before HTTP response**

The event is fully written. When the client retries:
- Step 3a finds the fingerprint already present (changes = 0).
- The handler returns `200 { status: "duplicate" }`.
- No data is written again.

**Scenario: normalisation failure (validation error)**

The failure is stored in `failed_events` for observability, a `422` is returned, and no fingerprint is written. The client can fix their payload and resubmit — it will be treated as a new event.

**What we DON'T do:** we do not rely on client-provided event IDs, timestamps, or sequence numbers at any point in the failure-handling logic.

---

### What would break first at scale?

**In order of expected failure:**

1. **SQLite write throughput** (~1,000 writes/sec ceiling on a single machine). SQLite serialises all writes; at high ingest rates, write transactions queue up. Fix: swap SQLite for PostgreSQL with connection pooling. The schema, queries, and transaction logic are all portable.

2. **In-process fingerprint deduplication under horizontal scaling.** If multiple Node.js processes run behind a load balancer, each process has its own SQLite file — fingerprints checked in process A don't exist in process B. Fix: move to a shared database (PostgreSQL) or use Redis `SET NX` for the fingerprint lock before hitting the DB.

3. **Synchronous normalisation blocking the event loop.** The normaliser is CPU-bound and runs synchronously. At high volume with complex coercion logic, it delays other requests. Fix: offload to a worker thread pool or a message queue (e.g. Redis Streams → worker processes).

4. **`failed_events` table growing unbounded.** Currently has no retention policy. Fix: add a TTL-based cleanup job or partition by month.

5. **`extra_fields` JSON blobs making aggregation queries slow.** If clients start sending large payloads in unknown fields, table rows grow and scans become expensive. Fix: consider a separate key-value store for arbitrary metadata.

---

## Optional Extension: Schema Evolution

> "Schemas and formats may evolve over time. Old data must remain queryable."

**Current design already supports this:**

- `extra_fields` (JSON blob) preserves any unknown fields from any historical payload — they're never discarded.
- `raw_events` stores the complete original payload as a string, enabling full replay.
- The alias table in `normalizer.js` is additive — adding new aliases never breaks existing data.

**For more formal evolution:** add a `schema_version` column to `normalized_events`, populated from a version field in the payload (or defaulting to `"v1"`). Queries can then be version-aware, and a background migration job can backfill old rows when the canonical schema changes.

---

## Design Principles

- **Separation of concerns:** ingestion, normalisation, deduplication, and querying are in separate modules with clear interfaces.
- **Configurable, not hardcoded:** field aliases live in one table in `normalizer.js`, not scattered across the codebase.
- **Lenient input, strict storage:** accept wide input, coerce gracefully, store canonical types.
- **Observability:** every rejected and failed event is persisted with its error message for debugging.
- **No over-engineering:** no Docker, no queues, no auth, no microservices — just a clean, correct implementation that's easy to reason about.
