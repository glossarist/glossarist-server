// The origin root home page: a human front door for the vocabulary registers,
// rendered live from the register catalog (D1) and the deployment's
// site-config (D1 meta `site_config`, written at ingest). The shared source
// carries no client branding: with no configuration the page renders neutral
// defaults; a configured deployment gets its name, marks, palette, type,
// footer and dataset-group labels from its config. Dispatch-level tests
// against the real route table and an in-memory SQLite shaped like D1.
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

function makeEnv(seed: string, extra: Partial<Env> = {}): Env {
  const db = new SqliteD1();
  db.db.exec(seed);
  return { DB: db as unknown as Env["DB"], ...extra } as unknown as Env;
}

const REGISTERS = `
  INSERT INTO registers(id, title, subtitle, concept_count, edition, series, languages, uri_base) VALUES
    ('example-2022', 'Example V 1:2022', NULL, 135, '2022', 'example', '["eng","fra"]', 'https://example.org/vocab'),
    ('units-test', 'Units <test>', NULL, 126, NULL, 'units', '["eng","fra"]', 'https://example.org/vocab'),
    ('mirror-2020', 'Mirror ILV', 'mirror', 1347, '2020', 'mirror', '["eng"]', 'https://example.org/mirror');
  INSERT INTO meta(key, value) VALUES ('build_id', 'b-test-1'), ('generated_at', '2026-12-06T00:00:00Z');
`;

// A deployment-shaped site-config fixture — the wire format the build emits
// (camelCase, concept-browser's schema plus the front-door extensions).
const CONFIG = {
  title: "Example Vocabulary",
  description: "The example deployment's governed terminology.",
  copyright: "Example content © Example Org",
  branding: {
    basePath: "/vocab",
    primaryColor: "#004996",
    darkPrimaryColor: "#89b4ef",
    fontCss: "/vocab/fonts/fonts.css",
    logo: { light: "/vocab/logos/mark-light.svg", dark: "/vocab/logos/mark-dark.svg", alt: "Example" },
    footerLogo: { light: "/vocab/logos/badge-light.svg", dark: "/vocab/logos/badge-dark.svg", alt: "Example Vocabulary" },
    ownerName: "Example Org",
    ownerUrl: "https://example.org",
    fonts: { title: { family: "Example Serif", category: "serif" }, body: { family: "Example Sans", category: "sans-serif" } },
    themeLight: { paper: "#faf6ee", ink: "#0a1628", inkMuted: "#6b7a92", rule: "#ddd2bd", paperRaised: "#f5ede0" },
    themeDark: { paper: "#0a1628", ink: "#f5efe4", inkMuted: "#8d9bb4", rule: "#1f3357", paperRaised: "#18294a" },
  },
  features: { poweredBy: { message: "Powered by Example", url: "https://example.org/powered" } },
  social: { github: "https://github.com/example" },
  footerNav: [{ label: "About", route: "https://example.org/about" }],
  datasetGroups: [
    { id: "example", label: "Example series" },
    { id: "units", label: "Units series" },
    { id: "mirror", label: "Mirror series" },
  ],
};

const SEED_CONFIGURED = `${REGISTERS}
  INSERT INTO meta(key, value) VALUES ('site_config', '${JSON.stringify(CONFIG).replace(/'/g, "''")}');
`;

const get = async (env: Env, path = "/") => dispatch(new Request(`https://local${path}`, { method: "GET" }), env, new URL(`https://local${path}`));

describe("home page — neutral defaults (no site_config)", () => {
  it("serves 200 text/html with the register catalog rendered live and no client branding", async () => {
    const res = await get(makeEnv(REGISTERS));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain("Example V 1:2022");
    // The browser links carry no base path when none is configured and no
    // browser mount is declared
    expect(body).toContain("/dataset/example-2022");
    expect(body).toContain("1,608");
    // Neutral defaults: the hostname is the name, system type, no marks
    expect(body).toContain("<title>local</title>");
    expect(body).not.toContain("<img");
    expect(body).not.toContain("font_css");
    // The theme key matches the browser's, and the palette is the neutral one
    expect(body).toContain('localStorage.getItem("theme")');
    expect(body).toContain("--color-paper:#ffffff");
  });

  it("groups registers by series with neutral fallback labels", async () => {
    const body = await (await get(makeEnv(REGISTERS))).text();
    expect(body).toContain('<h3 class="series">example</h3>');
    expect(body).toContain('<h3 class="series">units</h3>');
  });

  it("falls back to the deployment's browser mount when site_config omits basePath", async () => {
    const body = await (await get(makeEnv(REGISTERS, { SITE_MOUNTS: "glossary" }))).text();
    expect(body).toContain('href="/glossary/"');
    expect(body).toContain('action="/glossary/search"');
    expect(body).toContain('/glossary/dataset/example-2022');
  });

  it("reads top-level basePath directly from site_config without branding.basePath", async () => {
    const minimal = `${REGISTERS}
      INSERT INTO meta(key, value) VALUES ('site_config', '${JSON.stringify({ title: "Minimal", basePath: "/terms/" }).replace(/'/g, "''")}');
    `;
    const body = await (await get(makeEnv(minimal, { SITE_MOUNTS: "vocab" }))).text();
    expect(body).toContain('href="/terms/"');
    expect(body).toContain('/terms/dataset/example-2022');
  });
});

describe("home page — a configured deployment", () => {
  it("renders the deployment's name, marks, palette, type and base paths from site_config", async () => {
    const body = await (await get(makeEnv(SEED_CONFIGURED, { ASK_ENABLED: "true" }))).text();
    expect(body).toContain("<title>Example Vocabulary</title>");
    expect(body).toContain('<span class="brand-name">Example Vocabulary</span>');
    // The header mark pair, theme-swapped, from the deployment's own URLs
    expect(body).toContain('class="mark logo-light" src="/vocab/logos/mark-light.svg"');
    expect(body).toContain('class="mark logo-dark" src="/vocab/logos/mark-dark.svg"');
    // The font kit is the deployment's
    expect(body).toContain('<link rel="stylesheet" href="/vocab/fonts/fonts.css">');
    // Palette and accent ride the custom properties
    expect(body).toContain("--color-paper:#faf6ee");
    expect(body).toContain("html.dark{--color-paper:#0a1628");
    expect(body).toContain("--color-accent:#004996");
    // Accent fill text is computed, not assumed: #004996 is read by white
    expect(body).toContain("--on-accent:#ffffff");
    // Browser links carry the configured base path; Ask action when ASK_ENABLED=true
    expect(body).toContain('action="/vocab/ask"');
    expect(body).toContain("/vocab/dataset/example-2022");
    // The hero speaks the deployment's description; the type its slots
    expect(body).toContain("The example deployment's governed terminology.");
    expect(body).toContain("--font-title:'Example Serif', Georgia, serif");
  });

  it("renders the deployment's dataset-group labels, footer and credit", async () => {
    const body = await (await get(makeEnv(SEED_CONFIGURED))).text();
    expect(body).toContain('<h3 class="series">Example series</h3>');
    expect(body).toContain('<h3 class="series">Mirror series</h3>');
    expect(body).toContain('<img class="foot-badge logo-light" src="/vocab/logos/badge-light.svg"');
    expect(body).toContain('<a href="https://example.org/about">About</a>');
    expect(body).toContain('<a href="https://example.org">Example Org</a>');
    expect(body).toContain('<a href="https://github.com/example">GitHub</a>');
    expect(body).toContain("Powered by Example");
    expect(body).toContain("Example content © Example Org");
    expect(body).toContain("canonical base <code>https://local/vocab</code>");
  });
});
