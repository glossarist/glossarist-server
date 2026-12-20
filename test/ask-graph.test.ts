// GraphRAG for /v1/ask (#216): one hop of the concept graph (typed relations,
// edition lineage, hyperedge members) joins the answer context and citations;
// `graph=off` is the A/B control against the flat RAG.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import { hyperedgeMemberIds } from "../src/ask-graph.js";
import type { Env } from "../src/types.js";

const VEC = new Array(1024).fill(0.1);
const BASE = "https://vocab.example.org/vocab/dataset/si-units/concept";

class MemAI {
  prompts: string[] = [];
  async run(_model: string, opts: { text?: string[]; messages?: { role: string; content: string }[] }) {
    if (opts.text) return { data: opts.text.map(() => VEC) };
    this.prompts.push(opts.messages!.map((m) => m.content).join("\n"));
    return { response: "Grounded answer [si-units ampere]." };
  }
}

class MemVectorize {
  async query() {
    return { matches: [{ id: "si-units:ampere:eng", score: 0.91, metadata: { register: "si-units", uuid: "ampere", lang: "eng", designation: "ampere", identifier: "ampere", status: "valid" } }] };
  }
}

class MemBucket {
  store = new Map<string, string>();
  async get(key: string) { return this.store.has(key) ? { text: async () => this.store.get(key)! } : null; }
}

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

function makeEnv(): { env: Env; ai: MemAI; db: SqliteD1 } {
  const db = new SqliteD1();
  db.db.exec(`
    INSERT INTO registers(id, title, uri_base) VALUES ('si-units', 'SI units', 'https://si.example');
    INSERT INTO meta(key, value) VALUES ('build_id', 'b1');
    INSERT INTO concepts(register, uuid, identifier, status) VALUES
      ('si-units', 'ampere', 'ampere', 'valid'),
      ('si-units', 'current', 'current', 'valid'),
      ('si-units', 'part', 'part', 'valid'),
      ('vim-2007', '1.1', '1.1', 'valid');
    INSERT INTO designations(register, uuid, lang, designation) VALUES
      ('si-units', 'ampere', 'eng', 'ampere'),
      ('si-units', 'current', 'eng', 'electric current'),
      ('si-units', 'part', 'eng', 'subpart'),
      ('vim-2007', '1.1', 'eng', 'quantity');
    INSERT INTO definitions(register, uuid, lang, definition) VALUES
      ('si-units', 'current', 'eng', 'electric current definition here'),
      ('si-units', 'part', 'eng', 'part definition here'),
      ('vim-2007', '1.1', 'eng', 'historical quantity definition here');
    INSERT INTO relations(register, subject, predicate, object) VALUES
      ('si-units', '${BASE}/ampere', 'references', '${BASE}/current'),
      ('si-units', '${BASE}/ampere', 'section', 'https://vocab.example.org/section/1');
    INSERT INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES
      ('si-units', 'ampere', 'vim-2007:1.1', 'supersedes', 'modeled in dataset');
  `);
  // The concept doc carries the hyperedge member list and the hit's definition.
  const doc = {
    "gl:identifier": "ampere",
    "gl:localizedConcept": { eng: { "gl:definition": [{ "gl:content": "SI unit of electric current, symbol A." }] } },
    "gl:partitiveRelations": [{ "@type": "gl:PartitiveRelation", "gl:hasPartitive": [{ "gl:ref": { "gl:id": "part" } }] }],
  };
  const bucket = new MemBucket();
  bucket.store.set("builds/b1/site/vocab/data/si-units/concepts/ampere.json", JSON.stringify(doc));
  const ai = new MemAI();
  const env = {
    DB: db as unknown as Env["DB"], AI: ai as unknown as Env["AI"], VECTORIZE: new MemVectorize() as unknown as Env["VECTORIZE"],
    ARTIFACTS: bucket as unknown as Env["ARTIFACTS"], ASK_ENABLED: "true", SITE_MOUNTS: "vocab", BROWSER_MOUNT: "vocab",
  } as unknown as Env;
  return { env, ai, db };
}

const ask = (env: Env, qs: string) =>
  dispatch(new Request(`https://local/v1/ask${qs}`), env, new URL(`https://local/v1/ask${qs}`));

describe("GraphRAG over the concept graph (#216)", () => {
  it("joins typed relations, lineage and hyperedge members into the answer context and citations", async () => {
    const { env, ai } = makeEnv();
    const res = await ask(env, "?q=What+is+the+ampere%3F&mode=answer");
    expect(res.status).toBe(200);
    const body = await res.json() as { citations: { register: string; uuid: string; score: number | null; via?: { predicate: string }; definition?: string }[] };
    expect(body.citations).toHaveLength(4);
    const current = body.citations.find((c) => c.uuid === "current");
    expect(current?.via?.predicate).toBe("references");
    expect(current?.definition).toBe("electric current definition here");
    expect(body.citations.find((c) => c.uuid === "1.1")?.via?.predicate).toBe("supersedes");
    expect(body.citations.find((c) => c.uuid === "part")?.via?.predicate).toBe("partitive");
    // the model saw all three graph-grounded entries
    expect(ai.prompts[0]).toContain("[si-units current] electric current (eng) — electric current definition here (via references from [si-units ampere])");
    expect(ai.prompts[0]).toContain("[vim-2007 1.1] quantity (eng) — historical quantity definition here (via supersedes from [si-units ampere])");
    expect(ai.prompts[0]).toContain("[si-units part] subpart (eng) — part definition here (via partitive from [si-units ampere])");
  });

  it("graph=off is the flat-RAG A/B control", async () => {
    const { env, ai } = makeEnv();
    const res = await ask(env, "?q=What+is+the+ampere%3F&mode=answer&graph=off");
    expect(res.status).toBe(200);
    const body = await res.json() as { citations: unknown[] };
    expect(body.citations).toHaveLength(1);
    expect(ai.prompts[0]).not.toContain("electric current definition here");
    expect(ai.prompts[0]).not.toContain("historical quantity definition here");
  });

  it("retrieval-only mode stays flat", async () => {
    const { env } = makeEnv();
    const res = await ask(env, "?q=ampere&mode=search");
    const body = await res.json() as { citations: unknown[] };
    expect(body.citations).toHaveLength(1);
  });

  it("reads the v3.3 gl:hasMember hyperedge shape too", () => {
    const ids = hyperedgeMemberIds({
      "gl:partitiveRelations": [{ "@type": "gl:PartitiveRelation", "gl:hasMember": [{ "gl:ref": { "gl:id": "m1" } }] }],
      "gl:genericRelations": [{ "@type": "gl:GenericRelation", "gl:hasMember": [{ "gl:ref": { "gl:id": "m2" } }] }],
    });
    expect(ids).toEqual([{ id: "m1", predicate: "partitive" }, { id: "m2", predicate: "generic" }]);
  });
});
