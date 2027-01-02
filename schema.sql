CREATE TABLE IF NOT EXISTS registers(id TEXT PRIMARY KEY, title TEXT, subtitle TEXT, uri_base TEXT, languages TEXT, concept_count INTEGER DEFAULT 0, edition TEXT, series TEXT, domain TEXT);
-- uuid_sort (#12 item 6): the natural-sort key of the clause identifier (uuid),
-- computed by src/natural-sort.ts: every numeric run zero-padded so byte order
-- equals clause-aware natural order (1.2 < 1.10, A.7 < A.10). Written by the
-- ingest and backfilled by scripts/migrate-uuid-sort.mjs; the paged listings
-- ORDER BY it.
CREATE TABLE IF NOT EXISTS concepts(register TEXT, uuid TEXT, identifier TEXT, status TEXT, title_eng TEXT, uuid_sort TEXT, PRIMARY KEY(register, uuid));
CREATE INDEX IF NOT EXISTS idx_concepts_reg ON concepts(register, identifier);
CREATE TABLE IF NOT EXISTS designations(register TEXT, uuid TEXT, lang TEXT, designation TEXT, normative_status TEXT, designation_norm TEXT);
-- definitions: one row per (register, uuid, lang), written by the ingest from
-- the concept files. The semantic index embeds designation + definition, so a
-- query matches meaning; this table is the embedding sweep's source.
CREATE TABLE IF NOT EXISTS definitions(register TEXT, uuid TEXT, lang TEXT, definition TEXT);
-- designation_norm (#113 item 3): the diacritic-stripped, lowercased shadow of
-- designation (src/normalize-designation.ts), written by the ingest and
-- backfilled by scripts/migrate-designation-norm.mjs. Search matches
-- `designation LIKE ? OR designation_norm LIKE ?` so ASCII queries hit
-- accented designations ("ampere" → "ampère"). NULL on unmigrated rows: those
-- fall back to the byte-wise arm only.
CREATE INDEX IF NOT EXISTS idx_desig_reg ON designations(register, lang, designation);
CREATE INDEX IF NOT EXISTS idx_desig_uuid ON designations(register, uuid);
CREATE TABLE IF NOT EXISTS relations(register TEXT, subject TEXT, predicate TEXT, object TEXT);
CREATE INDEX IF NOT EXISTS idx_rel_sub ON relations(register, subject);
CREATE INDEX IF NOT EXISTS idx_rel_obj ON relations(register, object);
CREATE TABLE IF NOT EXISTS lineage(register TEXT, from_uuid TEXT, to_uuid TEXT, kind TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS sources(register TEXT, urn TEXT, record TEXT);
CREATE INDEX IF NOT EXISTS idx_sources ON sources(register, urn);
CREATE TABLE IF NOT EXISTS concept_sources(register TEXT, uuid TEXT, urn TEXT, clause TEXT, kind TEXT);
CREATE INDEX IF NOT EXISTS idx_csrc ON concept_sources(register, urn);
-- Idempotency keys: the ingest writes every projection with INSERT OR REPLACE,
-- which only replaces where a unique constraint exists. Without these, every
-- re-ingest appended a full copy (production carried 45,033 designation rows
-- for 15,714 distinct keys). NULLable columns are keyed through COALESCE so
-- NULL clauses cannot evade the key.
CREATE UNIQUE INDEX IF NOT EXISTS idx_desig_uniq ON designations(register, uuid, lang);
CREATE UNIQUE INDEX IF NOT EXISTS idx_def_uniq ON definitions(register, uuid, lang);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rel_uniq ON relations(register, subject, predicate, object);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lineage_uniq ON lineage(register, from_uuid, to_uuid, kind);
CREATE UNIQUE INDEX IF NOT EXISTS idx_csrc_uniq ON concept_sources(register, uuid, urn, COALESCE(clause, ''), COALESCE(kind, ''));
CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_uniq ON sources(register, urn);
-- #48 recognized entities + verifiable credentials (design note §2-§5).
-- Attestations are stored verbatim (the signed document), never re-modeled.
CREATE TABLE IF NOT EXISTS entity_names(register TEXT, uuid TEXT, name TEXT, kind TEXT, identifier TEXT, country TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_names_uniq ON entity_names(register, uuid);
CREATE TABLE IF NOT EXISTS attestations(register TEXT, uuid TEXT, id TEXT, credential TEXT, proof_suite TEXT, valid_from TEXT, valid_to TEXT, status_list TEXT, source_note TEXT, recorded_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attestations_uniq ON attestations(register, uuid, id);
CREATE INDEX IF NOT EXISTS idx_attestations_item ON attestations(register, uuid);
CREATE TABLE IF NOT EXISTS verification_snapshots(register TEXT, uuid TEXT, checked_at TEXT, summary TEXT, results TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS idx_verification_snapshots_uniq ON verification_snapshots(register, uuid);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS workflow_config(register TEXT PRIMARY KEY, spec TEXT, updated_by TEXT, updated_at TEXT);

CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY, register TEXT, state TEXT, title TEXT,
  payload TEXT, pr_url TEXT, pr_state TEXT, created_by TEXT, created_at TEXT, updated_at TEXT, published_sha TEXT);
CREATE TABLE IF NOT EXISTS proposal_events(proposal_id TEXT, seq INTEGER, state TEXT, actor TEXT,
  at TEXT, note TEXT, PRIMARY KEY(proposal_id, seq));

-- Generic items core (#46): one row per register item regardless of class;
-- the glossary `concepts` table remains the glossary item-class projection.
-- Rows are written by ingest; the data plane (/v1/items) is flag-gated and
-- has no production exposure until tenants need it.
CREATE TABLE IF NOT EXISTS item_classes(id TEXT PRIMARY KEY, label TEXT, enabled INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS items(register TEXT, uuid TEXT, class TEXT, identifier TEXT, status TEXT,
  valid_from TEXT, valid_to TEXT, uuid_sort TEXT, PRIMARY KEY(register, uuid, class));
CREATE INDEX IF NOT EXISTS idx_items_reg ON items(register, class, identifier);

-- ISO 19135:2025 concept version status assignments (#277): one row per
-- (register, uuid, version) — the current four-dimension assignment plus its
-- retained history (validity, publication, redaction, deletion) and temporal
-- applicability (valid_from/valid_to). Written by the ingest from the derived
-- legacy status + concept dates; reads prefer the persisted row and fall back
-- to the derived mapping when no row exists (pre-ingest / pre-migration).
CREATE TABLE IF NOT EXISTS concept_version_statuses(register TEXT, uuid TEXT, version INTEGER,
  validity TEXT, publication TEXT, redaction TEXT, deletion TEXT,
  valid_from TEXT, valid_to TEXT, recorded_at TEXT, PRIMARY KEY(register, uuid, version));
CREATE INDEX IF NOT EXISTS idx_cvs_reg_uuid ON concept_version_statuses(register, uuid);

-- Product webhooks (#215): the outbox. One row per (event, subscriber);
-- the worker's scheduled handler delivers due rows with exponential backoff
-- for up to 24h. Subscriptions + secrets live in the PRODUCT_WEBHOOKS
-- secret, never in the database.
CREATE TABLE IF NOT EXISTS webhook_deliveries(
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  delivered_at TEXT,
  last_status INTEGER,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(next_attempt_at);
