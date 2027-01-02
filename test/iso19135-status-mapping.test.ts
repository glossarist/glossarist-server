// ISO 19135:2025 four-dimension status and relation-type mapping on the
// served v1 endpoints (#277): legacy single-status values map onto the four
// independent dimensions and predicate values map onto the ISO relation
// type enumerations, without changing the legacy fields.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  ISO19135_RELATION_TYPE_FROM_PREDICATE,
  ISO19135_STATUS_FROM_GLOSSARIST,
  conceptVersionStatusFromStatus,
  iso19135RelationType,
  temporalApplicabilityFromConcept,
} from "../src/iso19135.js";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    let args: unknown[] = [];
    const run = async () => {
      const rows = stmt.all(...(args as never[])) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    return {
      bind: (...a: unknown[]) => { args = a; return { all: async () => ({ results: (await run()).results }), first: async () => (await run()).first, run: async () => run() }; },
      all: async () => ({ results: stmt.all() as Record<string, unknown>[] }),
      first: async () => (stmt.all() as Record<string, unknown>[])[0] ?? null,
      run: async () => ({}),
    };
  }
}

const BASE = "https://vocab.example.org/vocab/dataset/vim-2012/concept";

function makeEnv(): { env: Env; db: SqliteD1 } {
  const db = new SqliteD1();
  db.db.exec(`
    INSERT INTO registers(id, title, uri_base, domain) VALUES ('vim-2012', 'VIM', 'https://vocab.example.org/vocab', 'terminology');
    INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES
      ('vim-2012', '1.1', '1.1', 'valid', NULL),
      ('vim-2012', '1.2', '1.2', 'retired', NULL),
      ('vim-2012', '1.3', '1.3', 'superseded', NULL);
    INSERT INTO designations(register, uuid, lang, designation, normative_status) VALUES ('vim-2012', '1.1', 'eng', 'quantity', 'preferred');
    INSERT INTO relations(register, subject, predicate, object) VALUES
      ('vim-2012', '${BASE}/1.1', 'has_part', '${BASE}/1.2'),
      ('vim-2012', '${BASE}/1.1', 'references', '${BASE}/1.3'),
      ('vim-2012', '${BASE}/1.3', 'has_version', '${BASE}/1.1');
    INSERT INTO item_classes(id, label, enabled) VALUES ('glossary', 'Glossary', 1);
    INSERT INTO items(register, uuid, class, identifier, status, valid_from, valid_to) VALUES
      ('vim-2012', '1.1', 'glossary', '1.1', 'valid', '2020-01-01', '2027-12-31');
  `);
  return { env: { DB: db as unknown as Env["DB"] } as unknown as Env, db };
}

describe("legacy status → ISO 19135:2025 four-dimension mapping", () => {
  it("maps every known glossarist concept status to valid ISO values", () => {
    for (const [status, dims] of Object.entries(ISO19135_STATUS_FROM_GLOSSARIST)) {
      expect(dims.validity, status).toMatch(/^(valid|invalid)$/);
      expect(dims.publication, status).toMatch(/^(current|retired)$/);
      expect(dims.redaction, status).toMatch(/^(redacted|not-redacted)$/);
      expect(dims.deletion, status).toMatch(/^(deleted|not-deleted)$/);
    }
    expect(conceptVersionStatusFromStatus("valid")).toEqual({
      validity: "valid", publication: "current", redaction: "not-redacted", deletion: "not-deleted",
    });
    expect(conceptVersionStatusFromStatus("retired")).toEqual({
      validity: "valid", publication: "retired", redaction: "not-redacted", deletion: "not-deleted",
    });
    expect(conceptVersionStatusFromStatus("superseded")?.validity).toBe("invalid");
  });

  it("normalises case and whitespace/dashes and returns null for unknown or missing values", () => {
    expect(conceptVersionStatusFromStatus("  Valid ")).toEqual(conceptVersionStatusFromStatus("valid"));
    expect(conceptVersionStatusFromStatus("not valid")).toEqual(conceptVersionStatusFromStatus("not_valid"));
    expect(conceptVersionStatusFromStatus("klingon")).toBeNull();
    expect(conceptVersionStatusFromStatus(null)).toBeNull();
    expect(conceptVersionStatusFromStatus(undefined)).toBeNull();
  });
});

describe("relation predicate → ISO 19135:2025 relation type", () => {
  it("maps ISO-equivalent predicates and leaves others unmapped", () => {
    expect(iso19135RelationType("superseded_by")).toEqual({ type: "superseded-by", enumeration: "concept" });
    expect(iso19135RelationType("has_part")).toEqual({ type: "has-part", enumeration: "concept" });
    expect(iso19135RelationType("has_version")).toEqual({ type: "has-version", enumeration: "conceptToConceptVersion" });
    expect(iso19135RelationType("references")).toBeNull();
    expect(iso19135RelationType("klingon")).toBeNull();
    for (const hit of Object.values(ISO19135_RELATION_TYPE_FROM_PREDICATE)) {
      expect(["has-concept", "has-realisation", "has-part", "inherits", "instance-of", "superseded-by", "current-version", "has-version"]).toContain(hit.type);
    }
  });
});

describe("concept date temporal applicability", () => {
  it("derives validFrom/validTo from the concept JSON-LD dates", () => {
    expect(temporalApplicabilityFromConcept({
      "gl:dates": [
        { "gl:dateType": "gloss:date/accepted", "gl:date": "2020-01-01" },
        { "gl:dateType": "retired", "gl:date": "2025-06-30" },
      ],
    })).toEqual({ validFrom: "2020-01-01", validTo: "2025-06-30" });
    expect(temporalApplicabilityFromConcept({ "gl:dateAccepted": "2019-05-01" })).toEqual({ validFrom: "2019-05-01" });
    expect(temporalApplicabilityFromConcept({ "gl:dates": [] })).toEqual({});
    expect(temporalApplicabilityFromConcept({})).toEqual({});
    expect(temporalApplicabilityFromConcept(null)).toEqual({});
  });
});

describe("served endpoints expose the ISO 19135:2025 dimensions", () => {
  it("GET /v1/concepts/{uuid} adds concept_version_status while keeping status", async () => {
    const { env } = makeEnv();
    const res = await dispatch(new Request("https://x/v1/concepts/1.1?register=vim-2012"), env, new URL("https://x/v1/concepts/1.1?register=vim-2012"));
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; concept_version_status: Record<string, string> };
    expect(body.status).toBe("valid");
    expect(body.concept_version_status).toEqual({
      validity: "valid", publication: "current", redaction: "not-redacted", deletion: "not-deleted",
    });

    const retired = await dispatch(new Request("https://x/v1/concepts/1.2?register=vim-2012"), env, new URL("https://x/v1/concepts/1.2?register=vim-2012"));
    const retiredBody = await retired.json() as { concept_version_status: Record<string, string> };
    expect(retiredBody.concept_version_status.publication).toBe("retired");
  });

  it("GET /v1/concepts/{uuid} prefers the persisted concept version status row (highest version wins)", async () => {
    const { env, db } = makeEnv();
    db.db.exec(`
      INSERT INTO concept_version_statuses(register, uuid, version, validity, publication, redaction, deletion, valid_from, valid_to, recorded_at) VALUES
        ('vim-2012', '1.1', 1, 'valid', 'current', 'not-redacted', 'not-deleted', '2019-01-01', NULL, '2026-01-01'),
        ('vim-2012', '1.1', 2, 'invalid', 'retired', 'redacted', 'not-deleted', '2024-01-01', '2025-01-01', '2026-06-01');
    `);
    const res = await dispatch(new Request("https://x/v1/concepts/1.1?register=vim-2012"), env, new URL("https://x/v1/concepts/1.1?register=vim-2012"));
    const body = await res.json() as { status: string; concept_version_status: Record<string, unknown> };
    expect(body.status).toBe("valid");
    expect(body.concept_version_status).toEqual({
      validity: "invalid", publication: "retired", redaction: "redacted", deletion: "not-deleted",
      validFrom: "2024-01-01", validTo: "2025-01-01", version: 2,
    });
  });

  it("GET /v1/concepts/{uuid} returns null dimensions for an unknown status", async () => {
    const { env, db } = makeEnv();
    db.db.exec("INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('vim-2012', '9.9', '9.9', 'mystery', NULL);");
    const res = await dispatch(new Request("https://x/v1/concepts/9.9?register=vim-2012"), env, new URL("https://x/v1/concepts/9.9?register=vim-2012"));
    const body = await res.json() as { status: string; concept_version_status: unknown };
    expect(body.status).toBe("mystery");
    expect(body.concept_version_status).toBeNull();
  });

  it("relation responses annotate ISO relation types where the predicate maps", async () => {
    const { env } = makeEnv();
    const rels = await dispatch(new Request("https://x/v1/concepts/1.1/relations?register=vim-2012&direction=outgoing"), env, new URL("https://x/v1/concepts/1.1/relations?register=vim-2012&direction=outgoing"));
    expect(rels.status).toBe(200);
    const body = await rels.json() as { relations: Array<{ predicate: string; iso19135?: { type: string; enumeration: string } }> };
    const part = body.relations.find((r) => r.predicate === "has_part");
    const ref = body.relations.find((r) => r.predicate === "references");
    expect(part?.iso19135).toEqual({ type: "has-part", enumeration: "concept" });
    expect(ref?.iso19135).toBeUndefined();

    const concept = await dispatch(new Request("https://x/v1/concepts/1.1?register=vim-2012"), env, new URL("https://x/v1/concepts/1.1?register=vim-2012"));
    const conceptBody = await concept.json() as { relations: Array<{ predicate: string; iso19135?: { type: string } }> };
    expect(conceptBody.relations.find((r) => r.predicate === "has_part")?.iso19135?.type).toBe("has-part");
  });

  it("GET /v1/items adds concept_version_status with validFrom/validTo", async () => {
    const { env } = makeEnv();
    const res = await dispatch(new Request("https://x/v1/items?register=vim-2012&class=glossary"), env, new URL("https://x/v1/items?register=vim-2012&class=glossary"));
    expect(res.status).toBe(200);
    const body = await res.json() as { items: Array<{ status: string; concept_version_status: Record<string, string> }> };
    expect(body.items[0]?.status).toBe("valid");
    expect(body.items[0]?.concept_version_status).toEqual({
      validity: "valid", publication: "current", redaction: "not-redacted", deletion: "not-deleted",
      validFrom: "2020-01-01", validTo: "2027-12-31",
    });
  });
});
