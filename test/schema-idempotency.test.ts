// Ingest idempotency: the ingest writes every projection table with
// INSERT OR REPLACE, which only replaces where a unique constraint exists.
// Before these keys, each re-ingest appended a full copy (production carried
// 45,033 designation rows for 15,714 distinct keys). This test loads the REAL
// schema.sql into REAL SQLite (node:sqlite — D1's engine family) and replays
// the ingest's exact statement shapes twice: one row must remain per key.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

function freshDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return db;
}

const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

// Statement shapes copied from scripts/ingest.mjs.
const REPLAYS: [string, string][] = [
  ["designations", `INSERT OR REPLACE INTO designations(register, uuid, lang, designation, normative_status, designation_norm) VALUES ('si-units', 'ampere', 'eng', 'ampere', NULL, 'ampere');`],
  ["relations", `INSERT OR REPLACE INTO relations(register, subject, predicate, object) VALUES ('vim-2012', 'https://oimlsmart.github.io/vocab/dataset/vim-2012/concept/4.7', 'supersedes', 'https://oimlsmart.github.io/vocab/dataset/vim-2007/concept/4.7');`],
  ["lineage", `INSERT OR REPLACE INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES ('vim-2012', '4.7', 'vim-2007:4.7', 'supersedes', 'modeled in dataset');`],
  ["concept_sources", `INSERT OR REPLACE INTO concept_sources(register, uuid, urn, clause, kind) VALUES ('vim-2012', '4.7', 'urn:iso:std:iso:iec-guide:99:2007', NULL, NULL);`],
  ["sources", `INSERT OR REPLACE INTO sources(register, urn, record) VALUES ('vim-2012', 'urn:iso:std:iso:iec-guide:99:2007', '{"title":"VIM"}');`],
  ["items", `INSERT OR REPLACE INTO items(register, uuid, class, identifier, status, valid_from, valid_to) VALUES ('si-units', 'ampere', 'unit', 'ampere', 'valid', NULL, NULL);`],
  ["concepts", `INSERT OR REPLACE INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('si-units', 'ampere', 'ampere', 'valid', 'ampere');`],
  ["concept_version_statuses", `INSERT OR REPLACE INTO concept_version_statuses(register, uuid, version, validity, publication, redaction, deletion, valid_from, valid_to, recorded_at) VALUES ('si-units', 'ampere', 1, 'valid', 'current', 'not-redacted', 'not-deleted', NULL, NULL, '2027-01-02T00:00:00.000Z');`],
];

describe("schema idempotency (INSERT OR REPLACE replays)", () => {
  for (const [table, stmt] of REPLAYS) {
    it(`${table}: replaying the ingest statement N times leaves one row`, () => {
      const db = freshDb();
      for (let i = 0; i < 4; i++) db.exec(stmt);
      expect(count(db, table)).toBe(1);
    });
  }

  it("concept_sources: a NULL clause cannot evade the key", () => {
    const db = freshDb();
    const stmt = `INSERT OR REPLACE INTO concept_sources(register, uuid, urn, clause, kind) VALUES ('vim-2012', '4.7', 'urn:x', NULL, NULL);`;
    db.exec(stmt);
    db.exec(stmt);
    expect(count(db, "concept_sources")).toBe(1);
  });

  it("distinct keys still coexist", () => {
    const db = freshDb();
    db.exec(`INSERT OR REPLACE INTO designations(register, uuid, lang, designation, normative_status, designation_norm) VALUES ('si-units', 'ampere', 'eng', 'ampere', NULL, 'ampere');`);
    db.exec(`INSERT OR REPLACE INTO designations(register, uuid, lang, designation, normative_status, designation_norm) VALUES ('si-units', 'ampere', 'fra', 'ampère', NULL, 'ampere');`);
    expect(count(db, "designations")).toBe(2);
  });

  it("REPLACE keeps the latest write, not a stale copy", () => {
    const db = freshDb();
    db.exec(`INSERT OR REPLACE INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES ('r', 'a', 'b', 'supersedes', 'old');`);
    db.exec(`INSERT OR REPLACE INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES ('r', 'a', 'b', 'supersedes', 'modeled in dataset');`);
    const row = db.prepare(`SELECT note FROM lineage`).get() as { note: string };
    expect(row.note).toBe("modeled in dataset");
    expect(count(db, "lineage")).toBe(1);
  });

  // The ingest's coverage statement, verbatim: a ratio over the whole
  // database, so a tenant ingested later is counted — not just this run.
  const COVERAGE = `INSERT OR REPLACE INTO meta(key, value) VALUES ('lineage_coverage', CAST((SELECT COUNT(*) FROM lineage) AS REAL) / MAX((SELECT COUNT(*) FROM concepts), 1));`;
  const coverageOf = (db: DatabaseSync) => (db.prepare(`SELECT value FROM meta WHERE key = 'lineage_coverage'`).get() as { value: string }).value;

  it("lineage_coverage counts every tenant's edges, not the current run's", () => {
    const db = freshDb();
    db.exec(`INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('vim', 'a', 'a', 'valid', NULL), ('vim', 'b', 'b', 'valid', NULL), ('cie', 'c', 'c', 'valid', NULL), ('cie', 'd', 'd', 'valid', NULL);`);
    db.exec(`INSERT INTO lineage VALUES ('vim', 'a', 'x:a', 'supersedes', 'modeled in dataset');`);
    db.exec(COVERAGE);
    expect(Number(coverageOf(db))).toBeCloseTo(0.25);
    // the second tenant's run adds its edges; the same statement now sees both
    db.exec(`INSERT INTO lineage VALUES ('cie', 'c', 'old:c', 'supersedes', 'modeled in dataset'), ('cie', 'd', 'old:d', 'supersedes', 'modeled in dataset');`);
    db.exec(COVERAGE);
    expect(Number(coverageOf(db))).toBeCloseTo(0.75);
  });

  it("lineage_coverage is an honest zero with no edges and never divides by zero", () => {
    const db = freshDb();
    db.exec(COVERAGE);
    expect(coverageOf(db)).toBe("0.0");
  });
});
