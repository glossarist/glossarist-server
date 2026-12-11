// The origin root: a human front door for the vocabulary registers, rendered
// live from the register catalog. The browser build is compiled under
// /vocab/, and the root also hosts the machine surfaces (/v1, /sparql, /mcp,
// /ontologies, /dcat, …) — so the front door is this page, not a redirect
// into one mount (supersedes the 308 that used to live in site.ts).
//
// The page keeps the OIML SMART house shell's machinery: tokens.css from
// @oimlsmart/site-shell (the base layer, the logo-pair swap, the focus ring,
// the semantic variables), its header / hero / footer anatomy, and its theme
// contract (`dark` on <html>, a persisted preference). Until the shell and
// the smart platform converge on one token set, the values below are the
// platform theme's (smart: Inter, Source Serif 4, cream #f0eae2, slate) —
// declared once here, as variable overrides, so a convergence changes values
// in one place.
import type { Env } from "./types.js";

const LANG_NAMES: Record<string, string> = {
  eng: "English", fra: "French", deu: "German", spa: "Spanish", pol: "Polish",
};

const SERIES_ORDER = ["viml", "vim", "oiml-complete", "si-quantities", "si-units", "si-reference", "cie"];
const SERIES_LABEL: Record<string, string> = {
  viml: "VIML — International Vocabulary of Metrology (OIML V 1)",
  vim: "VIM — International Vocabulary of Basic and General Terms in Metrology (OIML V 2)",
  "oiml-complete": "OIML Complete Vocabulary",
  "si-quantities": "SI — International System of Quantities",
  "si-units": "SI — International System of Units",
  "si-reference": "SI — units and defining constants (crosswalk)",
  cie: "CIE S 017 — International Lighting Vocabulary (mirror)",
};

interface RegisterRow {
  id: string; title: string | null; subtitle: string | null;
  concept_count: number | null; edition: string | null; series: string | null; languages: string | null;
}

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function parseLangs(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

const num = (n: number) => new Intl.NumberFormat("en").format(n);

function registerRow(r: RegisterRow): string {
  const langs = parseLangs(r.languages).map((l) => LANG_NAMES[l] ?? l).join(", ");
  const meta = [
    r.edition ? `${esc(r.edition)} edition` : null,
    `${num(r.concept_count ?? 0)} concepts`,
    langs || null,
  ].filter(Boolean).join(" · ");
  const dl = ["jsonld", "turtle", "csv"].map((f) =>
    `<a class="dl" href="/v1/registers/${esc(r.id)}/exports/${f}">${f === "jsonld" ? "JSON-LD" : f}</a>`,
  ).join("");
  return `<li class="reg-row"><a class="reg-main" href="/vocab/dataset/${esc(r.id)}">
      <span class="reg-name">${esc(r.title ?? r.id)}</span><span class="reg-meta">${meta}</span></a>
    <span class="reg-dls">${dl}</span></li>`;
}

// The icons are the house idioms (24×24, 1.5 stroke), the same glyphs the
// shell header and the platform chrome use.
const ICON = {
  search: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path stroke-linecap="round" d="m21 21-4.35-4.35"/></svg>',
  moon: '<svg class="i icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"/></svg>',
  sun: '<svg class="i icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-4.932 5.893 1.591 1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"/></svg>',
  menu: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5"/></svg>',
  close: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M6 18 18 6M6 6l12 12"/></svg>',
  chevron: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5"/></svg>',
};

const BRAND_MARK = `<img class="logo-light mark" src="/brand/oiml-logo_globe-light.svg" alt="" width="28" height="28"><img class="logo-dark mark" src="/brand/oiml-logo_globe-dark.svg" alt="" width="28" height="28">`;

function header(): string {
  return `<header class="site-header"><div class="head-in">
    <a class="brand" href="/" aria-label="OIML SMART Vocabulary — home">${BRAND_MARK}<span class="brand-name">OIML SMART Vocabulary</span></a>
    <div class="head-end">
      <a class="howto" href="#start">How to use</a>
      <a class="head-cta" href="/vocab/">Open the browser${ICON.chevron}</a>
      <button class="icon-btn" type="button" data-theme-toggle aria-label="Switch to dark mode">${ICON.moon}${ICON.sun}</button>
      <button class="icon-btn menu-btn" type="button" data-menu-button aria-label="Open menu" aria-expanded="false" aria-controls="mobile-menu">${ICON.menu}</button>
    </div>
  </div></header>`;
}

function mobileMenu(): string {
  return `<div class="mobile-menu" id="mobile-menu" hidden role="dialog" aria-modal="true" aria-label="Menu">
    <div class="mm-head">
      <a class="brand" href="/">${BRAND_MARK}<span class="brand-name">OIML SMART Vocabulary</span></a>
      <button class="icon-btn" type="button" data-menu-close aria-label="Close menu">${ICON.close}</button>
    </div>
    <nav class="mm-nav" aria-label="Menu">
      <a href="#start">How to use</a>
      <a href="#registers">Registers</a>
      <a href="#tools">Tools and services</a>
      <a class="mm-cta" href="/vocab/">Open the browser</a>
      <a href="/vocab/ask">Ask</a>
      <a href="/vocab/sparql">SPARQL</a>
      <a href="/vocab/agents">Agents</a>
    </nav>
  </div>`;
}

function footer(meta: Record<string, string>): string {
  const build = meta.build_id ? `${esc(meta.build_id)}${meta.generated_at ? `, ${esc(meta.generated_at)}` : ""}` : "unknown";
  return `<footer class="site-footer"><div class="foot-in">
    <div class="foot-row">
      <img class="logo-light foot-badge" src="/brand/oiml-logo_vocab-light.svg" alt="OIML SMART Vocabulary" width="112" height="112">
      <img class="logo-dark foot-badge" src="/brand/oiml-logo_vocab-dark.svg" alt="OIML SMART Vocabulary" width="112" height="112">
      <span class="foot-links">
        <a href="https://www.oimlsmart.org/about/what-is-smart">About OIML SMART</a>
        <a href="https://www.oiml.org">OIML</a>
        <a href="https://github.com/oimlsmart">GitHub</a>
      </span>
      <span class="foot-note">OIML SMART Vocabulary. Powered by <a href="https://www.ribose.com">Ribose SMART</a>.</span>
    </div>
    <p class="foot-fine">Vocabulary content © OIML/BIML · VIM/VIML text © JCGM/BIPM/ISO as applicable · CIE content © CIE · Software MIT · Build ${build} · canonical base <code>vocab.oimlsmart.org/vocab</code></p>
  </div></footer>`;
}

function howTo(): string {
  const items: [string, string, string, string][] = [
    ["Find a term", "Search in any of the register's languages; each result shows its register, status and definition.", "/vocab/search", "Open Search"],
    ["Read a concept page", "Every concept has its own page: designations in each language, definitions, sources, and its place in the register.", "/vocab/dataset/viml-2022/concept/1.01", "Example: VIML 1.01"],
    ["Ask in plain language", "The answer is composed from the registers themselves and cites the concepts it used.", "/vocab/ask", "Open Ask"],
    ["Compare editions", "Series like VIM and VIML span several editions; pick two to see what was added, changed or removed.", "/vocab/dataset/vim-2012/diff/vim-1984/vim-2012", "Example: VIM 1984 → 2012"],
    ["Download a register", "Each register downloads whole as JSON-LD, Turtle, CSV or a GCR package — lossless, one file.", "#registers", "Jump to the registers"],
    ["Use it from software", "Read the OpenAPI description, query every register over SPARQL, or connect an agent through the Model Context Protocol.", "/openapi.json", "openapi.json"],
    ["Propose a change", "Maintainers work through the proposals workflow: propose, review, accept — every step recorded.", "/vocab/proposals", "Open proposals"],
  ];
  return `<section class="block" id="start">
    <h2 class="label">How to use this site</h2>
    <ol class="rows">${items.map(([title, desc, href, link], i) =>
      `<li class="row"><span class="row-num">${i + 1}</span>
        <span class="row-body"><span class="row-title">${esc(title)}</span><span class="row-desc">${esc(desc)}</span></span>
        <a class="row-link" href="${esc(href)}">${esc(link)}</a></li>`).join("")}</ol>
  </section>`;
}

function tools(): string {
  const items: [string, string, string][] = [
    ["Browse", "The person-readable site: search, concept pages, edition lineage, diffs and groups.", "/vocab/"],
    ["Ontology", "GLOSS — the shared upper vocabulary behind every register, published as OWL.", "/ontologies/gloss"],
    ["SHACL shapes", "The machine-checkable contract for releases; every build is validated against it.", "/ontologies/gloss-shacl"],
    ["REST API", "Register catalogs, concepts, search and bulk exports, described by OpenAPI 3.1.", "/v1/registers"],
    ["SPARQL", "One read-only endpoint across all registers — SELECT, ASK and CONSTRUCT.", "/sparql"],
    ["Ask", "Natural-language questions over the registers, answered by retrieval with citations.", "/vocab/ask"],
    ["Agents", "Tools over the Model Context Protocol, plus machine-readable indexes of the surface.", "/mcp"],
    ["Trust", "Self-checked conformance claims, verifiable credentials, and PROV-O build provenance.", "/conformance"],
    ["Linked data", "A DCAT 3 catalog and dereferenceable IRIs for every concept entry.", "/dcat"],
    ["Curation", "Propose changes through the ISO 19135-style workflow: proposal, review, acceptance.", "/vocab/proposals"],
  ];
  return `<section class="block" id="tools">
    <h2 class="label">Tools and services</h2>
    <ul class="tools">${items.map(([name, desc, href]) =>
      `<li class="tool"><a class="tool-name" href="${esc(href)}">${esc(name)}</a><span class="tool-desc">${esc(desc)}</span></li>`).join("")}</ul>
  </section>`;
}

function renderHome(rows: RegisterRow[], meta: Record<string, string>): string {
  const registers = rows.length;
  const concepts = rows.reduce((n, r) => n + (r.concept_count ?? 0), 0);

  const seriesSeen = new Set(rows.map((r) => r.series ?? ""));
  const seriesKeys = [
    ...SERIES_ORDER.filter((s) => seriesSeen.has(s)),
    ...[...seriesSeen].filter((s) => s && !SERIES_ORDER.includes(s)).sort(),
    ...(seriesSeen.has("") ? [""] : []),
  ];
  const groups = seriesKeys.map((s) => {
    const label = SERIES_LABEL[s] ?? (s || "Other registers");
    return `<h3 class="series">${esc(label)}</h3><ul class="regs">${rows.filter((r) => (r.series ?? "") === s).map(registerRow).join("")}</ul>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="How to use the OIML vocabularies: ${registers} registers and ${num(concepts)} concepts — browse, search, ask questions, compare editions, download data, and connect software through the API, SPARQL or MCP.">
<meta name="theme-color" content="#004996">
<meta name="color-scheme" content="light dark">
<title>OIML SMART Vocabulary</title>
<script>var stored = localStorage.getItem("oiml-smart-theme")
var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
if (stored === "dark" || ((!stored || stored === "system") && prefersDark)) {
  document.documentElement.classList.add("dark")
}</script>
<!-- The house shell's machinery (base layer, logo-pair swap, focus ring, the
     semantic variables), served from this origin; then the self-hosted type. -->
<link rel="stylesheet" href="/shell/tokens.css">
<link rel="stylesheet" href="/fonts/fonts.css">
<style>
  /* The platform theme (smart): Inter for text, Source Serif 4 for headings,
     cream #f0eae2 (light) / slate-900 (dark), brand ramp #004996. Declared as
     overrides of the shell's semantic variables — a convergence of the two
     token sets changes values here and nowhere else. */
  :root {
    --color-paper: #f0eae2; --color-paper-soft: #ffffff; --color-paper-raised: #ffffff; --color-paper-deep: #f8fafc;
    --color-ink: #1e293b; --color-ink-soft: #475569; --color-ink-muted: #5b6b7f;
    --color-rule: #e2e8f0; --color-rule-soft: #f1f5f9;
    --color-accent: #004996; --color-accent-hover: #003a78; --color-accent-soft: rgba(0, 73, 150, 0.08);
    --font-sans: 'Inter', system-ui, -apple-system, sans-serif;
    --font-serif: 'Source Serif 4', Georgia, serif;
    --font-mono: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    /* Platform chrome values (the smart header/footer): the only literals the
       token set does not cover yet. */
    --chrome: rgba(255, 255, 255, 0.8); --chrome-border: rgba(226, 232, 240, 0.6);
    --h1: #001e41; --accent-text: #003a78; --hover-wash: #f1f5f9;
  }
  html.dark {
    color-scheme: dark;
    --color-paper: #0f172a; --color-paper-soft: #1e293b; --color-paper-raised: #1e293b; --color-paper-deep: #001e41;
    --color-ink: #f1f5f9; --color-ink-soft: #cbd5e1; --color-ink-muted: #94a3b8;
    --color-rule: #334155; --color-rule-soft: #1e293b;
    --color-accent: #89b4ef; --color-accent-hover: #bcd3f8; --color-accent-soft: rgba(137, 180, 239, 0.12);
    --chrome: rgba(15, 23, 42, 0.8); --chrome-border: rgba(51, 65, 85, 0.4);
    --h1: #dde9fc; --accent-text: #89b4ef; --hover-wash: rgba(255, 255, 255, 0.05);
  }
  body { background: var(--color-paper); color: var(--color-ink); }
  .skip { position: absolute; left: -999px; top: 0.5rem; z-index: 400; background: var(--color-paper-raised);
    color: var(--color-ink); border: 1px solid var(--color-rule); border-radius: 0.375rem; padding: 0.5rem 1rem; }
  .skip:focus { left: 0.5rem; }
  .i { width: 1rem; height: 1rem; display: block; }

  .site-header { position: sticky; top: 0; z-index: 50; background: var(--chrome);
    -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--chrome-border); }
  .head-in { max-width: 80rem; margin: 0 auto; padding: 0 1rem; height: 3.5rem;
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  @media (min-width: 40rem) { .head-in { padding: 0 1.5rem; } }
  .brand { display: inline-flex; align-items: center; gap: 0.5rem; flex-shrink: 0; text-decoration: none; color: var(--color-ink); min-width: 0; }
  .brand .mark { height: 1.75rem; width: 1.75rem; object-fit: contain; flex-shrink: 0; }
  .brand-name { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  html.dark .brand-name { color: rgba(255, 255, 255, 0.8); }
  .head-end { display: flex; align-items: center; gap: 0.5rem; }
  .howto { display: none; padding: 0.375rem 0.75rem; border-radius: 0.375rem; font-size: 13px; font-weight: 500;
    color: var(--color-ink-soft); text-decoration: none; }
  @media (min-width: 40rem) { .howto { display: inline-flex; align-items: center; } }
  .howto:hover { color: var(--accent-text); background: var(--hover-wash); }
  .head-cta { display: none; align-items: center; gap: 0.375rem; padding: 0.375rem 0.875rem; border-radius: 0.375rem;
    font-size: 14px; font-weight: 500; background: #004996; color: #fff; text-decoration: none; }
  @media (min-width: 40rem) { .head-cta { display: inline-flex; } }
  html.dark .head-cta { background: #89b4ef; color: #001e41; }
  .head-cta:hover { background: #003a78; }
  html.dark .head-cta:hover { background: #bcd3f8; }
  .head-cta .i { width: 0.875rem; height: 0.875rem; }
  .icon-btn { display: inline-flex; align-items: center; justify-content: center; padding: 0.5rem; border: 0;
    border-radius: 0.375rem; background: transparent; color: var(--color-ink-muted); cursor: pointer; }
  .icon-btn:hover { background: var(--hover-wash); color: var(--accent-text); }
  .menu-btn { width: 2.75rem; height: 2.75rem; }
  @media (min-width: 64rem) { .menu-btn { display: none; } }
  .icon-sun { display: none; }
  html.dark .icon-moon { display: none; }
  html.dark .icon-sun { display: block; }

  .mobile-menu { position: fixed; inset: 0; z-index: 300; background: var(--color-paper-soft);
    display: flex; flex-direction: column; }
  .mobile-menu[hidden] { display: none; }
  @media (min-width: 64rem) { .mobile-menu { display: none; } }
  .mm-head { display: flex; align-items: center; justify-content: space-between; height: 3.5rem;
    padding: 0 1rem; border-bottom: 1px solid var(--color-rule); flex-shrink: 0; }
  .mm-nav { flex: 1; overflow-y: auto; padding: 1rem 1rem; display: flex; flex-direction: column; gap: 0.25rem; }
  .mm-nav a { padding: 0.75rem; border-radius: 0.375rem; font-size: 15px; font-weight: 500;
    color: var(--color-ink-soft); text-decoration: none; }
  .mm-nav a:hover { background: var(--hover-wash); color: var(--accent-text); }
  .mm-nav .mm-cta { margin-top: 0.5rem; background: #004996; color: #fff; text-align: center; }
  html.dark .mm-nav .mm-cta { background: #89b4ef; color: #001e41; }

  main { min-height: 60vh; }
  .page { max-width: 48rem; margin: 0 auto; padding: 2.5rem 1.5rem; }
  @media (min-width: 64rem) { .page { padding: 3.5rem 1.5rem; } }
  .hero { margin-bottom: 2.5rem; }
  .hero h1 { font-family: var(--font-serif); font-weight: 700; font-size: 1.875rem; line-height: 1.15;
    letter-spacing: -0.025em; color: var(--h1); margin: 0; }
  @media (min-width: 64rem) { .hero h1 { font-size: 2.25rem; } }
  .hero .lede { margin: 0.75rem 0 0; font-size: 1rem; line-height: 1.6; color: var(--color-ink-muted); max-width: 42rem; }
  .hero-cta { margin-top: 1rem; display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem;
    border-radius: 0.5rem; font-size: 14px; font-weight: 500; background: #004996; color: #fff; text-decoration: none; }
  .hero-cta:hover { background: #003a78; }
  html.dark .hero-cta { background: #89b4ef; color: #001e41; }
  html.dark .hero-cta:hover { background: #bcd3f8; }
  .hero-cta .i { width: 0.875rem; height: 0.875rem; }

  .ask { position: relative; margin: 2rem 0 0; }
  .ask .src { position: absolute; left: 0.875rem; top: 50%; transform: translateY(-50%);
    width: 1.25rem; height: 1.25rem; color: var(--color-ink-muted); pointer-events: none; }
  .ask input { width: 100%; height: 3rem; padding: 0 1rem 0 2.75rem; border-radius: 0.75rem;
    border: 1px solid var(--color-rule); background: var(--color-paper-soft); color: var(--color-ink);
    font: 400 15px/1.4 var(--font-sans); box-shadow: 0 1px 2px rgba(10, 22, 40, 0.05); }
  .ask input::placeholder { color: var(--color-ink-muted); }
  .ask input:focus { outline: none; border-color: #1a6fc2; box-shadow: 0 0 0 3px rgba(26, 111, 194, 0.35); }
  .ask .hint { margin: 0.5rem 0 0 0.25rem; font-size: 12px; color: var(--color-ink-muted); }
  .ask button { position: absolute; right: 0.375rem; top: 0.375rem; height: 2.25rem; padding: 0 0.875rem;
    border: 0; border-radius: 0.5rem; background: #004996; color: #fff; font: 500 13px/1 var(--font-sans); cursor: pointer; }
  .ask button:hover { background: #003a78; }
  html.dark .ask button { background: #89b4ef; color: #001e41; }

  .ladder { list-style: none; margin: 2.5rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
  .ladder .rung { display: flex; gap: 0.75rem; align-items: flex-start; padding: 1rem;
    background: var(--color-paper-raised); border: 1px solid var(--color-rule); border-radius: 0.75rem; }
  .ladder .num { flex-shrink: 0; width: 1.75rem; height: 1.75rem; border-radius: 0.375rem; display: flex;
    align-items: center; justify-content: center; font-size: 13px; font-weight: 600;
    background: var(--color-accent-soft); color: var(--accent-text); }
  html.dark .ladder .num { background: rgba(137, 180, 239, 0.16); color: #dde9fc; }
  .ladder b { display: block; font-size: 14px; font-weight: 600; color: var(--color-ink); }
  .ladder p { margin: 0.25rem 0 0; font-size: 13px; line-height: 1.55; color: var(--color-ink-muted); }
  .ladder .link { font-size: 12px; color: var(--color-ink-muted); padding-left: 3.25rem; }

  .block { margin-top: 3rem; }
  .label { margin: 0 0 0.75rem; font-size: 12px; font-weight: 600; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--color-ink-muted); }
  .series { margin: 1.25rem 0 0.5rem; font-size: 13px; font-weight: 600; color: var(--color-ink-soft); }
  ul.regs, ol.rows, ul.tools { list-style: none; margin: 0; padding: 0; }
  ul.regs { border: 1px solid var(--color-rule); border-radius: 0.75rem; overflow: hidden; background: var(--color-paper-raised); }
  ul.regs .reg-row { display: flex; align-items: baseline; gap: 0.75rem; padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--color-rule-soft); }
  ul.regs .reg-row:last-child { border-bottom: 0; }
  ul.regs .reg-row:hover { background: var(--hover-wash); }
  .reg-main { display: flex; align-items: baseline; gap: 0.75rem; flex: 1; min-width: 0; text-decoration: none; }
  .reg-name { flex-shrink: 0; font-size: 14px; font-weight: 600; color: var(--accent-text); }
  .reg-meta { font-size: 13px; color: var(--color-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reg-dls { display: flex; gap: 0.5rem; flex-shrink: 0; }
  .dl { font-size: 12px; color: var(--accent-text); text-decoration: none; }
  .dl:hover, .reg-main:hover .reg-name { text-decoration: underline; }

  ol.rows { border: 1px solid var(--color-rule); border-radius: 0.75rem; overflow: hidden; background: var(--color-paper-raised); }
  .row { display: flex; align-items: baseline; gap: 0.75rem; padding: 0.875rem 1rem;
    border-bottom: 1px solid var(--color-rule-soft); }
  .row:last-child { border-bottom: 0; }
  .row:hover { background: var(--hover-wash); }
  .row-num { flex-shrink: 0; width: 1.5rem; height: 1.5rem; border-radius: 0.375rem; display: flex;
    align-items: center; justify-content: center; font-size: 11px; font-weight: 600;
    background: var(--color-accent-soft); color: var(--accent-text); }
  html.dark .row-num { background: rgba(137, 180, 239, 0.16); color: #dde9fc; }
  .row-body { min-width: 0; flex: 1; }
  .row-title { display: block; font-size: 14px; font-weight: 600; color: var(--color-ink); }
  .row-desc { display: block; margin-top: 0.125rem; font-size: 13px; line-height: 1.5; color: var(--color-ink-muted); }
  .row-link { flex-shrink: 0; font-size: 13px; color: var(--accent-text); text-decoration: none; }
  .row-link:hover { text-decoration: underline; }

  ul.tools { display: grid; grid-template-columns: 1fr; gap: 0.25rem 2rem; }
  @media (min-width: 48rem) { ul.tools { grid-template-columns: 1fr 1fr; } }
  .tool { padding: 0.5rem 0; border-bottom: 1px solid var(--color-rule-soft); }
  .tool-name { font-size: 14px; font-weight: 600; color: var(--accent-text); text-decoration: none; margin-right: 0.5rem; }
  .tool-name:hover { text-decoration: underline; }
  .tool-desc { font-size: 13px; color: var(--color-ink-muted); }

  .site-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; margin-top: 3.5rem; }
  html.dark .site-footer { background: #001e41; border-top-color: #001230; }
  .foot-in { max-width: 80rem; margin: 0 auto; padding: 1.25rem 1.5rem 1.5rem; }
  .foot-row { display: flex; flex-direction: column; align-items: center; gap: 0.75rem; text-align: center; }
  @media (min-width: 48rem) { .foot-row { flex-direction: row; justify-content: space-between; text-align: left; } }
  .foot-badge { width: 6.5rem; height: 6.5rem; opacity: 0.95; }
  .foot-links { display: flex; gap: 1rem; font-size: 12px; }
  .foot-links a, .foot-note a { color: var(--color-ink-muted); text-decoration: none; }
  .foot-links a:hover, .foot-note a:hover { color: var(--color-ink-soft); }
  .foot-note { font-size: 12px; color: var(--color-ink-muted); }
  .foot-fine { margin: 1rem 0 0; padding-top: 0.75rem; border-top: 1px solid var(--color-rule-soft);
    font-size: 11.5px; line-height: 1.6; color: var(--color-ink-muted); }
  html.dark .site-footer, html.dark .site-footer a, html.dark .foot-fine { color: #cbd5e1; }
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${header()}
${mobileMenu()}
<main id="main"><div class="page">
  <section class="hero">
    <h1>OIML SMART Vocabulary</h1>
    <p class="lede">The governed terminology across OIML publications: the VIML and VIM edition lineage, the
    OIML Complete Vocabulary, the SI quantities and units and the CIE International Lighting Vocabulary —
    every concept with its own page, a stable address and downloadable data.</p>
    <a class="hero-cta" href="#start">New here? Read how to use the site${ICON.chevron}</a>
  </section>

  <form class="ask" action="/vocab/ask" method="get" role="search">
    <span class="src">${ICON.search}</span>
    <input id="q" name="q" type="search" autocomplete="off" aria-label="Ask a question"
      placeholder="Ask a question, or search for a term…">
    <button type="submit">Ask</button>
    <p class="hint">Answers come from the registers themselves, with citations back to the concepts.</p>
  </form>

  <ol class="ladder">
    <li class="rung"><span class="num">1</span><div><b>The editions</b>
      <p>VIML 1968–2022, VIM 1984–2012, the OIML Complete Vocabulary, the SI and the CIE vocabulary — ${registers} registers, each compiled from its authoritative publication.</p></div></li>
    <li class="link">↓ each edition is served as</li>
    <li class="rung"><span class="num">2</span><div><b>Entries</b>
      <p>${num(concepts)} concepts, every one a record with its designations in each language, its definition, the edition and clause it came from, and its relations.</p></div></li>
    <li class="link">↓ every entry is reachable through</li>
    <li class="rung"><span class="num">3</span><div><b>Surfaces</b>
      <p>The browser, the REST API, SPARQL, MCP for agents, whole-register exports, and verifiable credentials — one base: <code>vocab.oimlsmart.org</code>.</p></div></li>
  </ol>

  ${howTo()}

  <section class="block" id="registers">
    <h2 class="label">The registers</h2>
    ${registers === 0 ? `<p class="lede">No build has been ingested yet — the register catalog is empty.</p>` : groups}
  </section>

  ${tools()}
</div></main>
${footer(meta)}
<script>
(function () {
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  var KEY = 'oiml-smart-theme';
  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function apply() {
    var s = stored();
    var dark = s === 'dark' || ((!s || s === 'system') && mq.matches);
    document.documentElement.classList.toggle('dark', dark);
    var t = document.querySelector('[data-theme-toggle]');
    if (t) t.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  var t = document.querySelector('[data-theme-toggle]');
  if (t) t.addEventListener('click', function () {
    var dark = document.documentElement.classList.contains('dark');
    try { localStorage.setItem(KEY, dark ? 'light' : 'dark'); } catch (e) {}
    apply();
  });
  if (mq.addEventListener) mq.addEventListener('change', function () { if (!stored() || stored() === 'system') apply(); });
  apply();

  var b = document.querySelector('[data-menu-button]'), m = document.getElementById('mobile-menu');
  function setMenu(open) {
    if (!m || !b) return;
    m.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    b.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    document.documentElement.style.overflow = open ? 'hidden' : '';
  }
  if (b && m) {
    b.addEventListener('click', function () { setMenu(m.hidden); });
    m.addEventListener('click', function (e) {
      if (e.target.closest('[data-menu-close]') || e.target.closest('a')) setMenu(false);
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !m.hidden) setMenu(false); });
  }
})();
</script>
</body>
</html>`;
}

export async function homePage(req: Request, env: Env): Promise<Response> {
  const [catalog, metaRows] = await Promise.all([
    env.DB.prepare(
      "SELECT id, title, subtitle, concept_count, edition, series, languages FROM registers ORDER BY series, edition",
    ).all() as Promise<{ results: unknown }>,
    env.DB.prepare(
      "SELECT key, value FROM meta WHERE key IN ('build_id','generated_at')",
    ).all() as Promise<{ results: unknown }>,
  ]);

  const html = renderHome(
    (catalog.results as RegisterRow[]) ?? [],
    Object.fromEntries(((metaRows.results as { key: string; value: string }[]) ?? []).map((r) => [r.key, r.value])),
  );
  return new Response(req.method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
