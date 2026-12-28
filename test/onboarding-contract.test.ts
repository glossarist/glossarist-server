// Guard rails for the deployment-agnostic onboarding contract:
// 1. Core golden cases (the default suite any new user runs) must never
//    carry reference-tenant literals — those belong in suite: "oiml" only.
// 2. The bundled GLOSS ontology artifacts exist so a fresh clone can ingest
//    and serve /ontologies/* without cloning another repository.
// 3. The example wrangler config parses cleanly via parseWranglerConfig.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MCP_TOOL_SCHEMAS } from "glossarist-mcp";
import { ALIGNMENT_CANDIDATES_TOOL, REGISTER_FEED_TOOL, SEARCH_ALL_TOOL } from "../src/mcp.js";
import { parseWranglerConfig } from "../scripts/lib/deployment-config.mjs";

const ROOT = resolve(new URL("..", import.meta.url).pathname);

describe("onboarding contract", () => {
  it("keeps core golden cases free of reference-tenant literals", () => {
    const spec = JSON.parse(readFileSync(resolve(ROOT, "test/golden-cases.json"), "utf8"));
    const core = spec.cases.filter((c: { suite?: string }) => c.suite !== "oiml");
    expect(core.length).toBeGreaterThanOrEqual(25);
    const forbidden = /\b(oiml|viml|vim-\d{4}|jcgm|biml|ampere|mesurage|si-units|cie)\b|vocab\.oimlsmart\.org/i;
    for (const c of core) {
      const serialized = JSON.stringify(c);
      expect(serialized, `core golden case "${c.name}" leaks tenant data`).not.toMatch(forbidden);
    }
  });

  it("bundles the four canonical GLOSS ontology artifacts", () => {
    for (const file of ["gloss.ttl", "gloss.jsonld", "gloss-shacl.ttl", "gloss-shacl.jsonld"]) {
      const p = resolve(ROOT, "ontologies", file);
      expect(existsSync(p), `missing bundled ontology ${file}`).toBe(true);
      expect(readFileSync(p, "utf8").length).toBeGreaterThan(1000);
    }
  });

  it("ships a valid neutral wrangler.example.jsonc template", () => {
    const text = readFileSync(resolve(ROOT, "wrangler.example.jsonc"), "utf8");
    const dep = parseWranglerConfig(text);
    expect(dep.mounts).toEqual(["vocab"]);
    expect(dep.browserMount).toBe("vocab");
    expect(dep.canonicalOrigin).toBe("https://vocab.example.org");
    expect(dep.db).toBe("my-vocab-glossarist");
    expect(dep.bucket).toBe("my-vocab-artifacts");
    expect(text).not.toMatch(/oimlsmart|glossarist-artifacts|19e11de1|3b2f36d4/i);
  });

  it("keeps static public/ assets free of tenant branding and hostnames", () => {
    const forbidden = /\b(oiml|viml|jcgm|biml|cie)\b|oimlsmart\.org/i;
    for (const file of ["asyncapi.json", "mcp-server-card.json", "profile.ttl"]) {
      const text = readFileSync(resolve(ROOT, "public", file), "utf8");
      expect(text, `public/${file} leaks tenant branding`).not.toMatch(forbidden);
    }
  });

  it("the MCP server card lists exactly the tools the server exposes (package tools + server-owned tools)", () => {
    const card = JSON.parse(readFileSync(resolve(ROOT, "public/mcp-server-card.json"), "utf8"));
    expect([...card.tools].sort()).toEqual([...MCP_TOOL_SCHEMAS.map((t) => t.name), SEARCH_ALL_TOOL.name, REGISTER_FEED_TOOL.name, ALIGNMENT_CANDIDATES_TOOL.name].sort());
    const embedded = JSON.parse(readFileSync(resolve(ROOT, "node_modules/glossarist-mcp/package.json"), "utf8"));
    expect(card.version).toBe(embedded.version);
    expect(card.package.version).toBe(embedded.version);
  });
});
