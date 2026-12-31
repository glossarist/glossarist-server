// Proposal rendering over the served build artifacts (#256): POST
// /v1/proposals renders the change into the dataset file the PR carries.
// The served build (concept wire JSON + its dataset YAML source copy +
// register manifest) is an in-memory R2 over the real key layout; D1 is
// real SQLite; the GitHub API is a hand-written fetch stub that captures
// the blob the bridge commits. Assertions are on the rendered concept file.
import { describe, expect, it, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createProposal } from "../src/proposals.js";
import { workflowEndpoint } from "../src/workflow.js";
import { parseNaiveMultiDoc } from "./fixtures/naive-yaml.js";
import type { Env } from "../src/types.js";

const TOKEN = "admin-tok";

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

class MemR2 {
  objects = new Map<string, string>();
  async get(key: string) {
    const text = this.objects.get(key);
    if (text === undefined) return null;
    return { json: async () => JSON.parse(text), text: async () => text };
  }
}

type Call = { url: string; method: string; body: unknown };

function fakeGitHub() {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const ok = (obj: unknown) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "GET" && /\/git\/ref\/heads\//.test(url)) return ok({ object: { sha: "base-sha" } });
    if (method === "POST" && url.endsWith("/git/refs")) return ok({});
    if (method === "POST" && url.endsWith("/git/blobs")) return ok({ sha: "blob-sha" });
    if (method === "POST" && url.endsWith("/git/trees")) return ok({ sha: "tree-sha" });
    if (method === "POST" && url.endsWith("/git/commits")) return ok({ sha: "commit-sha" });
    if (method === "PATCH" && /\/git\/refs\/heads\//.test(url)) return ok({});
    if (method === "POST" && url.endsWith("/pulls")) return ok({ html_url: "https://github.com/oimlsmart/vocab/pull/1" });
    throw new Error(`fakeGitHub: unexpected ${method} ${url}`);
  }) as typeof fetch;
  const blobs = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/git/blobs"))
    .map((c) => Buffer.from((c.body as { content: string }).content, "base64").toString("utf8"));
  return { calls, blobs, restore: () => { globalThis.fetch = original; } };
}

const SPEC = {
  rolesAndResponsibilities: { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} },
  "x-glossarist": {
    stateMachine: { stages: [
      { id: "draft", transitions: ["submit", "withdraw"] },
      { id: "submit", transitions: ["accept", "reject", "withdraw"] },
      { id: "accept", transitions: [] },
      { id: "reject", transitions: [] },
      { id: "withdraw", transitions: [] },
    ] },
    identities: { registerOwner: ["owner-sub"], controlBody: ["cb-alice"], proposer: ["prop-carol"] },
  },
};

/** The served dataset YAML source copy of vim-2012 1.2 (the build emits the
 *  source file verbatim next to the wire JSON). */
const SERVED_YAML = `---
data:
  identifier: '1.2'
  localized_concepts:
    eng: aaaaaaaa-0000-4000-8000-000000000001
    fra: aaaaaaaa-0000-4000-8000-000000000002
  domains:
  - concept_id: section-1
    source: urn:oiml:pub:v:2:2012
    ref_type: section
status: valid
id: aaaaaaaa-0000-4000-8000-000000000000
schema_version: '3'
---
data:
  definition:
  - content: state of being free from unacceptable risk
  examples: []
  language_code: eng
  terms:
  - type: expression
    normative_status: preferred
    designation: safety
date_accepted: '2012-01-01T00:00:00+00:00'
id: aaaaaaaa-0000-4000-8000-000000000001
---
data:
  definition:
  - content: état exempt de risque inacceptable
  language_code: fra
  terms:
  - type: expression
    normative_status: preferred
    designation: sécurité
id: aaaaaaaa-0000-4000-8000-000000000002
`;

const SERVED_WIRE = {
  "@context": "https://glossarist.org/ns/context.jsonld",
  "@type": "gl:Concept",
  "gl:identifier": "1.2",
  "gl:status": "valid",
  "gl:schemaVersion": "3",
  "gl:domain": [{ "@type": "gl:ConceptReference", "gl:conceptId": "section-1", "gl:source": "urn:oiml:pub:v:2:2012", "gl:refType": "section" }],
  "gl:localizedConcept": {
    eng: {
      "@type": "gl:LocalizedConcept",
      "gl:languageCode": "eng",
      "gl:entryStatus": "valid",
      "gl:designation": [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "safety" }],
      "gl:definition": [{ "@type": "gl:DetailedDefinition", "gl:content": "state of being free from unacceptable risk" }],
      "gl:dates": [{ "gl:dateType": "accepted", "gl:date": "2012-01-01T00:00:00+00:00" }],
      "gl:references": [{ "@id": "https://example.org/1.1", "gl:term": "risk" }],
    },
    fra: {
      "@type": "gl:LocalizedConcept",
      "gl:languageCode": "fra",
      "gl:designation": [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "sécurité" }],
      "gl:definition": [{ "@type": "gl:DetailedDefinition", "gl:content": "état exempt de risque inacceptable" }],
    },
  },
};

async function seededEnv() {
  const d1 = new SqliteD1();
  const r2 = new MemR2();
  d1.db.exec("INSERT OR REPLACE INTO meta(key, value) VALUES ('build_id', 'b1')");
  d1.db.exec("INSERT INTO registers(id, title) VALUES ('vim-2012', 'VIM 2012')");
  const base = "builds/b1/site/vocab/data/vim-2012";
  r2.objects.set(`${base}/concepts/1.2.json`, JSON.stringify(SERVED_WIRE));
  r2.objects.set(`${base}/concepts/1.2.yaml`, SERVED_YAML);
  r2.objects.set(`${base}/manifest.json`, JSON.stringify({ id: "vim-2012", datasetUri: "urn:oiml:pub:v:2:2012" }));
  const env = {
    DB: d1 as unknown as Env["DB"],
    ARTIFACTS: r2 as unknown as Env["ARTIFACTS"],
    ADMIN_TOKEN: TOKEN,
    GH_TOKEN: "test-token",
    GH_REPOS: JSON.stringify({ "vim-2012": "oimlsmart/vocab#datasets/vim-2012" }),
    SITE_MOUNTS: "vocab",
  } as unknown as Env;
  const wf = await workflowEndpoint(
    new Request("https://x/v1/registers/vim-2012/workflow", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ rolesAndResponsibilities: SPEC.rolesAndResponsibilities, "x-glossarist": SPEC["x-glossarist"] }),
    }),
    env,
    new URL("https://x/v1/registers/vim-2012/workflow"),
  );
  if (wf.status !== 200) throw new Error(`workflow PUT failed: ${wf.status} ${await wf.text()}`);
  return { env, r2, d1 };
}

function proposalReq(body: unknown): Request {
  return new Request("https://x/v1/proposals", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/proposals renders the dataset file from the served build (#256)", () => {
  let fake: ReturnType<typeof fakeGitHub> | null = null;
  afterEach(() => { fake?.restore(); fake = null; });

  it("whole-concept change: keeps storage ids, domains, both localizations; drops gl:references", async () => {
    const { env } = await seededEnv();
    fake = fakeGitHub();
    const data = structuredClone(SERVED_WIRE) as Record<string, unknown>;
    data["gl:related"] = [{ "@type": "gl:RelatedConcept", "gl:relationshipType": "exact_match", "gl:ref": { "gl:source": "urn:oiml:pub:v:1:2022", "gl:id": "0.02" } }];
    const res = await createProposal(proposalReq({ register: "vim-2012", title: "Related", changes: [{ op: "update", uuid: "1.2", data }] }), env);
    expect(res.status).toBe(201);
    const blobs = fake.blobs();
    expect(blobs).toHaveLength(1);
    const docs = parseNaiveMultiDoc(blobs[0]!) as Record<string, unknown>[];
    expect(docs).toHaveLength(3);
    const head = docs[0]!;
    expect(head.id).toBe("aaaaaaaa-0000-4000-8000-000000000000");
    expect(head.status).toBe("valid");
    expect(head.schema_version).toBe("3");
    expect(head.data).toEqual({
      identifier: "1.2",
      localized_concepts: {
        eng: "aaaaaaaa-0000-4000-8000-000000000001",
        fra: "aaaaaaaa-0000-4000-8000-000000000002",
      },
      domains: [{ concept_id: "section-1", source: "urn:oiml:pub:v:2:2012", ref_type: "section" }],
    });
    expect(head.related).toEqual([
      { type: "exact_match", ref: { source: "urn:oiml:pub:v:1:2022", id: "0.02" } },
    ]);
    expect(docs[1]!.id).toBe("aaaaaaaa-0000-4000-8000-000000000001");
    expect(docs[1]!.date_accepted).toBe("2012-01-01T00:00:00+00:00");
    expect((docs[1]!.data as Record<string, unknown>)["gl:references"]).toBeUndefined();
    expect(docs[2]!.id).toBe("aaaaaaaa-0000-4000-8000-000000000002");
    expect((docs[2]!.data as Record<string, unknown>).language_code).toBe("fra");
  });

  it("single-localization change: merged into the served wire, so other languages and concept fields survive", async () => {
    const { env } = await seededEnv();
    fake = fakeGitHub();
    const editedEng = structuredClone(SERVED_WIRE["gl:localizedConcept"].eng) as Record<string, unknown>;
    editedEng["gl:designation"] = [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "safety (edited)" }];
    const res = await createProposal(proposalReq({
      register: "vim-2012",
      title: "Edit eng term",
      changes: [{ op: "update", uuid: "1.2", data: editedEng }],
    }), env);
    expect(res.status).toBe(201);
    const blobs = fake.blobs();
    expect(blobs).toHaveLength(1);
    const docs = parseNaiveMultiDoc(blobs[0]!) as Record<string, unknown>[];
    expect(docs).toHaveLength(3);
    const head = docs[0]!;
    expect(head.id).toBe("aaaaaaaa-0000-4000-8000-000000000000");
    expect(head.data).toEqual({
      identifier: "1.2",
      localized_concepts: {
        eng: "aaaaaaaa-0000-4000-8000-000000000001",
        fra: "aaaaaaaa-0000-4000-8000-000000000002",
      },
      domains: [{ concept_id: "section-1", source: "urn:oiml:pub:v:2:2012", ref_type: "section" }],
    });
    expect(head.status).toBe("valid");
    const engData = docs[1]!.data as Record<string, unknown>;
    expect(engData.terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "safety (edited)" }]);
    expect(docs[2]!.id).toBe("aaaaaaaa-0000-4000-8000-000000000002");
    expect(((docs[2]!.data as Record<string, unknown>).terms as { designation: string }[])[0]!.designation).toBe("sécurité");
  });

  it("without a served build the pure renderer's fallbacks still apply (no identity, no merge)", async () => {
    const { env } = await seededEnv();
    delete (env as unknown as Record<string, unknown>).ARTIFACTS;
    fake = fakeGitHub();
    const res = await createProposal(proposalReq({
      register: "vim-2012",
      title: "Edit eng term",
      changes: [{ op: "update", uuid: "1.2", data: { "gl:languageCode": "eng", "gl:designation": [{ "@type": "gl:Expression", "gl:term": "safety" }] } }],
    }), env);
    expect(res.status).toBe(201);
    const docs = parseNaiveMultiDoc(fake.blobs()[0]!) as Record<string, unknown>[];
    expect(docs).toHaveLength(2);
    expect(docs[0]!.data).toEqual({ identifier: "1.2", localized_concepts: { eng: "1.2" } });
  });
});
