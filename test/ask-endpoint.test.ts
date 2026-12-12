// /v1/ask — both backends. AI Search (bound instance) is exercised through a
// real in-memory object with the binding interface; the retrieval-augmented
// backend runs on REAL SQLite (schema.sql), an in-memory bucket holding the
// concept document, and AI/Vectorize seams with the binding shapes. The
// contract: honest degradation at every unconfigured/exhausted layer, and an
// answer grounded in the entry's own definition.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

const VEC = new Array(1024).fill(0.1);
const AMPERE_DOC = { "gl:identifier": "ampere", "gl:localizedConcept": { eng: { "gl:definition": [{ "gl:content": "SI unit of electric current, symbol A." }] } } };

class MemAI {
  prompts: string[] = [];
  async run(model: string, opts: { text?: string[]; messages?: { role: string; content: string }[] }) {
    if (opts.text) return { data: opts.text.map(() => VEC) }; // bge-m3 embedding
    this.prompts.push(opts.messages!.map((m) => m.content).join("\n"));
    return { response: "The ampere is the SI unit of electric current, symbol A [si-units ampere]." };
  }
}

class MemVectorize {
  lastOpts: Record<string, unknown> | null = null;
  constructor(private readonly matches: unknown[]) {}
  async query(_v: number[], opts: Record<string, unknown>) { this.lastOpts = opts; return { matches: this.matches }; }
}

class MemBucket {
  store = new Map<string, string>();
  async put(k: string, v: string) { this.store.set(k, v); }
  async get(k: string) { return this.store.has(k) ? { text: async () => this.store.get(k)! } : null; }
}

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const run = async (...a: unknown[]) => { const rows = stmt.all(...(a as never[])) as Record<string, unknown>[]; return { results: rows, first: rows[0] ?? null }; };
    return {
      bind: (...a: unknown[]) => ({ all: async () => ({ results: (await run(...a)).results }), first: async () => (await run(...a)).first, run: async () => run(...a) }),
      all: async () => ({ results: stmt.all() as Record<string, unknown>[] }),
      first: async () => (stmt.all() as Record<string, unknown>[])[0] ?? null,
      run: async () => ({ results: [] }),
    };
  }
}

const MATCHES = [
  { id: "si-units:ampere:eng", score: 0.91, metadata: { register: "si-units", uuid: "ampere", lang: "eng", designation: "ampere", identifier: "ampere", status: "valid" } },
  { id: "si-units:ampere:fra", score: 0.9, metadata: { register: "si-units", uuid: "ampere", lang: "fra", designation: "ampère", identifier: "ampere", status: "valid" } },
  { id: "cie-2020:arc-lamp:eng", score: 0.42, metadata: { register: "cie-2020", uuid: "arc-lamp", lang: "eng", designation: "arc lamp", identifier: "arc lamp", status: "valid" } },
];

function makeEnv(over: Partial<Env> = {}) {
  const db = new SqliteD1();
  db.db.exec(`INSERT INTO registers(id, title, uri_base) VALUES ('si-units', 'SI units', 'https://si.example');
    INSERT INTO meta(key, value) VALUES ('build_id', 'b1');`);
  const ai = new MemAI();
  const vectorize = new MemVectorize(MATCHES);
  const bucket = new MemBucket();
  bucket.store.set("builds/b1/site/vocab/data/si-units/concepts/ampere.json", JSON.stringify(AMPERE_DOC));
  const env = { DB: db as unknown as Env["DB"], AI: ai as unknown as Env["AI"], VECTORIZE: vectorize as unknown as Env["VECTORIZE"], ARTIFACTS: bucket as unknown as Env["ARTIFACTS"], ASK_ENABLED: "true", SITE_MOUNTS: "vocab", BROWSER_MOUNT: "vocab", ...over } as unknown as Env;
  return { env, ai, vectorize, db };
}

const ask = (env: Env, qs: string) =>
  dispatch(new Request(`https://local/v1/ask${qs}`), env, new URL(`https://local/v1/ask${qs}`));
const code = (r: Response) => r.json() as Promise<{ type: string }>;

describe("ask endpoint", () => {
  it("409 with an honest detail when the flag is off", async () => {
    const { env } = makeEnv({ ASK_ENABLED: undefined });
    const res = await ask(env, "?q=ampere");
    expect(res.status).toBe(409);
    expect((await code(res)).type.split("/").pop()).toBe("ask_disabled");
  });

  it("400 without a question, and for an over-long one", async () => {
    const { env } = makeEnv();
    expect((await ask(env, "")).status).toBe(400);
    expect((await ask(env, `?q=${"x".repeat(501)}`)).status).toBe(400);
  });

  it("retrieval mode returns one citation per concept, best score first", async () => {
    const { env, vectorize } = makeEnv();
    const res = await ask(env, "?q=What+is+the+ampere%3F&mode=search");
    expect(res.status).toBe(200);
    const body = await res.json() as { backend: string; citations: { register: string; uuid: string; score: number }[] };
    expect(body.backend).toBe("rag");
    expect(body.citations.map((c) => `${c.register}:${c.uuid}`)).toEqual(["si-units:ampere", "cie-2020:arc-lamp"]);
    expect(vectorize.lastOpts?.topK).toBeGreaterThan(2);
  });

  it("answer mode grounds the generated answer in the entry's own definition and cites it", async () => {
    const { env, ai } = makeEnv();
    const res = await ask(env, "?q=What+is+the+ampere%3F&mode=answer");
    expect(res.status).toBe(200);
    const body = await res.json() as { backend: string; answer: string; citations: { register: string; definition?: string }[] };
    expect(body.backend).toBe("rag");
    expect(body.answer).toContain("ampere");
    expect(body.citations[0].register).toBe("si-units");
    expect(body.citations[0].definition).toContain("SI unit of electric current");
    // the model saw the register entry, not just the question
    expect(ai.prompts[0]).toContain("[si-units ampere] ampere (eng) — SI unit of electric current, symbol A.");
    expect(ai.prompts[0]).toContain("never guess");
  });

  it("says so plainly when nothing matches, without generating", async () => {
    const { env, ai } = makeEnv();
    const v = new MemVectorize([]);
    const e = { ...env, VECTORIZE: v as unknown as Env["VECTORIZE"] } as Env;
    const res = await ask(e, "?q=quantum+chromodynamics&mode=answer");
    expect(res.status).toBe(200);
    const body = await res.json() as { answer: null; citations: unknown[]; note?: string };
    expect(body.citations).toEqual([]);
    expect(body.answer).toBeNull();
    expect(body.note).toMatch(/no register entry/);
    expect(ai.prompts).toHaveLength(0);
  });

  it("429 when the daily budget is used up; retrieval stays available", async () => {
    const { env, db } = makeEnv();
    db.db.exec(`INSERT OR REPLACE INTO meta(key, value) VALUES ('ask_daily', '{"day":"${new Date().toISOString().slice(0, 10)}","n":300}')`);
    expect((await ask(env, "?q=ampere&mode=answer")).status).toBe(429);
    expect((await ask(env, "?q=ampere&mode=search")).status).toBe(200);
  });

  it("counts answers against the budget", async () => {
    const { env, db } = makeEnv();
    await ask(env, "?q=ampere&mode=answer");
    const row = db.db.prepare("SELECT value FROM meta WHERE key='ask_daily'").get() as { value: string };
    expect(JSON.parse(row.value).n).toBe(1);
  });

  it("uses a bound AI Search instance in preference to the local backend", async () => {
    const calls: string[] = [];
    const binding = {
      async search(o: { query?: string }) { calls.push(`search:${o.query}`); return { chunks: [{ id: "c1", type: "text", score: 0.9, text: "ampere", item: { key: "k" } }] }; },
      async chatCompletions(o: { messages: { content: string }[] }) { calls.push("chat"); return { chunks: [{ id: "c1", type: "text", score: 0.9, text: "ampere", item: { key: "k" } }], choices: [{ message: { content: "The ampere is the SI unit of electric current [1]." } }] }; },
    };
    const { env } = makeEnv({ ASK_SEARCH: binding as unknown as Env["ASK_SEARCH"] });
    const s = await (await ask(env, "?q=ampere")).json() as { backend: string; citations: unknown[] };
    expect(s.backend).toBe("ai-search");
    expect(s.citations).toHaveLength(1);
    const a = await (await ask(env, "?q=ampere&mode=answer")).json() as { backend: string; answer: string };
    expect(a.backend).toBe("ai-search");
    expect(a.answer).toContain("ampere");
    expect(calls).toEqual(["search:ampere", "chat"]);
  });

  it("a compound question retrieves for its key terms too, not only for the whole sentence", async () => {
    // The whole-question vector sits near "calibration"; "verification" only
    // surfaces when the term is retrieved on its own.
    const byVector = new Map<number, unknown[]>([
      [0, [{ id: "viml-2022:calibration:eng", score: 0.9, metadata: { register: "viml-2022", uuid: "calibration", lang: "eng", designation: "calibration", identifier: "calibration" } }]],
      [1, [{ id: "vim-2012:verification:eng", score: 0.8, metadata: { register: "vim-2012", uuid: "verification", lang: "eng", designation: "verification", identifier: "verification" } }]],
    ]);
    let embedCalls = 0;
    const ai = {
      async run(model: string, opts: { text?: string[]; messages?: { content: string }[] }) {
        if (opts.text) { embedCalls++; return { data: opts.text.map((_, i) => [i, ...new Array(1023).fill(0.1)]) }; }
        return { response: "Calibration establishes a relation [viml-2022 calibration]; verification confirms a requirement is met [vim-2012 verification]." };
      },
    };
    const vectorize = { async query(v: number[]) { return { matches: byVector.get(v[0]) ?? [] }; } };
    const { env } = makeEnv();
    const e = { ...env, AI: ai as unknown as Env["AI"], VECTORIZE: vectorize as unknown as Env["VECTORIZE"] } as Env;
    const body = await (await ask(e, "?q=What+is+the+difference+between+calibration+and+verification%3F&mode=answer")).json() as { citations: { uuid: string }[] };
    expect(body.citations.map((c) => c.uuid).sort()).toEqual(["calibration", "verification"]);
    expect(embedCalls).toBe(1); // one embedding call for the question and its terms
  });
});
