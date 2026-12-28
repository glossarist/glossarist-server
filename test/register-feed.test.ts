// GET /v1/registers/{id}/feed (#243): the register's Atom 1.0 change feed
// served from the ingested build — the build's data/<id>/feed.xml under the
// same immutable build prefix the static site serves from — plus its JSON
// projection, the 404 problem for a build without a feed (never synthesized),
// and the discovery surfaces that advertise it (/dcat, /llms.txt, MCP
// register_feed, OpenAPI).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import { feedFormat, parseAtomFeed } from "../src/register-feed.js";
import { openapiDocument } from "../src/openapi.js";
import { mcpEndpoint, REGISTER_FEED_TOOL } from "../src/mcp.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const run = (...args: unknown[]) => {
      const rows = (stmt.all as (...a: unknown[]) => unknown[])(...args) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    const bound = (...args: unknown[]) => ({ all: () => run(...args), first: async () => (await run(...args)).first, run: () => run() });
    return { bind: bound, all: () => run(), first: async () => (await run()).first, run: () => run() };
  }
}

const BUILD = "b2026-12-28-v1";
const FEED_XML = readFileSync(new URL("./fixtures/register-feed.xml", import.meta.url), "utf8");
const FEED_KEY = `builds/${BUILD}/site/vocab/data/vim-2012/feed.xml`;

/** The emitter's timestamp for the build (meta.generated_at). */
const GENERATED_AT = "2026-12-28T01:47:30.000Z";
const UPLOADED = new Date("2026-12-28T02:00:00.000Z");

type StoredObjects = Record<string, { body: string; uploaded?: Date }>;

function makeEnv(opts: { objects?: StoredObjects; build?: string | null; mounts?: string } = {}): Env {
  const {
    objects = { [FEED_KEY]: { body: FEED_XML, uploaded: UPLOADED } },
    build = BUILD,
    mounts = "vocab",
  } = opts;
  const db = new SqliteD1();
  db.db.exec(`
    INSERT INTO registers(id, title, uri_base, languages, concept_count) VALUES
      ('vim-2012', 'International Vocabulary of Metrology', 'https://vocab.example.org', '["eng","fra"]', 120),
      ('cie-2020', 'CIE vocabulary', 'https://vocab.example.org', '["eng"]', 42);
  `);
  if (build) db.db.exec(`INSERT INTO meta(key, value) VALUES ('build_id', '${build}'), ('generated_at', '${GENERATED_AT}');`);
  const bucket = {
    get: async (key: string) => {
      const o = objects[key];
      return o ? { body: o.body, text: async () => o.body, uploaded: o.uploaded } : null;
    },
    head: async (key: string) => (objects[key] ? { key } : null),
  };
  return {
    DB: db as unknown as Env["DB"],
    ARTIFACTS: bucket as unknown as Env["ARTIFACTS"],
    SITE_MOUNTS: mounts,
    BROWSER_MOUNT: mounts.split(",")[0],
    CANONICAL_ORIGIN: "https://vocab.example.org",
  } as unknown as Env;
}

function get(env: Env, path: string, headers: Record<string, string> = {}): Promise<Response> {
  const url = new URL(`https://vocab.example.org${path}`);
  return dispatch(new Request(url, { headers }), env, url);
}

describe("parseAtomFeed (the emitter's feed.xml shape)", () => {
  const feed = parseAtomFeed(FEED_XML);

  it("reads the feed-level fields before the first entry", () => {
    expect(feed.id).toBe("https://vocab.example.org/data/vim-2012/feed.xml");
    expect(feed.title).toBe("International Vocabulary of Metrology");
    expect(feed.updated).toBe("2026-12-28T01:47:30.000Z");
    expect(feed.alternate).toBe("https://vocab.example.org/vocab/dataset/vim-2012");
    expect(feed.entries).toHaveLength(2);
  });

  it("reads each entry's id, title, updated, alternate and enclosures", () => {
    const [first, second] = feed.entries;
    expect(first!.id).toBe("https://vocab.example.org/vim-2022/");
    // the XML entity the emitter escapes is decoded back to text
    expect(first!.title).toBe("Quantities & units (2022)");
    expect(first!.updated).toBe("2026-12-01T00:00:00Z");
    expect(first!.alternate).toBe("https://vocab.example.org/vocab/dataset/vim-2022");
    expect(first!.enclosures).toEqual([
      { href: "https://vocab.example.org/vocab/data/vim-2022/vim-2022.csv", type: "text/csv", length: 4096 },
      { href: "https://vocab.example.org/vocab/data/vim-2022/vim-2022.ttl", type: "text/turtle", length: 1024 },
    ]);
    expect(second!.id).toBe("https://vocab.example.org/vim-2012/");
    expect(second!.enclosures).toEqual([
      { href: "https://vocab.example.org/vocab/data/vim-2012/vim-2012.jsonld", type: "application/ld+json", length: null },
    ]);
  });

  it("treats anything outside the emitted shape as absent — never invents entries", () => {
    expect(parseAtomFeed("<feed></feed>")).toMatchObject({ id: null, title: null, updated: null, alternate: null, entries: [] });
  });
});

describe("feedFormat (content negotiation)", () => {
  it("Atom is the native form: atom+xml, the generic XML types, a browser Accept, */*, or no Accept at all", () => {
    expect(feedFormat(null)).toBe("atom");
    expect(feedFormat("")).toBe("atom");
    expect(feedFormat("*/*")).toBe("atom");
    expect(feedFormat("application/atom+xml")).toBe("atom");
    expect(feedFormat("application/xml")).toBe("atom");
    expect(feedFormat("text/xml; charset=utf-8")).toBe("atom");
    expect(feedFormat("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")).toBe("atom");
  });

  it("application/json picks the parsed projection; anything else is refused", () => {
    expect(feedFormat("application/json")).toBe("json");
    expect(feedFormat("application/json, */*;q=0.1")).toBe("json");
    expect(feedFormat("text/turtle")).toBeNull();
    expect(feedFormat("application/ld+json")).toBeNull();
    expect(feedFormat("text/html")).toBeNull();
  });
});

describe("GET /v1/registers/{id}/feed — the ingested build's feed", () => {
  it("serves data/<id>/feed.xml byte-for-byte as application/atom+xml; charset=utf-8", async () => {
    const res = await get(makeEnv(), "/v1/registers/vim-2012/feed");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    expect(await res.text()).toBe(FEED_XML);
    // the feed's own rel="alternate" names the register's dataset page
    expect(res.headers.get("link")).toBe('<https://vocab.example.org/vocab/dataset/vim-2012>; rel="alternate"');
    expect(res.headers.get("vary")).toBe("accept");
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    // ETag is the content hash withConditional computes for every API route;
    // Last-Modified is when the bucket object was written.
    expect(res.headers.get("etag")).toMatch(/^"[0-9a-f]+"$/);
    expect(res.headers.get("last-modified")).toBe(UPLOADED.toUTCString());
  });

  it("304s on If-None-Match with the feed's ETag", async () => {
    const env = makeEnv();
    const first = await get(env, "/v1/registers/vim-2012/feed");
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();
    const second = await get(env, "/v1/registers/vim-2012/feed", { "if-none-match": etag });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
    expect(second.headers.get("etag")).toBe(etag);
    expect(second.headers.get("link")).toBe('<https://vocab.example.org/vocab/dataset/vim-2012>; rel="alternate"');
  });

  it("falls back to the build's generated_at for Last-Modified when the bucket object carries no write time", async () => {
    const env = makeEnv({ objects: { [FEED_KEY]: { body: FEED_XML } } });
    const res = await get(env, "/v1/registers/vim-2012/feed");
    expect(res.headers.get("last-modified")).toBe(new Date(GENERATED_AT).toUTCString());
  });

  it("accepts application/xml and text/xml as the feed too", async () => {
    const env = makeEnv();
    for (const accept of ["application/xml", "text/xml", "application/atom+xml"]) {
      const res = await get(env, "/v1/registers/vim-2012/feed", { accept });
      expect(res.status, accept).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    }
  });

  it("negotiates application/json to the parsed entries", async () => {
    const res = await get(makeEnv(), "/v1/registers/vim-2012/feed", { accept: "application/json" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("link")).toBe('<https://vocab.example.org/vocab/dataset/vim-2012>; rel="alternate"');
    const body = await res.json() as {
      register: string; build: string; updated: string;
      entries: { id: string; title: string; updated: string; alternate: string; enclosures: { href: string; type: string; length: number | null }[] }[];
    };
    expect(body.register).toBe("vim-2012");
    expect(body.build).toBe(BUILD);
    expect(body.updated).toBe("2026-12-28T01:47:30.000Z");
    expect(body.entries).toEqual([
      {
        id: "https://vocab.example.org/vim-2022/",
        title: "Quantities & units (2022)",
        updated: "2026-12-01T00:00:00Z",
        alternate: "https://vocab.example.org/vocab/dataset/vim-2022",
        enclosures: [
          { href: "https://vocab.example.org/vocab/data/vim-2022/vim-2022.csv", type: "text/csv", length: 4096 },
          { href: "https://vocab.example.org/vocab/data/vim-2022/vim-2022.ttl", type: "text/turtle", length: 1024 },
        ],
      },
      {
        id: "https://vocab.example.org/vim-2012/",
        title: "International Vocabulary of Metrology (2012)",
        updated: "2026-04-15T00:00:00Z",
        alternate: "https://vocab.example.org/vocab/dataset/vim-2012",
        enclosures: [
          { href: "https://vocab.example.org/vocab/data/vim-2012/vim-2012.jsonld", type: "application/ld+json", length: null },
        ],
      },
    ]);
  });

  it("refuses other formats with the API's 406 problem (never rewrites them)", async () => {
    const res = await get(makeEnv(), "/v1/registers/vim-2012/feed", { accept: "text/turtle" });
    expect(res.status).toBe(406);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = await res.json() as { type: string; status: number };
    expect(body.type).toBe("https://glossarist.org/problems/format_not_offered");
    expect(body.status).toBe(406);
  });

  it("answers the register routes' 404 problem for an unknown register", async () => {
    const res = await get(makeEnv(), "/v1/registers/does-not-exist/feed");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = await res.json() as { type: string; title: string; detail: string };
    expect(body.type).toBe("https://glossarist.org/problems/unknown_register");
    expect(body.title).toBe("Unknown register");
    expect(body.detail).toBe("does-not-exist");
  });

  it("answers feed-not-available naming the build when the build carries no feed — never synthesizes one", async () => {
    const res = await get(makeEnv({ objects: {} }), "/v1/registers/vim-2012/feed");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = await res.json() as { type: string; title: string; detail: string; status: number };
    expect(body.type).toBe("https://glossarist.org/problems/feed-not-available");
    expect(body.status).toBe(404);
    expect(body.detail).toContain(BUILD);
    expect(body.detail).toContain("data/vim-2012/feed.xml");
    // no Atom body rides along
    expect(JSON.stringify(body)).not.toContain("<feed");
  });

  it("answers 503 not_ingested when no build exists", async () => {
    const res = await get(makeEnv({ build: null, objects: {} }), "/v1/registers/vim-2012/feed");
    expect(res.status).toBe(503);
    const body = await res.json() as { type: string };
    expect(body.type).toBe("https://glossarist.org/problems/not_ingested");
  });

  it("finds a feed in a secondary mount of a multi-tenant deployment", async () => {
    const env = makeEnv({
      mounts: "vocab,cie",
      objects: { [`builds/${BUILD}/site/cie/data/cie-2020/feed.xml`]: { body: FEED_XML, uploaded: UPLOADED } },
    });
    const res = await get(env, "/v1/registers/cie-2020/feed");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FEED_XML);
  });

  it("falls back to the carrying mount's dataset page for the Link header when the feed has no alternate", async () => {
    const xml = FEED_XML.replace(/<link rel="alternate" type="text\/html" href="[^"]*"\/>\n {2}<author>/, "<author>");
    const env = makeEnv({ objects: { [FEED_KEY]: { body: xml, uploaded: UPLOADED } } });
    const res = await get(env, "/v1/registers/vim-2012/feed");
    expect(res.status).toBe(200);
    expect(res.headers.get("link")).toBe('<https://vocab.example.org/vocab/dataset/vim-2012>; rel="alternate"');
  });
});

describe("Discovery — /dcat carries the feed distribution", () => {
  async function dcatJson(env: Env): Promise<string> {
    const res = await get(env, "/dcat", { accept: "application/json" });
    expect(res.status).toBe(200);
    return JSON.stringify(await res.json());
  }

  it("emits a dcat:distribution with mediaType application/atom+xml for a register that has a feed", async () => {
    const body = await dcatJson(makeEnv());
    expect(body).toContain("https://vocab.example.org/v1/registers/vim-2012/feed");
    expect(body).toContain("https://vocab.example.org/dcat#dist/vim-2012/feed");
    expect(body).toContain("application/atom+xml");
    expect(body).toContain("https://www.iana.org/assignments/media-types/application/atom+xml");
  });

  it("emits no feed distribution for a register the build has no feed for", async () => {
    const body = await dcatJson(makeEnv());
    // cie-2020 is in the catalog, but its feed must not be advertised
    expect(body).toContain("https://vocab.example.org/dcat#dataset/cie-2020");
    expect(body).not.toContain("https://vocab.example.org/v1/registers/cie-2020/feed");
    expect(body).not.toContain("dcat#dist/cie-2020/feed");
  });

  it("emits no feed distribution at all when the build carries no feed", async () => {
    const body = await dcatJson(makeEnv({ objects: {} }));
    expect(body).not.toContain("/feed");
    expect(body).not.toContain("application/atom+xml");
  });
});

describe("Discovery — /llms.txt lists one feed URL per register with a feed", () => {
  it("lists the feed URL for a register the build has a feed for, and nothing for the rest", async () => {
    const res = await get(makeEnv(), "/llms.txt");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("## Change feeds (Atom 1.0)");
    expect(text).toContain("- [International Vocabulary of Metrology](/v1/registers/vim-2012/feed): one entry per edition, updated at build time");
    expect(text).not.toContain("/v1/registers/cie-2020/feed");
    // the surface pointer is always present
    expect(text).toContain("(/v1/registers/{id}/feed)");
  });

  it("omits the feed section when no register in the build has a feed", async () => {
    const res = await get(makeEnv({ objects: {} }), "/llms.txt");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("## Change feeds");
    expect(text).toContain("/v1/registers/vim-2012/concepts?limit=50");
  });
});

describe("MCP register_feed tool", () => {
  async function mcp(env: Env, payload: unknown): Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }> {
    const res = await mcpEndpoint(new Request("https://local/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }), env);
    expect(res.status).toBe(200);
    return res.json() as Promise<{ result: { tools?: { name: string; inputSchema: Record<string, unknown> }[]; content?: { type: string; text: string }[]; isError?: boolean } }>;
  }

  it("tools/list advertises register_feed with a bounded schema alongside the package tools", async () => {
    const body = await mcp(makeEnv(), { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const tools = body.result.tools ?? [];
    const tool = tools.find((t) => t.name === "register_feed");
    expect(tool).toBeDefined();
    expect(tool!.name).toBe(REGISTER_FEED_TOOL.name);
    expect(tool!.inputSchema.required).toEqual(["register"]);
    expect(tool!.inputSchema.additionalProperties).toBe(false);
    expect(tools.some((t) => t.name === "search_concepts")).toBe(true);
    expect(tools.some((t) => t.name === "search_all")).toBe(true);
  });

  it("returns the parsed entries for a register with a feed", async () => {
    const body = await mcp(makeEnv(), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "register_feed", arguments: { register: "vim-2012" } },
    });
    expect(body.result.isError).toBe(false);
    const out = JSON.parse(body.result.content?.[0]?.text ?? "{}") as {
      register: string; build: string; entries: { id: string; title: string; enclosures: unknown[] }[];
    };
    expect(out.register).toBe("vim-2012");
    expect(out.build).toBe(BUILD);
    expect(out.entries).toHaveLength(2);
    expect(out.entries[0]).toMatchObject({ id: "https://vocab.example.org/vim-2022/", title: "Quantities & units (2022)" });
    expect(out.entries[0]!.enclosures).toHaveLength(2);
  });

  it("refuses honestly when register is missing", async () => {
    const body = await mcp(makeEnv(), {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "register_feed", arguments: {} },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content?.[0]?.text).toContain("register is required");
  });

  it("refuses honestly for an unknown register", async () => {
    const body = await mcp(makeEnv(), {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "register_feed", arguments: { register: "nope" } },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content?.[0]?.text).toContain('unknown register "nope"');
  });

  it("refuses honestly when the build carries no feed — naming the build, never synthesizing", async () => {
    const body = await mcp(makeEnv({ objects: {} }), {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "register_feed", arguments: { register: "vim-2012" } },
    });
    expect(body.result.isError).toBe(true);
    const text = body.result.content?.[0]?.text ?? "";
    expect(text).toContain(BUILD);
    expect(text).toContain("carries no Atom feed");
    expect(text).not.toContain("<feed");
  });
});

describe("OpenAPI + /docs carry the route", () => {
  const doc = openapiDocument("https://local") as {
    info: { version: string };
    paths: Record<string, { get?: { parameters?: { name: string; required?: boolean }[]; responses: Record<string, unknown> } }>;
    components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
  };

  it("documents GET /v1/registers/{id}/feed with the negotiation outcomes and the RegisterFeed schema", () => {
    const op = doc.paths["/v1/registers/{id}/feed"]?.get;
    expect(op).toBeDefined();
    expect(op!.parameters?.find((p) => p.name === "id")?.required).toBe(true);
    expect(op!.responses["200"]).toBeDefined();
    expect(op!.responses["404"]).toBeDefined();
    expect(op!.responses["406"]).toBeDefined();
    expect(op!.responses["503"]).toBeDefined();
    const schema = doc.components.schemas.RegisterFeed;
    expect(schema?.required).toEqual(["register", "build", "entries"]);
    expect(schema?.properties).toMatchObject({ register: expect.anything(), build: expect.anything(), updated: expect.anything(), entries: expect.anything() });
  });

  it("the /docs explorer embeds the feed path in its openapi-spec payload", async () => {
    const res = await get(makeEnv(), "/docs");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("/v1/registers/{id}/feed");
    // and the explorer's Accept selector can try the Atom representation
    expect(html).toContain('"application/atom+xml"].forEach');
  });

  it("the changelog carries the additive 1.3.6 entry", async () => {
    const res = await get(makeEnv(), "/changelog");
    const body = await res.json() as { releases: { version: string; changes: { note: string }[] }[] };
    // the newest release tracks the OpenAPI version; the feed entry stays in
    // the history after later additive releases
    expect(body.releases[0]!.version).toBe(doc.info.version);
    const entry = body.releases.find((r) => r.version === "1.3.6");
    expect(entry).toBeDefined();
    expect(entry!.changes.map((c) => c.note).join(" ")).toContain("/v1/registers/{id}/feed");
  });
});
