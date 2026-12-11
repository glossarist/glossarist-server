// The origin root home page: a human front door for the vocabulary systems,
// rendered live from the register catalog (D1), with the staff-facing ask box
// deep-linking into the browser's ask view. Dispatch-level tests against the
// real route table and an in-memory SQLite shaped like D1.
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
    // Bound parameters reach the statement: stmt.all(...args) with no argument
    // would run an unbound query.
    const run = (...args: unknown[]) => {
      const rows = (stmt.all as (...a: unknown[]) => unknown[])(...args) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    const bound = (...args: unknown[]) => ({ all: () => run(...args), first: async () => (await run(...args)).first, run: () => run(...args) });
    return { bind: bound, all: () => run(), first: async () => (await run()).first, run: () => run() };
  }
}

function makeEnv(seed: string): Env {
  const db = new SqliteD1();
  db.db.exec(seed);
  return { DB: db as unknown as Env["DB"] } as unknown as Env;
}

const SEED = `
  INSERT INTO registers(id, title, subtitle, concept_count, edition, series, languages, uri_base) VALUES
    ('viml-2022', 'OIML V 1:2022', NULL, 135, '2022', 'viml', '["eng","fra"]', 'https://vocab.oimlsmart.org/vocab'),
    ('si-units', 'SI Units <test>', NULL, 126, NULL, 'si-units', '["eng","fra"]', 'https://vocab.oimlsmart.org/vocab'),
    ('cie-2020', 'CIE S 017:2020 ILV', 'mirror', 1347, '2020', 'cie', '["eng"]', 'https://www.glossarist.org');
  INSERT INTO meta(key, value) VALUES ('build_id', 'b-test-1'), ('generated_at', '2026-12-06T00:00:00Z');
`;

const get = async (env: Env, path = "/") => dispatch(new Request(`https://local${path}`, { method: "GET" }), env, new URL(`https://local${path}`));

describe("home page (origin root)", () => {
  it("serves 200 text/html with the register catalog rendered live", async () => {
    const res = await get(makeEnv(SEED));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("OIML V 1:2022");
    expect(body).toContain("/vocab/dataset/viml-2022");
    expect(body).toContain("/vocab/dataset/si-units");
    expect(body).toContain("/vocab/dataset/cie-2020");
    // Live counts, not hardcoded
    expect(body).toContain("1,608");
    // The staff-facing systems: ontology, SHACL, ask, SPARQL, agents, trust
    expect(body).toContain("/ontologies/gloss-shacl");
    expect(body).toContain("/vocab/ask");
    expect(body).toContain("/vocab/sparql");
    expect(body).toContain("/vocab/agents");
    expect(body).toContain("/conformance");
    expect(body).toContain("/dcat");
    // The ask box deep-links into the browser's ask view
    expect(body).toContain('action="/vocab/ask"');
    expect(body).toContain('name="q"');
  });

  it("mounts the house shell's machinery and styles from its tokens, same-origin only", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    // The shell's stylesheet carries the base layer, logo-pair swap, focus
    // ring, semantic variables and the Plex/Fraunces type stacks; the kit is
    // self-hosted. No CDN, and no platform-theme override block any more.
    expect(body).toContain('<link rel="stylesheet" href="/shell/tokens.css">');
    expect(body).toContain('<link rel="stylesheet" href="/fonts/fonts.css">');
    expect(body).not.toContain("'Inter'");
    expect(body).not.toContain("--color-paper: #f0eae2");
    expect(body).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(body).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)="https?:\/\//);
    // The page declares only its chrome literals, mapped to the palette.
    expect(body).toContain("--h1: #001e41");
    expect(body).toContain("--h1: #dde9fc");
    expect(body).toContain("--chrome-border: rgba(221, 210, 189, 0.6)");
    expect(body).toContain("--chrome: rgba(10, 22, 40, 0.8)");
    // The header carries the OIML globe mark and the footer the vocabulary
    // lockup, both through the shell's logo-pair classes, served from this origin.
    expect(body).toContain('<img class="logo-light mark" src="/brand/oiml-logo_globe-light.svg"');
    expect(body).toContain('<img class="logo-dark mark" src="/brand/oiml-logo_globe-dark.svg"');
    expect(body).toContain('<img class="logo-light foot-badge" src="/brand/oiml-logo_vocab-light.svg"');
    expect(body).toContain('<img class="logo-dark foot-badge" src="/brand/oiml-logo_vocab-dark.svg"');
  });

  it("carries the theme contract: a persisted light/dark preference on <html>", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    // The FOUC bootstrap and the toggle use the platform's storage key; the
    // effective mode still rides the `dark` class on <html>.
    expect(body).toContain("localStorage.getItem(\"oiml-smart-theme\")");
    expect(body).toContain("data-theme-toggle");
    expect(body).toContain("classList.add(\"dark\")");
    // A skip link and the mobile menu, like every shell page.
    expect(body).toContain('class="skip" href="#main"');
    expect(body).toContain('id="mobile-menu"');
    expect(body).toContain("data-menu-button");
  });

  it("is named for the property, the house way", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    expect(body).toContain("<title>OIML SMART Vocabulary</title>");
    expect(body).not.toContain("Vocabulary Systems");
    expect(body).not.toContain(">OIML Vocabularies<");
    // The masthead is the mark and the wordmark; the hostname lives in the footer.
    expect(body).toMatch(/<a class="brand" href="\/" aria-label="OIML SMART Vocabulary — home">[\s\S]*?<span class="brand-name">OIML SMART Vocabulary<\/span><\/a>/);
    expect(body).toContain("canonical base <code>vocab.oimlsmart.org/vocab</code>");
  });

  it("teaches usage: a how-to section with working example links", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    expect(body).toContain("How to use this site");
    expect(body).toContain("Find a term");
    expect(body).toContain("Compare editions");
    expect(body).toContain("/vocab/dataset/viml-2022/concept/1.01");
    expect(body).toContain("/vocab/dataset/vim-2012/diff/vim-1984/vim-2012");
    expect(body).toContain("/vocab/search");
    expect(body).toContain("/vocab/proposals");
    // The page describes a service — it references no external proposal or audience.
    expect(body).not.toContain("proposal to");
    expect(body).not.toContain("announcement");
  });

  it("escapes register content from the database", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    expect(body).not.toContain("SI Units <test>");
    expect(body).toContain("SI Units &lt;test&gt;");
  });

  it("groups registers by series with the CIE mirror labelled as such", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    expect(body).toContain("International Lighting Vocabulary (mirror)");
    expect(body).toContain("International Vocabulary of Metrology (OIML V 1)");
  });

  it("renders honestly with an empty catalog", async () => {
    const res = await get(makeEnv("INSERT INTO meta(key, value) VALUES ('build_id', 'b0');"));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("No build has been ingested yet");
    expect(body).not.toContain("undefined");
    expect(body).not.toContain("NaN");
  });

  it("answers HEAD without a body", async () => {
    const res = await dispatch(new Request("https://local/", { method: "HEAD" }), makeEnv(SEED), new URL("https://local/"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("describes GET / in the OpenAPI document", async () => {
    const { openapiDocument } = await import("../src/openapi.js");
    const doc = openapiDocument("https://test.local") as Record<string, any>;
    expect(doc.paths["/"]?.get?.summary).toBeTruthy();
  });
});
