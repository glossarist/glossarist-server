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
  -- The entry the front door shows. French is inserted first: the card must
  -- still list English before French.
  INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('viml-2022', '1.01', 'legal metrology', 'valid', 'legal metrology');
  INSERT INTO designations(register, uuid, lang, designation) VALUES
    ('viml-2022', '1.01', 'fra', 'métrologie légale <test>'),
    ('viml-2022', '1.01', 'eng', 'legal metrology');
  INSERT INTO definitions(register, uuid, lang, definition) VALUES
    ('viml-2022', '1.01', 'eng', 'practice and process of applying statutory and regulatory structure and enforcement to metrology'),
    ('viml-2022', '1.01', 'fra', 'pratique et processus consistant à appliquer à la métrologie une structure législative et réglementaire');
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

  it("carries the OIML SMART tokens and loads its fonts same-origin only", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    // One font kit, shared with the /vocab/ build and served from this origin.
    expect(body).toContain('<link rel="stylesheet" href="/vocab/fonts/fonts.css">');
    expect(body).toContain("'IBM Plex Sans'");
    expect(body).toContain("'Fraunces'");
    // No font CDN and no third-party stylesheet or script of any kind.
    expect(body).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(body).not.toMatch(/<(?:script|link)[^>]+(?:src|href)="https?:\/\//);
    // Brand Blue is the light accent and Sky Blue the dark one; the text on the
    // accent is a token so it clears WCAG AA in both themes.
    expect(body).toContain("--accent: #004996");
    // The header carries the OIML globe mark (the brand guide's mark below 64px),
    // and the footer the vocabulary lockup, both swapped by color scheme and
    // served from this origin — never hotlinked.
    expect(body).toContain('<source srcset="/brand/oiml-logo_globe-dark.svg" media="(prefers-color-scheme: dark)">');
    expect(body).toContain('<img class="mark" src="/brand/oiml-logo_globe-light.svg" alt="" width="32" height="32">');
    expect(body).toContain('<source srcset="/brand/oiml-logo_vocab-dark.svg" media="(prefers-color-scheme: dark)">');
    expect(body).toContain('<img class="badge" src="/brand/oiml-logo_vocab-light.svg" alt="OIML SMART Vocabulary" width="120" height="120">');
    expect(body).not.toMatch(/<img[^>]+src="https?:\/\//);
    expect(body).toContain("--accent: #61b4ff");
    expect(body).toContain("color: var(--on-accent)");
    expect(body).toContain("a:focus-visible, button:focus-visible");
  });

  it("is named for the vocabularies, with no hostname glued to the wordmark", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    expect(body).toContain("<title>OIML Vocabularies — International Vocabularies of Metrology</title>");
    expect(body).not.toContain("Vocabulary Systems");
    // The masthead is the mark and the wordmark; the hostname lives in the footer.
    expect(body).toMatch(/<a class="brand" href="\/">[\s\S]*?<span>OIML Vocabularies<\/span>\s*<\/a>/);
    expect(body).toContain("Canonical base <code>vocab.oimlsmart.org/vocab</code>");
  });

  it("shows a real entry from the register beside the question box", async () => {
    const body = await (await get(makeEnv(SEED))).text();
    const card = body.slice(body.indexOf('<aside class="entry"'), body.indexOf("</aside>"));
    expect(card).toContain("OIML V 1:2022 · 1.01");
    expect(card).toContain('<span class="status">valid</span>');
    expect(card).toContain("practice and process of applying statutory and regulatory structure");
    // English is listed before French whatever the storage order; register text is escaped.
    expect(card.indexOf('lang="en"')).toBeGreaterThan(-1);
    expect(card.indexOf('lang="en"')).toBeLessThan(card.indexOf('lang="fr"'));
    expect(card).toContain("métrologie légale &lt;test&gt;");
    expect(card).not.toContain("légale <test>");
    expect(card).toContain('href="/vocab/dataset/viml-2022/concept/1.01"');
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
    expect(body).not.toContain('<aside class="entry"');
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
