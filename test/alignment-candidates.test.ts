// Semantic cross-register alignment candidates (#244): GET
// /v1/alignment/candidates, the MCP alignment_candidates tool and the
// proposal bridge. Real SQLite D1 (schema.sql), in-memory AI / Vectorize
// seams with the exact binding shapes — no doubles, no network.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import { mcpEndpoint, ALIGNMENT_CANDIDATES_TOOL } from "../src/mcp.js";
import {
  ALIGNMENT_DAILY_BUDGET,
  ALIGNMENT_MAX_LIMIT,
  ALIGNMENT_SAMPLE_CAP,
  definitionSimilarity,
  foldLabel,
  labelVariants,
  normalizeLabel,
} from "../src/alignment.js";
import { alignmentProposal } from "../src/alignment-proposal.js";
import { changesToFiles } from "../src/editor/changes.js";
import { openapiDocument } from "../src/openapi.js";
import { parseNaiveMultiDoc } from "./fixtures/naive-yaml.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const rows = (...args: unknown[]) => stmt.all(...(args as never[])) as Record<string, unknown>[];
    const bound = (...args: unknown[]) => ({
      all: async () => ({ results: rows(...args) }),
      first: async () => rows(...args)[0] ?? null,
      run: async () => { stmt.run(...(args as never[])); return { success: true }; },
    });
    return {
      bind: bound,
      all: async () => ({ results: rows() }),
      first: async () => rows()[0] ?? null,
      run: async () => { stmt.run(); return { success: true }; },
    };
  }
}

/** Deterministic embedding stand-in: the vector's first lane is a hash of the text. */
function codeOf(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return h;
}

class MemAI {
  batches: string[][] = [];
  async run(_model: string, opts: { text: string[] }) {
    this.batches.push(opts.text);
    return { data: opts.text.map((text) => [codeOf(text), ...new Array(1023).fill(0.1)]) };
  }
}

class MemVectorize {
  calls: Record<string, unknown>[] = [];
  constructor(private readonly responder: (vector: number[], opts: Record<string, unknown>) => unknown[] = () => []) {}
  async query(vector: number[], opts: Record<string, unknown>) {
    this.calls.push(opts);
    return { matches: this.responder(vector, opts) };
  }
}

/** In-memory R2 stub over build site objects (the served concept wire docs). */
class MemR2 {
  objects = new Map<string, string>();
  async get(key: string) {
    const text = this.objects.get(key);
    if (text === undefined) return null;
    return { json: async () => JSON.parse(text), text: async () => text };
  }
}

/** Seed the served wire documents (gl: JSON-LD) for every seeded concept from its designations. */
function seedWireDocs(r2: MemR2, db: SqliteD1) {
  const rows = db.db.prepare("SELECT register, uuid, lang, designation FROM designations ORDER BY register, uuid, lang").all() as {
    register: string; uuid: string; lang: string; designation: string;
  }[];
  const byConcept = new Map<string, { register: string; uuid: string; langs: Record<string, unknown> }>();
  for (const row of rows) {
    const key = `${row.register}\u0000${row.uuid}`;
    let c = byConcept.get(key);
    if (!c) {
      c = { register: row.register, uuid: row.uuid, langs: {} };
      byConcept.set(key, c);
    }
    c.langs[row.lang] = {
      "gl:languageCode": row.lang,
      "gl:designation": [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": row.designation }],
    };
  }
  for (const c of byConcept.values()) {
    const doc = {
      "@context": { gloss: "https://www.glossarist.org/ontologies/" },
      "@type": "gl:Concept",
      "gl:identifier": c.uuid,
      "gl:localizedConcept": c.langs,
    };
    r2.objects.set(`builds/b1/site/vocab/data/${c.register}/concepts/${c.uuid}.json`, JSON.stringify(doc));
  }
}

/** Seed the register manifests: datasetUri is each register's publication URN
 *  (the dataset convention for cross-dataset related-ref sources). */
function seedManifests(r2: MemR2) {
  r2.objects.set("builds/b1/site/vocab/data/vim-2012/manifest.json", JSON.stringify({ id: "vim-2012", datasetUri: "urn:oiml:pub:v:2:2012" }));
  r2.objects.set("builds/b1/site/vocab/data/viml-2022/manifest.json", JSON.stringify({ id: "viml-2022", datasetUri: "urn:oiml:pub:v:1:2022" }));
}

/** A minimal concept wire document (gl: JSON-LD) for direct alignmentProposal tests. */
const wireOf = (uuid: string, lang: string, term: string) => ({
  "@type": "gl:Concept",
  "gl:identifier": uuid,
  "gl:localizedConcept": {
    [lang]: {
      "gl:languageCode": lang,
      "gl:designation": [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": term }],
    },
  },
});

const vmatch = (register: string, uuid: string, lang: string, designation: string, score: number, identifier = "") => ({
  id: `${register}:${uuid}:${lang}`,
  score,
  metadata: { register, uuid, lang, designation, identifier, status: "valid" },
});

const BASE_SEED = `
INSERT INTO registers(id, title) VALUES ('vim-2012', 'VIM 2012'), ('viml-2022', 'VIML 2022');
INSERT INTO concepts(register, uuid, identifier, status, uuid_sort) VALUES
  ('vim-2012', '1.1', 'quantity', 'valid', '1.1'),
  ('vim-2012', '1.2', 'safety', 'valid', '1.2'),
  ('vim-2012', '1.3', 'calibration', 'valid', '1.3'),
  ('vim-2012', '1.4', 'measurand', 'valid', '1.4'),
  ('vim-2012', '1.5', 'measurand', 'valid', '1.5'),
  ('viml-2022', '1.01', 'legal metrology', 'valid', '1.01'),
  ('viml-2022', '1.02', 'measurand', 'valid', '1.02'),
  ('viml-2022', '1.03', 'safety', 'valid', '1.03'),
  ('viml-2022', '1.04', 'calibration', 'valid', '1.04'),
  ('viml-2022', '1.05', 'measurement result', 'valid', '1.05');
INSERT INTO designations(register, uuid, lang, designation, designation_norm) VALUES
  ('vim-2012', '1.1', 'eng', 'quantity', 'quantity'),
  ('vim-2012', '1.1', 'fra', 'grandeur', 'grandeur'),
  ('vim-2012', '1.2', 'eng', 'safety', 'safety'),
  ('vim-2012', '1.3', 'eng', 'calibration', 'calibration'),
  ('vim-2012', '1.4', 'eng', 'measurand', 'measurand'),
  ('vim-2012', '1.5', 'eng', 'measurand', 'measurand'),
  ('viml-2022', '1.01', 'eng', 'legal metrology', 'legal metrology'),
  ('viml-2022', '1.02', 'eng', 'measurand', 'measurand'),
  ('viml-2022', '1.02', 'fra', 'mesurande', 'mesurande'),
  ('viml-2022', '1.03', 'eng', 'safety (of a device)', 'safety (of a device)'),
  ('viml-2022', '1.04', 'eng', 'calibration', 'calibration'),
  ('viml-2022', '1.05', 'eng', 'measurement result', 'measurement result');
INSERT INTO definitions(register, uuid, lang, definition) VALUES
  ('vim-2012', '1.1', 'eng', 'property of a phenomenon body or substance'),
  ('vim-2012', '1.2', 'eng', 'state of being free from unacceptable risk'),
  ('vim-2012', '1.3', 'eng', 'operation that relates measurement results to standards'),
  ('vim-2012', '1.4', 'eng', 'quantity intended to be measured'),
  ('vim-2012', '1.5', 'eng', 'quantity intended to be measured'),
  ('viml-2022', '1.01', 'eng', 'science of measurement and its application'),
  ('viml-2022', '1.02', 'eng', 'quantity intended to be measured'),
  ('viml-2022', '1.03', 'eng', 'state of being free from unacceptable risk of harm'),
  ('viml-2022', '1.04', 'eng', 'set of operations that establish a relation between values'),
  ('viml-2022', '1.05', 'eng', 'value attributed to a measurand');
`;

interface EnvOptions {
  seed?: string;
  responder?: (vector: number[], opts: Record<string, unknown>) => unknown[];
}

function makeEnv(opts: EnvOptions = {}) {
  const db = new SqliteD1();
  db.db.exec(BASE_SEED);
  if (opts.seed) db.db.exec(opts.seed);
  const ai = new MemAI();
  const vectorize = new MemVectorize(opts.responder);
  const r2 = new MemR2();
  db.db.exec("INSERT OR REPLACE INTO meta(key, value) VALUES ('build_id', 'b1')");
  seedWireDocs(r2, db);
  seedManifests(r2);
  const env = {
    DB: db as unknown as Env["DB"],
    AI: ai as unknown as Env["AI"],
    VECTORIZE: vectorize as unknown as Env["VECTORIZE"],
    ARTIFACTS: r2 as unknown as Env["ARTIFACTS"],
    SITE_MOUNTS: "vocab",
  } as unknown as Env;
  return { env, ai, vectorize, db, r2 };
}

const get = (env: Env, qs: string) =>
  dispatch(new Request(`https://local/v1/alignment/candidates${qs}`), env, new URL(`https://local/v1/alignment/candidates${qs}`));
const problemCode = async (res: Response) => ((await res.json()) as { type: string }).type.split("/").pop();

const QUANTITY_TEXT = "quantity. property of a phenomenon body or substance";
const SAFETY_TEXT = "safety. state of being free from unacceptable risk";
const CALIBRATION_TEXT = "calibration. operation that relates measurement results to standards";

describe("LabelNormalizer port (Ruby Alignment::LabelNormalizer semantics)", () => {
  it("normalize folds NFKC, case, punctuation and whitespace; fold drops parentheticals", () => {
    expect(normalizeLabel("Safety (of a device)")).toBe("safety of a device");
    expect(foldLabel("Safety (of a device)")).toBe("safety");
    expect(labelVariants("safety (of a device)")).toEqual(["safety of a device", "safety"]);
    expect(normalizeLabel("  longueur   d'onde ")).toBe("longueur d onde");
    expect(foldLabel("a((b)c)d")).toBe("ad"); // linear scan, nested parens
    expect(labelVariants("(  )")).toEqual([]);
    expect(normalizeLabel(null)).toBe("");
  });

  it("definition similarity is token Jaccard over normalized definitions", () => {
    expect(definitionSimilarity("quantity intended to be measured", "Quantity intended to be measured")).toBe(1);
    expect(definitionSimilarity("quantity intended to be measured", "science of measurement")).toBe(0);
    expect(definitionSimilarity(null, "anything")).toBe(0);
  });
});

describe("GET /v1/alignment/candidates — label arm + report shape", () => {
  it("returns the Ruby finder report shape with the label matches merged", async () => {
    const { env } = makeEnv();
    const res = await get(env, "?register=vim-2012&target=viml-2022");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    const body = await res.json() as {
      register: string; target: string; languages: string[];
      concept_count_a: number; concept_count_b: number;
      sampled: number; limit: number; sample_cap: number; candidates_total: number;
      next_cursor: string | null; notes: string[];
      candidates: {
        concept_a_uuid: string; concept_a_id: string | null;
        concept_b_uuid: string; concept_b_id: string | null;
        language: string; term: string; term_a: string; term_b: string;
        score: number; definition_similarity: number;
        suggested_type: string; ambiguous: boolean; source: string;
        related_entry_a: { type: string; content: Record<string, string>; ref: { source: string; id: string } };
        related_entry_b: { type: string; content: Record<string, string>; ref: { source: string; id: string } };
        proposal_a: { register: string; title: string; changes: unknown[] };
        proposal_b: { register: string; title: string; changes: unknown[] };
      }[];
    };
    expect(body.register).toBe("vim-2012");
    expect(body.target).toBe("viml-2022");
    expect(body.concept_count_a).toBe(5);
    expect(body.concept_count_b).toBe(5);
    expect(body.sampled).toBe(5);
    expect(body.limit).toBe(20);
    expect(body.sample_cap).toBe(ALIGNMENT_SAMPLE_CAP);
    expect(body.next_cursor).toBeNull();
    expect(body.candidates_total).toBe(4);
    expect(body.languages).toEqual(["eng"]);
    expect(body.notes).toEqual([]);

    // sorted deterministically: score desc, then language/term/uuid
    expect(body.candidates.map((c) => `${c.concept_a_uuid}>${c.concept_b_uuid}`)).toEqual([
      "1.3>1.04", // calibration: exact label, score 1.0
      "1.4>1.02", // measurand: exact label, score 1.0
      "1.5>1.02",
      "1.2>1.03", // safety: parenthetical-folded, score 0.9
    ]);

    const calibration = body.candidates[0];
    expect(calibration).toMatchObject({
      concept_a_uuid: "1.3", concept_a_id: "calibration",
      concept_b_uuid: "1.04", concept_b_id: "calibration",
      language: "eng", term: "calibration", term_a: "calibration", term_b: "calibration",
      score: 1, suggested_type: "close_match", ambiguous: false, source: "label",
    });
    expect(calibration.definition_similarity).toBeCloseTo(0.0667, 4);

    const measurand = body.candidates[1];
    expect(measurand).toMatchObject({
      concept_a_uuid: "1.4", concept_a_id: "measurand", concept_b_uuid: "1.02", concept_b_id: "measurand",
      term: "measurand", score: 1, definition_similarity: 1, suggested_type: "exact_match",
      ambiguous: true, source: "label",
    });
    expect(body.candidates[2].concept_a_uuid).toBe("1.5");
    expect(body.candidates[2].ambiguous).toBe(true);

    const safety = body.candidates[3];
    expect(safety).toMatchObject({
      concept_a_uuid: "1.2", concept_b_uuid: "1.03",
      term: "safety", term_a: "safety", term_b: "safety (of a device)",
      score: 0.9, definition_similarity: 0.875, suggested_type: "exact_match",
      ambiguous: false, source: "label",
    });

    // paste-ready related entries point at the OTHER register (its publication
    // URN from the served manifest — the dataset cross-reference convention)
    expect(safety.related_entry_a).toEqual({
      type: "exact_match", content: { eng: "safety (of a device)" }, ref: { source: "urn:oiml:pub:v:1:2022", id: "1.03" },
    });
    expect(safety.related_entry_b).toEqual({
      type: "exact_match", content: { eng: "safety" }, ref: { source: "urn:oiml:pub:v:2:2012", id: "1.2" },
    });
    // ready proposal payloads ride the candidate (register of the side they change)
    expect(safety.proposal_a.register).toBe("vim-2012");
    expect(safety.proposal_b.register).toBe("viml-2022");
    expect(safety.proposal_a.title).toBe("Related: safety ↔ 1.03");
    expect(safety.proposal_b.title).toBe("Related: safety (of a device) ↔ 1.2");
  });

  it("bounds the Vectorize queries: one batched embedding, register filter, topK cap, namespace only with lang", async () => {
    const { env, ai, vectorize } = makeEnv();
    await get(env, "?register=vim-2012&target=viml-2022");
    // one batched embedding call for the sampled concepts
    expect(ai.batches).toHaveLength(1);
    expect(ai.batches[0]).toHaveLength(5);
    // one Vectorize query per sampled concept (5), each bounded + target-scoped
    expect(vectorize.calls).toHaveLength(5);
    for (const opts of vectorize.calls) {
      expect(opts.filter).toEqual({ register: "viml-2022" });
      expect(opts.topK).toBe(5);
      expect(opts.returnMetadata).toBe("all");
      expect(opts).not.toHaveProperty("namespace");
    }

    const { env: env2, vectorize: v2 } = makeEnv();
    await get(env2, "?register=vim-2012&target=viml-2022&lang=fra");
    // lang=fra keeps only the one source concept with a fra designation
    expect(v2.calls).toHaveLength(1);
    expect(v2.calls[0]!.namespace).toBe("fra");
    expect(v2.calls[0]!.filter).toEqual({ register: "viml-2022" });
  });
});

describe("arms merged — label outranks vector-only", () => {
  const responder = (vector: number[]) => {
    const code = vector[0];
    if (code === codeOf(SAFETY_TEXT)) {
      return [
        vmatch("viml-2022", "1.03", "eng", "safety (of a device)", 0.93, "safety"),
        vmatch("viml-2022", "1.05", "eng", "measurement result", 0.82, "measurement result"),
      ];
    }
    if (code === codeOf(CALIBRATION_TEXT)) {
      return [vmatch("viml-2022", "1.04", "eng", "calibration", 0.97, "calibration")];
    }
    if (code === codeOf(QUANTITY_TEXT)) {
      return [vmatch("viml-2022", "1.01", "eng", "legal metrology", 0.88, "legal metrology")];
    }
    return [];
  };

  it("merges label + vector on the same pair into source=both and ranks label matches first", async () => {
    const { env } = makeEnv({ responder });
    const res = await get(env, "?register=vim-2012&target=viml-2022");
    expect(res.status).toBe(200);
    const body = await res.json() as {
      candidates_total: number;
      candidates: {
        concept_a_uuid: string; concept_b_uuid: string; source: string; score: number;
        term: string; term_a: string; term_b: string; language: string;
        definition_similarity: number; suggested_type: string; ambiguous: boolean;
      }[];
    };
    const find = (a: string, b: string) => body.candidates.find((c) => c.concept_a_uuid === a && c.concept_b_uuid === b)!;

    // label + vector arms agree → merged, keeps the Ruby label score
    expect(find("1.2", "1.03")).toMatchObject({ source: "both", score: 0.9, term: "safety" });
    expect(find("1.3", "1.04")).toMatchObject({ source: "both", score: 1, term: "calibration" });

    // vector-only candidates carry the Vectorize score and the normalized source term
    const quantity = find("1.1", "1.01");
    expect(quantity).toMatchObject({
      source: "vector", score: 0.88, language: "eng", term: "quantity",
      term_a: "quantity", term_b: "legal metrology", concept_a_id: "quantity", concept_b_id: "legal metrology",
    });
    expect(quantity.definition_similarity).toBeCloseTo(0.0833, 4);
    expect(quantity.suggested_type).toBe("close_match");
    expect(find("1.2", "1.05")).toMatchObject({ source: "vector", score: 0.82 });

    // ordering: both arms (label | both) ahead of vector-only, score desc within
    const sources = body.candidates.map((c) => c.source);
    expect(sources.indexOf("vector")).toBeGreaterThan(sources.lastIndexOf("both"));
    const safetyIdx = body.candidates.findIndex((c) => c.concept_a_uuid === "1.2" && c.concept_b_uuid === "1.03");
    const quantityIdx = body.candidates.findIndex((c) => c.concept_a_uuid === "1.1");
    expect(safetyIdx).toBeLessThan(quantityIdx); // 0.9 label outranks 0.88 vector-only
    expect(body.candidates_total).toBe(6);
  });

  it("min_score filters candidates below the threshold", async () => {
    const { env } = makeEnv({ responder });
    const res = await get(env, "?register=vim-2012&target=viml-2022&min_score=0.9");
    const body = await res.json() as { candidates: { concept_a_uuid: string; concept_b_uuid: string; source: string; score: number }[] };
    // 0.88 and 0.82 vector-only candidates drop; the label/both candidates stay (1.0, 1.0, 1.0, 0.9)
    expect(body.candidates.every((c) => c.score >= 0.9)).toBe(true);
    expect(body.candidates.some((c) => c.concept_a_uuid === "1.1")).toBe(false);
    expect(body.candidates.some((c) => c.concept_a_uuid === "1.2" && c.concept_b_uuid === "1.05")).toBe(false);
    expect(body.candidates).toHaveLength(4);
  });

  it("limit slices the candidate list honestly and is capped at 50", async () => {
    const { env } = makeEnv({ responder });
    const res = await get(env, "?register=vim-2012&target=viml-2022&limit=2");
    const body = await res.json() as { limit: number; candidates_total: number; candidates: unknown[]; notes: string[] };
    expect(body.limit).toBe(2);
    expect(body.candidates).toHaveLength(2);
    expect(body.candidates_total).toBe(6);
    expect(body.notes.join(" ")).toContain("beyond limit=2");

    const capped = await (await get(env, "?register=vim-2012&target=viml-2022&limit=999")).json() as { limit: number };
    expect(capped.limit).toBe(ALIGNMENT_MAX_LIMIT);
  });
});

describe("pagination and bounds", () => {
  it("samples at most 25 source concepts per request; next_cursor resumes at the next source offset", async () => {
    const extra = `
      INSERT INTO registers(id, title) VALUES ('big-a', 'Big register');
      INSERT INTO concepts(register, uuid, identifier, status, uuid_sort) VALUES
        ${Array.from({ length: 30 }, (_, i) => `('big-a', 'c${String(i + 1).padStart(2, "0")}', 'term ${i + 1}', 'valid', 'c${String(i + 1).padStart(2, "0")}')`).join(",\n")};
    `;
    const { env } = makeEnv({ seed: extra });
    const first = await (await get(env, "?register=big-a&target=viml-2022")).json() as {
      register: string; sampled: number; sample_cap: number; next_cursor: string | null; candidates: unknown[];
    };
    expect(first.register).toBe("big-a");
    expect(first.sampled).toBe(ALIGNMENT_SAMPLE_CAP);
    expect(first.sample_cap).toBe(ALIGNMENT_SAMPLE_CAP);
    expect(first.next_cursor).toBe("25");
    expect(first.candidates).toEqual([]);

    const second = await (await get(env, "?register=big-a&target=viml-2022&cursor=25")).json() as {
      sampled: number; next_cursor: string | null;
    };
    expect(second.sampled).toBe(5);
    expect(second.next_cursor).toBeNull();
  });
});

describe("problem responses", () => {
  it("400 on missing or invalid parameters", async () => {
    const { env } = makeEnv();
    const missingRegister = await get(env, "?target=viml-2022");
    expect(missingRegister.status).toBe(400);
    expect(missingRegister.headers.get("content-type")).toBe("application/problem+json");
    expect(await problemCode(missingRegister)).toBe("register_required");

    const missingTarget = await get(env, "?register=vim-2012");
    expect(missingTarget.status).toBe(400);
    expect(await problemCode(missingTarget)).toBe("target_required");

    expect(await problemCode(await get(env, "?register=vim-2012&target=viml-2022&limit=abc"))).toBe("invalid_limit");
    expect(await problemCode(await get(env, "?register=vim-2012&target=viml-2022&cursor=abc"))).toBe("invalid_cursor");
    expect(await problemCode(await get(env, "?register=vim-2012&target=viml-2022&min_score=abc"))).toBe("invalid_min_score");
  });

  it("404 for an unknown register or target", async () => {
    const { env } = makeEnv();
    const unknownA = await get(env, "?register=nope&target=viml-2022");
    expect(unknownA.status).toBe(404);
    const bodyA = await unknownA.json() as { type: string; detail: string };
    expect(bodyA.type).toBe("https://glossarist.org/problems/unknown_register");
    expect(bodyA.detail).toBe("nope");

    const unknownB = await get(env, "?register=vim-2012&target=nope-b");
    expect(unknownB.status).toBe(404);
    const bodyB = await unknownB.json() as { type: string; detail: string };
    expect(bodyB.type).toBe("https://glossarist.org/problems/unknown_register");
    expect(bodyB.detail).toBe("nope-b");
  });
});

describe("daily budget (rate limit like /v1/ask)", () => {
  it("counts requests against meta.alignment_daily and answers 429 when exhausted", async () => {
    const { env, db } = makeEnv();
    const ok = await get(env, "?register=vim-2012&target=viml-2022");
    expect(ok.status).toBe(200);
    const row = db.db.prepare("SELECT value FROM meta WHERE key = 'alignment_daily'").get() as { value: string };
    expect(JSON.parse(row.value)).toMatchObject({ n: 1 });

    const today = new Date().toISOString().slice(0, 10);
    db.db.exec(`INSERT OR REPLACE INTO meta(key, value) VALUES ('alignment_daily', '{"day":"${today}","n":${ALIGNMENT_DAILY_BUDGET}}')`);
    const limited = await get(env, "?register=vim-2012&target=viml-2022");
    expect(limited.status).toBe(429);
    expect(await problemCode(limited)).toBe("alignment_budget");
  });
});

// ---------------------------------------------------------------------------
// MCP alignment_candidates tool
// ---------------------------------------------------------------------------

describe("MCP alignment_candidates tool", () => {
  async function mcp(env: Env, payload: unknown): Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }> {
    const res = await mcpEndpoint(new Request("https://local/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }), env);
    expect(res.status).toBe(200);
    return res.json() as Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }>;
  }

  it("tools/list advertises alignment_candidates with a bounded schema alongside the other server tools", async () => {
    const { env } = makeEnv();
    const body = await mcp(env, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const tools = body.result.tools ?? [];
    const tool = tools.find((t) => t.name === "alignment_candidates");
    expect(tool).toBeDefined();
    expect(tool!.name).toBe(ALIGNMENT_CANDIDATES_TOOL.name);
    expect(tool!.inputSchema.required).toEqual(["register", "target"]);
    expect(tool!.inputSchema.additionalProperties).toBe(false);
    expect(Object.keys(tool!.inputSchema.properties as Record<string, unknown>).sort()).toEqual(
      ["cursor", "lang", "limit", "min_score", "register", "target"],
    );
    expect(tools.some((t) => t.name === "search_all")).toBe(true);
    expect(tools.some((t) => t.name === "register_feed")).toBe(true);
  });

  it("tools/call returns the same report as the route", async () => {
    const { env } = makeEnv();
    const body = await mcp(env, {
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "alignment_candidates", arguments: { register: "vim-2012", target: "viml-2022" } },
    });
    expect(body.result.isError).toBe(false);
    const report = JSON.parse(body.result.content?.[0]?.text ?? "{}") as {
      register: string; target: string; sampled: number; candidates: { term: string; source: string; proposal_a: unknown }[];
    };
    expect(report.register).toBe("vim-2012");
    expect(report.target).toBe("viml-2022");
    expect(report.sampled).toBe(5);
    expect(report.candidates.map((c) => c.term)).toContain("calibration");
    expect(report.candidates[0]!.proposal_a).toBeTruthy();
  });

  it("refuses honestly on missing args, unknown registers and an exhausted budget", async () => {
    const { env } = makeEnv();
    const noRegister = await mcp(env, {
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "alignment_candidates", arguments: { target: "viml-2022" } },
    });
    expect(noRegister.result.isError).toBe(true);
    expect(noRegister.result.content?.[0]?.text).toContain("register is required");

    const noTarget = await mcp(env, {
      jsonrpc: "2.0", id: 4, method: "tools/call",
      params: { name: "alignment_candidates", arguments: { register: "vim-2012" } },
    });
    expect(noTarget.result.isError).toBe(true);
    expect(noTarget.result.content?.[0]?.text).toContain("target is required");

    const unknown = await mcp(env, {
      jsonrpc: "2.0", id: 5, method: "tools/call",
      params: { name: "alignment_candidates", arguments: { register: "vim-2012", target: "nope" } },
    });
    expect(unknown.result.isError).toBe(true);
    expect(unknown.result.content?.[0]?.text).toContain("unknown_register");

    const today = new Date().toISOString().slice(0, 10);
    const { env: spent, db } = makeEnv();
    db.db.exec(`INSERT OR REPLACE INTO meta(key, value) VALUES ('alignment_daily', '{"day":"${today}","n":${ALIGNMENT_DAILY_BUDGET}}')`);
    const limited = await mcp(spent, {
      jsonrpc: "2.0", id: 6, method: "tools/call",
      params: { name: "alignment_candidates", arguments: { register: "vim-2012", target: "viml-2022" } },
    });
    expect(limited.result.isError).toBe(true);
    expect(limited.result.content?.[0]?.text).toContain("alignment_budget");
  });
});

// ---------------------------------------------------------------------------
// Proposal bridge — accepted candidate → POST /v1/proposals payload → files
// ---------------------------------------------------------------------------

describe("proposal bridge (alignmentProposal → changesToFiles)", () => {
  const candidate = {
    concept_a_uuid: "1.2",
    concept_a_id: "safety",
    concept_b_uuid: "1.03",
    concept_b_id: "safety",
    language: "eng",
    term: "safety",
    term_a: "safety",
    term_b: "safety (of a device)",
    score: 0.9,
    definition_similarity: 0.875,
    suggested_type: "exact_match" as const,
    ambiguous: false,
    source: "label" as const,
  };

  it("builds side a's proposal: related entry points at the target register, renders through changesToFiles", () => {
    const proposal = alignmentProposal(candidate, "a", { register: "vim-2012", target: "viml-2022" }, undefined, wireOf("1.2", "eng", "safety"));
    expect(proposal.register).toBe("vim-2012");
    expect(proposal.title).toBe("Related: safety ↔ 1.03");
    expect(proposal.changes).toHaveLength(1);
    const change = proposal.changes[0]!;
    expect(change.op).toBe("update");
    expect(change.uuid).toBe("1.2");
    expect(change.data["gl:identifier"]).toBe("1.2");
    expect(change.data["gl:related"]).toEqual([
      {
        "@type": "gl:RelatedConcept",
        "gl:relationshipType": "exact_match",
        "gl:ref": { "gl:source": "viml-2022", "gl:id": "1.03" },
        "gl:content": { eng: "safety (of a device)" },
      },
    ]);

    const files = changesToFiles(proposal.changes);
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe("concepts/1.2.yaml");
    const docs = parseNaiveMultiDoc(files[0]!.content) as Record<string, unknown>[];
    expect(docs).toHaveLength(2);
    const head = docs[0]!;
    expect(head.data).toEqual({ identifier: "1.2", localized_concepts: { eng: "1.2" } });
    expect(head.related).toEqual([
      { type: "exact_match", ref: { source: "viml-2022", id: "1.03" }, content: { eng: "safety (of a device)" } },
    ]);
    expect(head.schema_version).toBe("3");
    const loc = docs[1]!;
    const locData = loc.data as Record<string, unknown>;
    expect(locData.language_code).toBe("eng");
    expect(locData.terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "safety" }]);
  });

  it("builds side b's proposal: the change lands on the target register's concept", () => {
    const proposal = alignmentProposal(candidate, "b", { register: "vim-2012", target: "viml-2022" }, undefined, wireOf("1.03", "eng", "safety (of a device)"));
    expect(proposal.register).toBe("viml-2022");
    expect(proposal.title).toBe("Related: safety (of a device) ↔ 1.2");
    const change = proposal.changes[0]!;
    expect(change.uuid).toBe("1.03");
    expect(change.data["gl:related"]).toEqual([
      {
        "@type": "gl:RelatedConcept",
        "gl:relationshipType": "exact_match",
        "gl:ref": { "gl:source": "vim-2012", "gl:id": "1.2" },
        "gl:content": { eng: "safety" },
      },
    ]);
    const files = changesToFiles(proposal.changes);
    expect(files[0]!.path).toBe("concepts/1.03.yaml");
    const [head] = parseNaiveMultiDoc(files[0]!.content) as Record<string, unknown>[];
    expect(head!.related).toEqual([
      { type: "exact_match", ref: { source: "vim-2012", id: "1.2" }, content: { eng: "safety" } },
    ]);
  });

  it("the route's proposal_a/proposal_b are ready payloads that render via changesToFiles", async () => {
    const { env } = makeEnv();
    const body = await (await get(env, "?register=vim-2012&target=viml-2022")).json() as {
      candidates: {
        concept_a_uuid: string; suggested_type: string; source: string;
        related_entry_a: { ref: { source: string; id: string } };
        related_entry_b: { ref: { source: string; id: string } };
        proposal_a: { register: string; title: string; changes: { op: string; uuid: string; data: Record<string, unknown> }[] };
        proposal_b: { register: string; title: string; changes: { op: string; uuid: string; data: Record<string, unknown> }[] };
      }[];
    };
    const safety = body.candidates.find((c) => c.concept_a_uuid === "1.2")!;
    expect(safety.proposal_a.register).toBe("vim-2012");
    expect(safety.proposal_b.register).toBe("viml-2022");
    // Cross-dataset related refs use the other register's publication URN
    // (the manifest's datasetUri — what the dataset validators resolve).
    expect(safety.related_entry_a.ref).toEqual({ source: "urn:oiml:pub:v:1:2022", id: "1.03" });
    expect(safety.related_entry_b.ref).toEqual({ source: "urn:oiml:pub:v:2:2012", id: "1.2" });
    const filesA = changesToFiles(safety.proposal_a.changes);
    expect(filesA[0]!.path).toBe("concepts/1.2.yaml");
    const [headA] = parseNaiveMultiDoc(filesA[0]!.content) as Record<string, unknown>[];
    expect(headA!.related).toEqual([
      { type: "exact_match", ref: { source: "urn:oiml:pub:v:1:2022", id: "1.03" }, content: { eng: "safety (of a device)" } },
    ]);
    const filesB = changesToFiles(safety.proposal_b.changes);
    expect(filesB[0]!.path).toBe("concepts/1.03.yaml");
    const [headB] = parseNaiveMultiDoc(filesB[0]!.content) as Record<string, unknown>[];
    expect(headB!.related).toEqual([
      { type: "exact_match", ref: { source: "urn:oiml:pub:v:2:2012", id: "1.2" }, content: { eng: "safety" } },
    ]);
  });

  it("starts from the served wire document and only appends the related entry (#256)", async () => {
    const { env, r2 } = makeEnv();
    const key = "builds/b1/site/vocab/data/vim-2012/concepts/1.2.json";
    const wire = JSON.parse(r2.objects.get(key)!) as Record<string, unknown>;
    wire["gl:status"] = "valid";
    wire["gl:domain"] = [{ "@type": "gl:ConceptReference", "gl:conceptId": "section-1", "gl:source": "urn:oiml:pub:v:2:2012", "gl:refType": "section" }];
    wire["gl:related"] = [{ "@type": "gl:RelatedConcept", "gl:relationshipType": "supersedes", "gl:ref": { "gl:source": "vim-2007", "gl:id": "1.2" } }];
    r2.objects.set(key, JSON.stringify(wire));

    const body = await (await get(env, "?register=vim-2012&target=viml-2022")).json() as {
      candidates: {
        concept_a_uuid: string;
        proposal_a: { changes: { data: Record<string, unknown> }[] };
      }[];
    };
    const safety = body.candidates.find((c) => c.concept_a_uuid === "1.2")!;
    const data = safety.proposal_a.changes[0]!.data;
    expect(data["gl:status"]).toBe("valid");
    expect(data["gl:domain"]).toEqual(wire["gl:domain"]);
    expect(data["gl:related"]).toHaveLength(2);

    const files = changesToFiles(safety.proposal_a.changes);
    const [head] = parseNaiveMultiDoc(files[0]!.content) as Record<string, unknown>[];
    expect(head!.related).toEqual([
      { type: "supersedes", ref: { source: "vim-2007", id: "1.2" } },
      { type: "exact_match", ref: { source: "urn:oiml:pub:v:1:2022", id: "1.03" }, content: { eng: "safety (of a device)" } },
    ]);
  });

  it("falls back to the register id as the related ref source when no manifest declares a datasetUri", async () => {
    const { env, r2 } = makeEnv();
    r2.objects.delete("builds/b1/site/vocab/data/viml-2022/manifest.json");
    const body = await (await get(env, "?register=vim-2012&target=viml-2022")).json() as {
      candidates: { concept_a_uuid: string; related_entry_a: { ref: { source: string } } }[];
    };
    const safety = body.candidates.find((c) => c.concept_a_uuid === "1.2")!;
    expect(safety.related_entry_a.ref.source).toBe("viml-2022");
  });

  it("alignmentProposal uses the other side's datasetUri when given (repository convention: URN ref source)", () => {
    const proposal = alignmentProposal(
      candidate, "a",
      { register: "vim-2012", target: "viml-2022", datasetUri: { a: "urn:oiml:pub:v:2:2012", b: "urn:oiml:pub:v:1:2022" } },
      undefined, wireOf("1.2", "eng", "safety"),
    );
    const related = (proposal.changes[0]!.data["gl:related"] as Record<string, unknown>[])[0]!;
    expect(related["gl:ref"]).toEqual({ "gl:source": "urn:oiml:pub:v:1:2022", "gl:id": "1.03" });
    const files = changesToFiles(proposal.changes);
    const [head] = parseNaiveMultiDoc(files[0]!.content) as Record<string, unknown>[];
    expect(head!.related).toEqual([
      { type: "exact_match", ref: { source: "urn:oiml:pub:v:1:2022", id: "1.03" }, content: { eng: "safety (of a device)" } },
    ]);
  });

  it("omits proposal payloads (honestly, with a note) when the served wire document is missing", async () => {
    const { env } = makeEnv();
    delete (env as unknown as Record<string, unknown>).ARTIFACTS;
    const body = await (await get(env, "?register=vim-2012&target=viml-2022")).json() as {
      candidates: { concept_a_uuid: string; proposal_a?: unknown; proposal_b?: unknown }[];
      notes: string[];
    };
    expect(body.candidates.length).toBeGreaterThan(0);
    expect(body.candidates.every((c) => c.proposal_a === undefined && c.proposal_b === undefined)).toBe(true);
    expect(body.notes.join(" ")).toContain("proposal payload(s) omitted");
  });
});

describe("OpenAPI + /docs + changelog carry the route", () => {
  const doc = openapiDocument("https://local") as {
    info: { version: string };
    paths: Record<string, { get?: { parameters?: { name: string; required?: boolean }[]; responses: Record<string, unknown> } }>;
    components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
  };

  it("documents GET /v1/alignment/candidates with its parameters, responses and schemas", () => {
    const op = doc.paths["/v1/alignment/candidates"]?.get;
    expect(op).toBeDefined();
    const required = Object.fromEntries((op!.parameters ?? []).map((p) => [p.name, p.required]));
    expect(required).toMatchObject({ register: true, target: true, lang: false, limit: false, cursor: false, min_score: false });
    expect(op!.responses["200"]).toBeDefined();
    expect(op!.responses["400"]).toBeDefined();
    expect(op!.responses["404"]).toBeDefined();
    expect(op!.responses["429"]).toBeDefined();
    const report = doc.components.schemas.AlignmentCandidatesReport;
    expect(report?.required).toEqual(expect.arrayContaining(["register", "target", "candidates", "next_cursor", "sampled", "limit"]));
    const candidate = doc.components.schemas.AlignmentCandidate;
    expect(candidate?.required).toEqual(expect.arrayContaining(["concept_a_uuid", "concept_b_uuid", "term", "suggested_type", "source"]));
  });

  it("the /docs explorer embeds the alignment path (grouped under Search & Ask)", async () => {
    const { env } = makeEnv();
    const res = await dispatch(new Request("https://local/docs"), env, new URL("https://local/docs"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("/v1/alignment/candidates");
    expect(html).toContain("(search|suggest|ask|alignment)");
  });

  it("the changelog carries the additive 1.3.7 entry and the OpenAPI version tracks it", async () => {
    const { env } = makeEnv();
    const res = await dispatch(new Request("https://local/changelog"), env, new URL("https://local/changelog"));
    const body = await res.json() as { releases: { version: string; changes: { note: string }[] }[] };
    expect(body.releases[0]!.version).toBe(doc.info.version);
    expect(body.releases[0]!.version).toBe("1.3.7");
    expect(body.releases[0]!.changes.map((c) => c.note).join(" ")).toContain("/v1/alignment/candidates");
  });

  it("the MCP server card lists alignment_candidates", () => {
    const card = JSON.parse(readFileSync(new URL("../public/mcp-server-card.json", import.meta.url), "utf8")) as { tools: string[] };
    expect(card.tools).toContain("alignment_candidates");
  });
});
