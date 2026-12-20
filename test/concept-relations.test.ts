// Relation lookup over the `relations` projection: rows store full concept
// IRIs (…/dataset/<register>/concept/<uuid>); callers address concepts by
// uuid. The queries must match both the IRI suffix and legacy bare-uuid rows,
// without an id like 1.1 matching 1.10.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { conceptRelations } from "../src/concept-relations.js";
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
    INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('vim-2012', '1.1', '1.1', 'valid', NULL);
    INSERT INTO relations(register, subject, predicate, object) VALUES
      ('vim-2012', '${BASE}/1.1', 'references', '${BASE}/1.9'),
      ('vim-2012', '${BASE}/2.6', 'broader_generic', '${BASE}/1.1'),
      ('vim-2012', '1.1', 'legacy_bare', '1.9'),
      ('vim-2012', '${BASE}/1.10', 'references', '${BASE}/1.11'),
      ('other-reg', '${BASE}/1.1', 'references', '${BASE}/1.9');
  `);
  return { env: { DB: db as unknown as Env["DB"] } as unknown as Env, db };
}

describe("concept relations matched by IRI suffix", () => {
  it("outgoing / incoming / either select only the addressed concept", async () => {
    const { env } = makeEnv();
    const outgoing = await conceptRelations(env, "vim-2012", "1.1", "outgoing");
    expect(outgoing.map((r) => r.predicate).sort()).toEqual(["legacy_bare", "references"]);
    const incoming = await conceptRelations(env, "vim-2012", "1.1", "incoming");
    expect(incoming.map((r) => r.predicate)).toEqual(["broader_generic"]);
    const either = await conceptRelations(env, "vim-2012", "1.1", "either");
    expect(either).toHaveLength(3);
  });

  it("does not match a longer identifier (1.1 vs 1.10)", async () => {
    const { env } = makeEnv();
    const rows = await conceptRelations(env, "vim-2012", "1.10", "either");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subject).toBe(`${BASE}/1.10`);
  });

  it("escapes LIKE wildcards in identifiers", async () => {
    const { env, db } = makeEnv();
    db.db.exec(`INSERT INTO relations(register, subject, predicate, object) VALUES ('vim-2012', '${BASE}/1x1', 'wrong', '${BASE}/1x2');`);
    const rows = await conceptRelations(env, "vim-2012", "1_1", "either");
    expect(rows).toEqual([]);
  });

  it("the /relations route and concept entry return the matched rows", async () => {
    const { env } = makeEnv();
    const rels = await dispatch(new Request("https://x/v1/concepts/1.1/relations?register=vim-2012&direction=outgoing"), env, new URL("https://x/v1/concepts/1.1/relations?register=vim-2012&direction=outgoing"));
    expect(rels.status).toBe(200);
    const relBody = await rels.json() as { relations: { predicate: string }[] };
    expect(relBody.relations.map((r) => r.predicate).sort()).toEqual(["legacy_bare", "references"]);

    const concept = await dispatch(new Request("https://x/v1/concepts/1.1?register=vim-2012"), env, new URL("https://x/v1/concepts/1.1?register=vim-2012"));
    expect(concept.status).toBe(200);
    const conceptBody = await concept.json() as { relations: unknown[] };
    expect(conceptBody.relations).toHaveLength(3);
  });
});
