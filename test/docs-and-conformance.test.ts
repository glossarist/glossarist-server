// Tests for GET /docs (zero-CDN interactive API explorer) and GET /conformance
// Turtle rendering (guarding against the single-character string-spread bug).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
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

function makeEnv(seed = ""): Env {
  const db = new SqliteD1();
  if (seed) db.db.exec(seed);
  return { DB: db as unknown as Env["DB"] } as unknown as Env;
}

describe("GET /docs interactive API explorer", () => {
  it("renders a zero-CDN HTML explorer embedding the live OpenAPI 3.1 spec", async () => {
    const env = makeEnv(`
      INSERT INTO meta(key, value) VALUES ('site_config', '{"title":"Acme Vocab","branding":{"primaryColor":"#004996"}}');
    `);
    const res = await dispatch(new Request("https://vocab.example.org/docs"), env, new URL("https://vocab.example.org/docs"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<title>Acme Vocab — API Explorer</title>");
    expect(html).toContain("--accent:#004996");
    // Embeds the full OpenAPI spec without external script/stylesheet CDNs.
    expect(html).not.toMatch(/https?:\/\/[^"'\s]*(cdn|unpkg|jsdelivr|googleapis)/i);
    const specMatch = html.match(/<script id="openapi-spec" type="application\/json">([\s\S]*?)<\/script>/);
    expect(specMatch).toBeTruthy();
    const spec = JSON.parse(specMatch![1]);
    expect(spec.openapi).toMatch(/^3\.1\./);
    expect(spec.paths["/v1/registers"]).toBeDefined();
    expect(spec.paths["/docs"]).toBeDefined();
  });

  it("uses neutral hostname defaults when site_config is absent", async () => {
    const res = await dispatch(new Request("https://neutral.example/docs"), makeEnv(), new URL("https://neutral.example/docs"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>neutral.example — API Explorer</title>");
  });
});

describe("GET /conformance Turtle serialization", () => {
  it("emits valid multi-line Turtle triples rather than character-per-line spread", async () => {
    const env = makeEnv(`
      INSERT INTO meta(key, value) VALUES ('build_id', 'b-1'), ('lineage_coverage', '0.5');
    `);
    const res = await dispatch(
      new Request("https://vocab.example.org/conformance", { headers: { accept: "text/turtle" } }),
      env,
      new URL("https://vocab.example.org/conformance"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/turtle");
    const ttl = await res.text();
    expect(ttl).toContain("@prefix cc: <https://glossarist.org/vocab/conformance#> .");
    expect(ttl).toContain('cc:class [ dct:identifier "sparql-subset" ; cc:status "pass"');
    expect(ttl.trim().endsWith(".")).toBe(true);
    // Regression guard: the old string-spread bug produced >2000 single-char lines.
    expect(ttl.split("\n").length).toBeLessThan(40);
  });
});
