// Federated search gateway (I2.1 first slice): merge/rank/dedupe,
// per-corpus errors and timeouts, missing/empty SEARCH_CORPORA, the REST
// route, OpenAPI presence, and the MCP search_all tool.
//
// Network is exercised through a stubbed global fetch (the same seam the
// egress suite uses); descriptors point at https origins so the real
// egressFetch allow-list runs end to end.
import { afterEach, describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import { openapiDocument } from "../src/openapi.js";
import { mcpEndpoint, SEARCH_ALL_TOOL } from "../src/mcp.js";
import { parseSearchCorpora, searchAll, type SearchAllResult } from "../src/search-all.js";
import type { Env } from "../src/types.js";

const originalFetch = globalThis.fetch;

type FetchCall = { url: string; init?: RequestInit };

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function isUrl(url: string, host: string, pathname?: string): boolean {
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.hostname === host &&
    (pathname === undefined || parsed.pathname === pathname);
}

const DESCRIPTORS = [
  { id: "vocab", name: "Vocab", url: "https://vocab.example.org" },
  { id: "publications", name: "Publications", url: "https://pubs.example.org", searchPath: "/api/search" },
];

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("searchAll — merge, rank, dedupe", () => {
  it("normalizes vocab and generic hits, dedupes by corpus+id, and ranks scored results first", async () => {
    const calls = stubFetch((url) => {
      if (isUrl(url, "vocab.example.org", "/v1/search")) {
        return jsonResponse({
          query: "quantity",
          hits: [
            { register: "vim-2012", uuid: "1.1", identifier: "1.1", designation: "quantity", lang: "eng" },
            { register: "vim-2012", uuid: "1.1", identifier: "1.1", designation: "quantity", lang: "fra" },
            { register: "vim-2012", uuid: "1.9", identifier: "1.9", designation: "quantity kind", lang: "eng" },
          ],
        });
      }
      if (isUrl(url, "pubs.example.org", "/api/search")) {
        return jsonResponse({
          results: [
            { id: "pub-1", title: "OIML D 1", url: "https://pubs.example.org/pub-1", snippet: "Guidance", citation: "OIML D 1:2020 §4", score: 0.8 },
            { id: "pub-2", title: "OIML V 2", score: 0.2 },
          ],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const out = await searchAll({}, { q: "quantity", descriptors: DESCRIPTORS });

    expect(calls.map((c) => c.url).sort()).toEqual([
      "https://pubs.example.org/api/search?q=quantity&limit=20",
      "https://vocab.example.org/v1/search?q=quantity&limit=20",
    ]);
    expect(out.query).toBe("quantity");
    expect(out.corpora).toEqual([
      { id: "vocab", status: "ok", count: 2 },
      { id: "publications", status: "ok", count: 2 },
    ]);
    expect(out.count).toBe(4);
    expect(out.results.map((r) => `${r.corpus}:${r.id}`)).toEqual([
      "publications:pub-1",
      "publications:pub-2",
      "vocab:vim-2012:1.1",
      "vocab:vim-2012:1.9",
    ]);
    expect(out.results[0]).toMatchObject({
      corpus: "publications",
      id: "pub-1",
      title: "OIML D 1",
      url: "https://pubs.example.org/pub-1",
      snippet: "Guidance",
      citation: "OIML D 1:2020 §4",
      score: 0.8,
    });
    const vocabHit = out.results.find((r) => r.corpus === "vocab")!;
    expect(vocabHit).toMatchObject({
      id: "vim-2012:1.1",
      title: "quantity",
      citation: "vim-2012 1.1",
    });
  });

  it("interleaves unscored corpora round-robin, independent of completion order", async () => {
    stubFetch(async (url) => {
      if (isUrl(url, "vocab.example.org")) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return jsonResponse({
          hits: [
            { register: "r", uuid: "a1", designation: "a1" },
            { register: "r", uuid: "a2", designation: "a2" },
          ],
        });
      }
      return jsonResponse({ results: [{ id: "b1", title: "b1" }, { id: "b2", title: "b2" }] });
    });

    const out = await searchAll({}, { q: "x", descriptors: DESCRIPTORS });
    expect(out.results.map((r) => `${r.corpus}:${r.id}`)).toEqual([
      "vocab:r:a1",
      "publications:b1",
      "vocab:r:a2",
      "publications:b2",
    ]);
  });

  it("dedupes within a corpus but keeps the same id across different corpora", async () => {
    stubFetch((url) => isUrl(url, "vocab.example.org")
      ? jsonResponse({ results: [{ id: "shared", title: "from vocab" }, { id: "shared", title: "duplicate vocab" }] })
      : jsonResponse({ results: [{ id: "shared", title: "from pubs" }] }));

    const out = await searchAll({}, { q: "shared", descriptors: DESCRIPTORS });
    expect(out.results.map((r) => `${r.corpus}:${r.id}:${r.title}`)).toEqual([
      "vocab:shared:from vocab",
      "publications:shared:from pubs",
    ]);
    expect(out.corpora.map((c) => c.count)).toEqual([1, 1]);
  });

  it("applies limit after merge/rank/dedupe and forwards it to each corpus", async () => {
    const calls = stubFetch(() => jsonResponse({
      results: [{ id: "a", title: "a" }, { id: "b", title: "b" }, { id: "c", title: "c" }],
    }));

    const out = await searchAll({}, { q: "x", descriptors: [DESCRIPTORS[0]], limit: 2 });
    expect(out.results.map((r) => r.id)).toEqual(["a", "b"]);
    expect(out.count).toBe(2);
    expect(out.corpora).toEqual([{ id: "vocab", status: "ok", count: 3 }]);
    expect(calls[0].url).toBe("https://vocab.example.org/v1/search?q=x&limit=2");
  });
});

describe("searchAll — honest per-corpus failures", () => {
  it("reports an HTTP failure for one corpus while another returns results", async () => {
    stubFetch((url) => {
      if (isUrl(url, "vocab.example.org")) return new Response("boom", { status: 503 });
      return jsonResponse({ results: [{ id: "p1", title: "ok" }] });
    });

    const out = await searchAll({}, { q: "ampere", descriptors: DESCRIPTORS });
    expect(out.corpora).toEqual([
      { id: "vocab", status: "error", count: 0, error: "HTTP 503" },
      { id: "publications", status: "ok", count: 1 },
    ]);
    expect(out.results).toEqual([{ corpus: "publications", id: "p1", title: "ok" }]);
    expect(out.count).toBe(1);
  });

  it("reports a timeout for one corpus while another returns results", async () => {
    stubFetch((url, init) => {
      if (isUrl(url, "vocab.example.org")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        });
      }
      return jsonResponse({ results: [{ id: "p1", title: "ok" }] });
    });

    const out = await searchAll({}, { q: "ampere", descriptors: DESCRIPTORS, timeoutMs: 25 });
    expect(out.corpora).toEqual([
      { id: "vocab", status: "timeout", count: 0, error: "timed out after 25ms" },
      { id: "publications", status: "ok", count: 1 },
    ]);
    expect(out.results).toEqual([{ corpus: "publications", id: "p1", title: "ok" }]);
  });

  it("turns a network rejection and a non-https descriptor into per-corpus errors", async () => {
    const calls = stubFetch(() => { throw new Error("connect ECONNREFUSED"); });

    const out = await searchAll({}, {
      q: "x",
      descriptors: [
        { id: "net", name: "Net", url: "https://net.example.org" },
        { id: "insecure", name: "Insecure", url: "http://insecure.example.org" },
      ],
    });
    expect(out.corpora).toEqual([
      { id: "net", status: "error", count: 0, error: "connect ECONNREFUSED" },
      { id: "insecure", status: "error", count: 0, error: "invalid corpus url (an https url on one origin is required)" },
    ]);
    expect(calls.length).toBe(1);
    expect(out.results).toEqual([]);
    expect(out.count).toBe(0);
  });

  it("reports invalid JSON and unrecognized response shapes as per-corpus errors", async () => {
    stubFetch((url) => {
      if (isUrl(url, "vocab.example.org")) return new Response("not json", { status: 200 });
      return jsonResponse({ something: "else" });
    });
    const out = await searchAll({}, { q: "x", descriptors: DESCRIPTORS });
    expect(out.corpora).toEqual([
      { id: "vocab", status: "error", count: 0, error: "invalid JSON response" },
      { id: "publications", status: "error", count: 0, error: "unrecognized response shape (no results array)" },
    ]);
    expect(out.results).toEqual([]);
  });
});

describe("searchAll — configuration and filtering", () => {
  it("missing, empty, or malformed SEARCH_CORPORA yields empty corpora with an honest note", async () => {
    stubFetch(() => { throw new Error("no fetch expected"); });

    const unset = await searchAll({}, { q: "ampere" });
    expect(unset).toEqual({
      query: "ampere",
      corpora: [],
      results: [],
      count: 0,
      note: "no search corpora configured (SEARCH_CORPORA unset)",
    });

    const empty = await searchAll({ SEARCH_CORPORA: "[]" }, { q: "ampere" });
    expect(empty.corpora).toEqual([]);
    expect(empty.results).toEqual([]);
    expect(empty.note).toContain("empty");

    const malformed = await searchAll({ SEARCH_CORPORA: "{not json" }, { q: "ampere" });
    expect(malformed.corpora).toEqual([]);
    expect(malformed.note).toContain("not valid JSON");
  });

  it("reads SEARCH_CORPORA from env, filters by corpus id, and flags unknown ids", async () => {
    const calls = stubFetch((url) => {
      if (isUrl(url, "pubs.example.org", "/api/search")) {
        return jsonResponse({ results: [{ id: "p1", title: "ok" }] });
      }
      throw new Error(`unexpected ${url}`);
    });

    const env = { SEARCH_CORPORA: JSON.stringify(DESCRIPTORS) } as unknown as Pick<Env, "SEARCH_CORPORA">;
    const out = await searchAll(env, { q: "ampere", corpora: ["publications", "missing"], limit: 5 });
    expect(calls.map((c) => c.url)).toEqual(["https://pubs.example.org/api/search?q=ampere&limit=5"]);
    expect(out.corpora).toEqual([
      { id: "publications", status: "ok", count: 1 },
      { id: "missing", status: "unconfigured", count: 0, error: "unknown corpus (not configured in SEARCH_CORPORA)" },
    ]);
    expect(out.results).toEqual([{ corpus: "publications", id: "p1", title: "ok" }]);
  });

  it("parseSearchCorpora skips invalid and duplicate descriptors with a note", () => {
    const parsed = parseSearchCorpora(JSON.stringify([DESCRIPTORS[0], DESCRIPTORS[0], { id: "bad" }]));
    expect(parsed.descriptors).toEqual([DESCRIPTORS[0]]);
    expect(parsed.note).toContain("skipped 2");
  });

  it("refuses an empty query without touching the network", async () => {
    stubFetch(() => { throw new Error("no fetch expected"); });
    const out = await searchAll({}, { q: "   ", descriptors: DESCRIPTORS });
    expect(out).toEqual({ query: "", corpora: [], results: [], count: 0, note: "q is required" });
  });
});

describe("GET /v1/search/all route", () => {
  it("serves the federated JSON response through dispatch", async () => {
    const calls = stubFetch((url) => {
      if (isUrl(url, "vocab.example.org")) {
        return jsonResponse({
          hits: [{ register: "vim-2012", uuid: "1.1", identifier: "1.1", designation: "quantity" }],
        });
      }
      return jsonResponse({ results: [{ id: "p1", title: "pub" }] });
    });
    const env = { SEARCH_CORPORA: JSON.stringify(DESCRIPTORS) } as unknown as Env;
    const url = new URL("https://local/v1/search/all?q=quantity&corpora=vocab&limit=3");
    const res = await dispatch(new Request(url), env, url);
    expect(res.status).toBe(200);
    const body = await res.json() as SearchAllResult;
    expect(body.query).toBe("quantity");
    expect(body.count).toBe(1);
    expect(body.results).toEqual([
      { corpus: "vocab", id: "vim-2012:1.1", title: "quantity", citation: "vim-2012 1.1" },
    ]);
    expect(body.corpora).toEqual([{ id: "vocab", status: "ok", count: 1 }]);
    expect(calls.map((c) => c.url)).toEqual(["https://vocab.example.org/v1/search?q=quantity&limit=3"]);
  });

  it("returns 400 query_required when q is missing", async () => {
    const env = { SEARCH_CORPORA: JSON.stringify(DESCRIPTORS) } as unknown as Env;
    const url = new URL("https://local/v1/search/all");
    const res = await dispatch(new Request(url), env, url);
    expect(res.status).toBe(400);
    const body = await res.json() as { type: string };
    expect(body.type).toBe("https://glossarist.org/problems/query_required");
  });

  it("returns an honest empty result when SEARCH_CORPORA is unset", async () => {
    const env = {} as unknown as Env;
    const url = new URL("https://local/v1/search/all?q=ampere");
    const res = await dispatch(new Request(url), env, url);
    expect(res.status).toBe(200);
    const body = await res.json() as SearchAllResult;
    expect(body).toMatchObject({ query: "ampere", corpora: [], results: [], count: 0 });
    expect(body.note).toContain("SEARCH_CORPORA");
  });
});

describe("OpenAPI 3.1 surface", () => {
  const doc = openapiDocument("https://local") as {
    paths: Record<string, { get?: { parameters?: { name: string; required?: boolean }[]; responses: Record<string, unknown> } }>;
    components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[]; $ref?: string }> };
  };

  it("documents GET /v1/search/all with the unified result schema", () => {
    const op = doc.paths["/v1/search/all"]?.get;
    expect(op).toBeDefined();
    expect(op!.parameters?.find((p) => p.name === "q")?.required).toBe(true);
    expect(op!.parameters?.map((p) => p.name)).toEqual(expect.arrayContaining(["q", "corpora", "limit"]));
    expect(op!.responses["200"]).toBeDefined();
    expect(op!.responses["400"]).toBeDefined();
    const response = doc.components.schemas.FederatedSearchResponse;
    expect(response?.required).toEqual(["query", "corpora", "results", "count"]);
    const result = doc.components.schemas.UnifiedSearchResult;
    expect(result?.properties).toMatchObject({
      corpus: expect.anything(),
      id: expect.anything(),
      title: expect.anything(),
      url: expect.anything(),
      snippet: expect.anything(),
      citation: expect.anything(),
      score: expect.anything(),
    });
  });
});

describe("MCP search_all tool", () => {
  async function mcp(env: Env, payload: unknown): Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }> {
    const res = await mcpEndpoint(new Request("https://local/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }), env);
    expect(res.status).toBe(200);
    return res.json() as Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }>;
  }

  it("tools/list advertises search_all with a bounded schema alongside the package tools", async () => {
    const body = await mcp({} as unknown as Env, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const tools = body.result.tools ?? [];
    const tool = tools.find((t) => t.name === "search_all");
    expect(tool).toBeDefined();
    expect(tool!.name).toBe(SEARCH_ALL_TOOL.name);
    expect(tool!.inputSchema.required).toEqual(["q"]);
    expect(tool!.inputSchema.additionalProperties).toBe(false);
    expect(tool!.inputSchema.properties).toMatchObject({
      limit: { minimum: 1, maximum: 100 },
    });
    expect(tools.some((t) => t.name === "search_concepts")).toBe(true);
  });

  it("refuses honestly when q is missing", async () => {
    const body = await mcp({} as unknown as Env, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search_all", arguments: {} },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content?.[0]?.text).toContain("q is required");
  });

  it("runs the federated search and returns the typed response", async () => {
    stubFetch((url) => {
      if (isUrl(url, "vocab.example.org")) {
        return jsonResponse({ hits: [{ register: "vim-2012", uuid: "1.1", identifier: "1.1", designation: "quantity" }] });
      }
      return jsonResponse({ results: [{ id: "p1", title: "pub" }] });
    });
    const env = { SEARCH_CORPORA: JSON.stringify(DESCRIPTORS) } as unknown as Env;
    const body = await mcp(env, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "search_all", arguments: { q: "quantity", corpora: ["vocab"] } },
    });
    expect(body.result.isError).toBe(false);
    const out = JSON.parse(body.result.content?.[0]?.text ?? "{}") as SearchAllResult;
    expect(out).toMatchObject({ query: "quantity", count: 1 });
    expect(out.results[0]).toMatchObject({ corpus: "vocab", id: "vim-2012:1.1" });
    expect(out.corpora).toEqual([{ id: "vocab", status: "ok", count: 1 }]);
  });
});

describe("corpus envelope shapes", () => {
  it("extracts publications, certificates, terms and resolutions envelopes and aliases fields", async () => {
    const descriptors = [
      { id: "publications", name: "Publications", url: "https://pubs.example.org", searchPath: "/v1/publications" },
      { id: "certificates", name: "Certificates", url: "https://certs.example.org", searchPath: "/v1/certificates" },
      { id: "g18", name: "G18", url: "https://g18.example.org", searchPath: "/v1/terms" },
      { id: "resolutions", name: "Resolutions", url: "https://res.example.org", searchPath: "/v1/resolutions" },
    ];
    stubFetch((url) => {
      if (isUrl(url, "pubs.example.org", "/v1/publications")) {
        return jsonResponse({ publications: [{ slug: "r60", title: "Load cells", url: "https://pubs.example.org/pub/r60", scope: "load cells", urn: "urn:oiml:pub:r:60" }] });
      }
      if (isUrl(url, "certs.example.org", "/v1/certificates")) {
        return jsonResponse({ certificates: [{ id: 2689, num: "R049/2006-GB1-2009.01", name: "Water meters", url: "/v1/certificates/2689" }] });
      }
      if (isUrl(url, "g18.example.org", "/v1/terms")) {
        return jsonResponse({ terms: [{ slug: "repeatability", name: "repeatability", identifier: "d22-1991-14" }] });
      }
      if (isUrl(url, "res.example.org", "/v1/resolutions")) {
        return jsonResponse({ resolutions: [{ slug: "conf-resolution-17-01", urn: "urn:oiml:doc:conf:resolution:17.01", title_eng: "Adoption of the agenda", identifier: "Conference 2025/01" }] });
      }
      throw new Error(`unexpected ${url}`);
    });
    const env = { SEARCH_CORPORA: JSON.stringify(descriptors) };
    const out = await searchAll(env, { q: "meters", limit: 10 });
    expect(out.corpora.every((c) => c.status === "ok" && c.count === 1)).toBe(true);
    expect(out.results.map((r) => r.corpus).sort()).toEqual(["certificates", "g18", "publications", "resolutions"]);
    expect(out.results.find((r) => r.corpus === "resolutions")?.title).toBe("Adoption of the agenda");
    expect(out.results.find((r) => r.corpus === "publications")?.snippet).toBe("load cells");
    expect(out.results.find((r) => r.corpus === "certificates")?.citation).toContain("R049/2006");
  });
});

describe("self vocabulary corpus", () => {
  it("queries the local D1 when the descriptor origin is the canonical origin", async () => {
    const calls = stubFetch(() => { throw new Error("network must not be used for the self corpus"); });
    const db = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: [{ register: "vim-2012", uuid: "1.1", lang: "eng", designation: "quantity", normative_status: "preferred" }] }),
        }),
      }),
    };
    const env = {
      SEARCH_CORPORA: JSON.stringify([{ id: "vocab", name: "Vocab", url: "https://vocab.example.org" }]),
      CANONICAL_ORIGIN: "https://vocab.example.org",
      DB: db,
    } as unknown as Pick<Env, "SEARCH_CORPORA"> & Partial<Pick<Env, "DB" | "CANONICAL_ORIGIN">>;
    const out = await searchAll(env, { q: "quantity" });
    expect(calls.length).toBe(0);
    expect(out.corpora).toEqual([{ id: "vocab", status: "ok", count: 1 }]);
    expect(out.results[0]).toMatchObject({ corpus: "vocab", id: "vim-2012:1.1", title: "quantity" });
  });
});
