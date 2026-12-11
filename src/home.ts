// The origin root: a human front door for the vocabulary registers, rendered
// live from the register catalog. The browser build is compiled under
// /vocab/, and the root also hosts the machine surfaces (/v1, /sparql, /mcp,
// /ontologies, /dcat, …) — so the front door is this page, not a redirect
// into one mount (supersedes the 308 that used to live in site.ts).
import type { Env } from "./types.js";

const LANG_NAMES: Record<string, string> = {
  eng: "English", fra: "French", deu: "German", spa: "Spanish", pol: "Polish",
};
// BCP 47 spellings of the registers' language codes, for lang attributes.
const LANG_TAGS: Record<string, string> = { eng: "en", fra: "fr", deu: "de", spa: "es", pol: "pl" };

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

// The entry the front door shows beside the question box: the current
// edition's first concept. Which entry to show is an editorial choice; its
// text is always read from the register.
const HERO_REGISTER = "viml-2022";
const HERO_UUID = "1.01";

interface RegisterRow {
  id: string; title: string | null; subtitle: string | null;
  concept_count: number | null; edition: string | null; series: string | null; languages: string | null;
}

interface EntryRow { lang: string; designation: string; status: string | null; definition: string | null }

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
  const dl = ["jsonld", "turtle", "csv", "gcr"].map((f) =>
    `<a class="dl" href="/v1/registers/${esc(r.id)}/exports/${f}">${f === "jsonld" ? "JSON-LD" : f === "gcr" ? "GCR" : f}</a>`,
  ).join("");
  const sub = r.subtitle ? `<span class="sub">${esc(r.subtitle)}</span>` : "";
  return `<li><a href="/vocab/dataset/${esc(r.id)}">${esc(r.title ?? r.id)}</a>${sub}
    <span class="meta">${meta}</span><span class="dlrow">${dl}</span></li>`;
}

const CARD = (title: string, body: string, links: [string, string][], note?: string) => `
  <article class="card">
    <h3>${esc(title)}</h3>
    <p>${body}</p>
    <p class="links">${links.map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join("")}</p>
    ${note ? `<p class="note">${note}</p>` : ""}
  </article>`;

function entryCard(entry: EntryRow[], registerTitle: string | null): string {
  const shown = entry.filter((e) => e.designation).slice(0, 4);
  if (shown.length === 0) return "";
  const status = shown.map((e) => e.status).find(Boolean) ?? "unknown";
  const blocks = shown.map((e) => {
    const tag = LANG_TAGS[e.lang] ?? e.lang;
    const def = e.definition ? `<p class="entry-def" lang="${esc(tag)}">${esc(e.definition)}</p>` : "";
    return `<div class="entry-lang"><p class="entry-term" lang="${esc(tag)}">${esc(e.designation)}</p>${def}</div>`;
  }).join("");
  return `<aside class="entry" aria-label="An entry from the register">
    <p class="entry-meta"><span>${esc(registerTitle ?? HERO_REGISTER)} · ${esc(HERO_UUID)}</span><span class="status">${esc(status)}</span></p>
    ${blocks}
    <a class="entry-link" href="/vocab/dataset/${esc(HERO_REGISTER)}/concept/${esc(HERO_UUID)}">Open this entry</a>
  </aside>`;
}

function renderHome(rows: RegisterRow[], meta: Record<string, string>, entry: EntryRow[]): string {
  const registers = rows.length;
  const concepts = rows.reduce((n, r) => n + (r.concept_count ?? 0), 0);
  const langs = new Set<string>();
  for (const r of rows) for (const l of parseLangs(r.languages)) langs.add(l);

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
<title>OIML Vocabularies — International Vocabularies of Metrology</title>
<!-- The OIML SMART type stack (IBM Plex Sans, IBM Plex Mono, Fraunces), served same-origin
     from the /vocab/ site mount; the front door and the browser share one kit. -->
<link rel="stylesheet" href="/vocab/fonts/fonts.css">
<style>
  /* The /vocab/ browser's own surfaces and inks, so the front door and the browser
     read as one site: Brand Blue as the light accent and Sky Blue as the dark one.
     --on-accent is the text color that clears WCAG AA on the accent in each theme. */
  :root {
    --surface: #faf9f6; --raised: #ffffff; --ink: #1a1b2e; --ink-soft: #484a6e; --muted: #5c6880;
    --rule: #dddde6; --accent: #004996; --accent-hover: #003a78;
    --accent-soft: rgba(0, 73, 150, 0.08); --on-accent: #ffffff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --surface: #0f1020; --raised: #1e1f34; --ink: #dddde6; --ink-soft: #b8b9cc; --muted: #8d9bb4;
      --rule: #2c2e4a; --accent: #61b4ff; --accent-hover: #8dcbff;
      --accent-soft: rgba(97, 180, 255, 0.14); --on-accent: #001e41;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--surface); color: var(--ink);
    font: 400 16px/1.6 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  code { font-family: 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; font-size: 0.92em; }
  h1, h2 { font-family: 'Fraunces', Georgia, "Times New Roman", serif; font-weight: 400; }
  h1 { font-size: 44px; line-height: 1.1; letter-spacing: -1.1px; margin: 0 0 10px; }
  h2 { font-size: 28px; line-height: 1.2; letter-spacing: -0.4px; margin: 0 0 16px; }
  h3 { font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif; font-size: 16px; font-weight: 600; line-height: 1.35; margin: 0 0 6px; }
  a { color: var(--accent); }
  a, button { transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease; }
  @media (prefers-reduced-motion: reduce) { a, button { transition: none; } }
  a:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 0 24px; }
  .skip { position: absolute; left: -999px; top: 8px; z-index: 10; background: var(--raised); color: var(--accent); padding: 8px 14px; border-radius: 6px; }
  .skip:focus { left: 8px; }

  header.bar { border-bottom: 1px solid var(--rule); background: var(--raised); }
  .bar-in { display: flex; align-items: center; gap: 16px; min-height: 64px; padding: 16px 0; flex-wrap: wrap; }
  .brand { display: inline-flex; align-items: center; gap: 16px; text-decoration: none; color: var(--ink); font-size: 16px; line-height: 1.2; }
  .brand .mark { display: block; width: 32px; height: 32px; }
  nav { margin-left: auto; display: flex; gap: 18px; align-items: center; flex-wrap: wrap; font-size: 15px; }
  nav a { text-decoration: none; color: var(--ink-soft); }
  nav a:hover { color: var(--accent); }
  nav a.cta { background: var(--accent); color: var(--on-accent); padding: 8px 14px; border-radius: 6px; font-weight: 600; }
  nav a.cta:hover { background: var(--accent-hover); color: var(--on-accent); }

  .hero { display: grid; grid-template-columns: minmax(0, 1fr) 372px; gap: 56px; align-items: start; padding: 56px 0 24px; }
  .hero-main { min-width: 0; }
  .tagline { font-family: 'Fraunces', Georgia, "Times New Roman", serif; font-size: 22px; line-height: 1.3; letter-spacing: -0.2px; color: var(--ink-soft); margin: 0 0 16px; }
  .lead { font-size: 17px; line-height: 1.6; color: var(--muted); max-width: 40em; margin: 0 0 24px; }
  .askbox { max-width: 620px; margin: 0; }
  .askbox label { display: block; font-weight: 600; font-size: 15px; margin-bottom: 8px; }
  .askrow { display: flex; gap: 8px; }
  .askrow input { flex: 1 1 180px; min-width: 0; padding: 11px 14px; border: 1px solid var(--rule); border-radius: 6px;
    background: var(--raised); color: var(--ink); font: inherit; }
  .askrow button { padding: 11px 20px; border: none; border-radius: 6px; background: var(--accent);
    color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; }
  .askrow button:hover { background: var(--accent-hover); }
  .askhint { color: var(--muted); font-size: 14px; margin: 8px 0 0; }
  .buttons { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 20px; }
  .buttons a { text-decoration: none; font-weight: 600; font-size: 15px; padding: 10px 16px; border-radius: 6px; }
  .buttons a.primary { background: var(--accent); color: var(--on-accent); }
  .buttons a.primary:hover { background: var(--accent-hover); }
  .buttons a.ghost { border: 1px solid var(--rule); background: var(--raised); color: var(--ink); }
  .buttons a.ghost:hover { border-color: var(--accent); color: var(--accent); }
  .facts { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 20px 0 0; padding: 0;
    color: var(--muted); font-size: 14.5px; }
  .facts b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }

  .entry { background: var(--raised); border: 1px solid var(--rule); border-radius: 8px; padding: 22px 24px 18px; min-width: 0; }
  .entry-meta { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 0 0 16px;
    color: var(--muted); font: 500 12.5px/1.4 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; }
  .status { font: 600 12px/1 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif; color: var(--accent);
    background: var(--accent-soft); border-radius: 999px; padding: 5px 10px; }
  .entry-lang + .entry-lang { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--rule); }
  .entry-term { font-family: 'Fraunces', Georgia, "Times New Roman", serif; font-size: 24px; line-height: 1.2; letter-spacing: -0.3px;
    margin: 0 0 6px; overflow-wrap: anywhere; }
  .entry-def { margin: 0 0 12px; font-size: 15px; line-height: 1.55; color: var(--muted); }
  .entry-link { display: inline-block; margin-top: 2px; font-size: 14px; font-weight: 600; text-decoration: none; }
  .entry-link:hover { text-decoration: underline; }

  section.block { padding: 32px 0 8px; }
  .howto { display: grid; grid-template-columns: repeat(auto-fit, minmax(232px, 1fr)); gap: 14px; }
  .step { background: var(--raised); border: 1px solid var(--rule); border-radius: 8px; padding: 16px 18px 14px; min-width: 0; }
  .step p { margin: 0 0 10px; color: var(--muted); font-size: 14.5px; line-height: 1.55; }
  .step p.links { margin: 0; }
  .step a { margin-right: 12px; font-size: 14px; font-weight: 600; }
  h3.series { margin: 22px 0 4px; }
  ul.regs { list-style: none; margin: 0; padding: 0; }
  ul.regs li { display: flex; gap: 6px 16px; flex-wrap: wrap; align-items: baseline; padding: 10px 0; border-bottom: 1px solid var(--rule); }
  ul.regs li > a { font-weight: 600; text-decoration: none; color: var(--ink); }
  ul.regs li > a:hover { color: var(--accent); text-decoration: underline; }
  ul.regs .meta { color: var(--muted); font-size: 14px; }
  ul.regs .sub { color: var(--muted); font-size: 14px; }
  ul.regs .dlrow { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; }
  ul.regs a.dl { font: 500 12px/1 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; text-transform: uppercase;
    color: var(--ink-soft); border: 1px solid var(--rule); border-radius: 4px; padding: 5px 7px; text-decoration: none; }
  ul.regs a.dl:hover { color: var(--accent); border-color: var(--accent); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; }
  .card { background: var(--raised); border: 1px solid var(--rule); border-radius: 8px; padding: 16px 18px; min-width: 0; }
  .card p { margin: 0 0 8px; color: var(--muted); font-size: 14.5px; line-height: 1.55; }
  .card p.links { margin: 0; }
  .card a { margin-right: 12px; font-size: 14px; font-weight: 600; }
  .card .note { font-size: 13.5px; }

  footer { border-top: 1px solid var(--rule); margin-top: 48px; padding: 40px 0 56px; color: var(--muted); font-size: 14px; }
  .foot-in { display: flex; gap: 48px; align-items: flex-start; flex-wrap: wrap; }
  .foot-in .badge { display: block; width: 120px; height: 120px; flex-shrink: 0; }
  .foot-in .foot-text { min-width: 0; flex: 1 1 320px; }
  footer p { margin: 0 0 8px; }

  @media (max-width: 979px) {
    .hero { grid-template-columns: minmax(0, 1fr); gap: 32px; padding-top: 40px; }
  }
  @media (max-width: 639px) {
    .wrap { padding: 0 18px; }
    h1 { font-size: 34px; letter-spacing: -0.8px; }
    h2 { font-size: 24px; }
    nav { gap: 14px; }
    .askrow { flex-wrap: wrap; }
    .askrow button { flex: 1 1 100%; }
  }
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar"><div class="wrap bar-in">
  <a class="brand" href="/">
    <picture><source srcset="/brand/oiml-logo_globe-dark.svg" media="(prefers-color-scheme: dark)"><img class="mark" src="/brand/oiml-logo_globe-light.svg" alt="" width="32" height="32"></picture>
    <span>OIML Vocabularies</span>
  </a>
  <nav aria-label="Page sections">
    <a href="#start">How to use</a>
    <a href="#registers">Registers</a>
    <a href="#tools">Tools</a>
    <a href="https://www.oimlsmart.org/vocab/">Documentation ↗</a>
    <a class="cta" href="/vocab/">Open the browser</a>
  </nav>
</div></header>
<main id="main" class="wrap">
  <div class="hero">
    <div class="hero-main">
      <h1>OIML Vocabularies</h1>
      <p class="tagline">International Vocabularies of Metrology</p>
      <p class="lead">The VIML and VIM edition lineage, the OIML Complete Vocabulary, the SI quantities and units,
      and the CIE International Lighting Vocabulary — every concept with its own page, a stable identifier and
      downloadable data, for use in a browser or from software.</p>
      <form class="askbox" action="/vocab/ask" method="get">
        <label for="q">Ask a question</label>
        <div class="askrow">
          <input id="q" name="q" type="search" placeholder="e.g. What is the difference between accuracy and precision?" autocomplete="off">
          <button type="submit">Ask</button>
        </div>
        <p class="askhint">Answers are composed from the registers themselves and cite the concepts they used.</p>
      </form>
      <div class="buttons">
        <a class="primary" href="/vocab/">Browse the vocabularies</a>
        <a class="ghost" href="/vocab/search">Search concepts</a>
      </div>
      <ul class="facts">
        <li><b>${num(registers)}</b> registers</li>
        <li><b>${num(concepts)}</b> concepts</li>
        <li><b>${langs.size}</b> languages</li>
      </ul>
    </div>
    ${entryCard(entry, rows.find((r) => r.id === HERO_REGISTER)?.title ?? null)}
  </div>

  <section class="block" id="start">
    <h2>How to use this site</h2>
    <div class="howto">
      <div class="step"><h3>Find a term</h3>
        <p>Open Search and type a term in any of the site's languages — English, French, German,
        Polish, Spanish. Each result shows its register, its status and its definition.</p>
        <p class="links"><a href="/vocab/search">Open Search</a></p></div>
      <div class="step"><h3>Read a concept page</h3>
        <p>Every concept has its own page: the designations in each language, the definitions, the
        sources, and its place in its register.</p>
        <p class="links"><a href="/vocab/dataset/viml-2022/concept/1.01">Example: VIML 1.01</a></p></div>
      <div class="step"><h3>Ask in plain language</h3>
        <p>Type a question in the box above. The answer is composed from the registers themselves and
        cites the concepts it used.</p>
        <p class="links"><a href="/vocab/ask">Open Ask</a></p></div>
      <div class="step"><h3>Compare editions</h3>
        <p>Series like VIM and VIML span several editions. Pick any two to see what was added, changed
        or removed between them.</p>
        <p class="links"><a href="/vocab/dataset/vim-2012/diff/vim-1984/vim-2012">Example: VIM 1984 → 2012</a></p></div>
      <div class="step"><h3>Download a register</h3>
        <p>The links beside each register give you the whole edition as JSON-LD, Turtle, CSV or a GCR
        package — lossless, one file.</p>
        <p class="links"><a href="#registers">Jump to the registers</a></p></div>
      <div class="step"><h3>Use it from software</h3>
        <p>Read the OpenAPI description, query all registers over SPARQL, or connect an agent through
        the Model Context Protocol. <code>llms.txt</code> indexes everything for machines.</p>
        <p class="links"><a href="/openapi.json">openapi.json</a><a href="/llms.txt">llms.txt</a></p></div>
      <div class="step"><h3>Propose a change</h3>
        <p>Register maintainers work through the proposals workflow: propose, review, accept — and
        every step is recorded.</p>
        <p class="links"><a href="/vocab/proposals">Open proposals</a></p></div>
    </div>
  </section>

  <section class="block" id="registers">
    <h2>The registers</h2>
    ${registers === 0 ? `<p class="lead">No build has been ingested yet — the register catalog is empty.</p>` : groups}
  </section>

  <section class="block" id="tools">
    <h2>Tools and services</h2>
    <div class="grid">
      ${CARD("Browse", "The person-readable site: search, concept pages, edition lineage, diffs and groups across all registers.", [["/vocab/", "Open the browser"], ["/vocab/learn", "Learn the model"]])}
      ${CARD("Ontology", "GLOSS — the shared upper vocabulary behind every register, published as OWL with a human viewer.", [["/vocab/ontology", "Ontology viewer"], ["/ontologies/gloss", "GLOSS OWL"]])}
      ${CARD("SHACL shapes", "The machine-checkable contract for releases: the published shapes every build is validated against.", [["/ontologies/gloss-shacl", "gloss-shacl (RDF)"]], "Validated in the build; failures block release.")}
      ${CARD("REST API", "Register catalogs, concepts, search and bulk exports, described by an OpenAPI 3.1 document.", [["/v1/registers", "/v1/registers"], ["/openapi.json", "openapi.json"]])}
      ${CARD("SPARQL", "One read-only endpoint across all registers — SELECT, ASK and CONSTRUCT — with a query console.", [["/vocab/sparql", "Console"], ["/sparql", "Endpoint"]])}
      ${CARD("Ask", "Natural-language questions over the registers, answered by retrieval with citations back to the concepts.", [["/vocab/ask", "Ask the register"]])}
      ${CARD("Agents", "Tools over the Model Context Protocol for AI agents, plus machine-readable indexes of the whole surface.", [["/vocab/agents", "Agents page"], ["/mcp", "MCP endpoint"], ["/llms.txt", "llms.txt"]])}
      ${CARD("Trust", "Self-checked conformance claims, verifiable credentials over register facts, and PROV-O build provenance.", [["/conformance", "Conformance"], ["/v1/keys", "Credential keys"], ["/prov", "Provenance"]])}
      ${CARD("Linked data", "A DCAT 3 catalog of every dataset and distribution, and dereferenceable IRIs for every concept entry.", [["/dcat", "DCAT catalog"], ["/id/viml-2022/concept/1.01", "Example concept IRI"]])}
      ${CARD("Curation", "Propose changes through the ISO 19135-style workflow: proposal, review, acceptance.", [["/vocab/proposals", "Proposals"]])}
    </div>
  </section>
</main>
<footer><div class="wrap foot-in">
  <picture><source srcset="/brand/oiml-logo_vocab-dark.svg" media="(prefers-color-scheme: dark)"><img class="badge" src="/brand/oiml-logo_vocab-light.svg" alt="OIML SMART Vocabulary" width="120" height="120"></picture>
  <div class="foot-text">
    <p>Build ${esc(meta.build_id ?? "unknown")}${meta.generated_at ? `, generated ${esc(meta.generated_at)}` : ""} — site, data and API are one immutable build.</p>
    <p>Vocabulary content © OIML/BIML; VIM/VIML vocabulary text © JCGM/BIPM/ISO as applicable; CIE content © CIE. Software: MIT.</p>
    <p>Canonical base <code>vocab.oimlsmart.org/vocab</code> · docs at <a href="https://www.oimlsmart.org/vocab/">www.oimlsmart.org/vocab</a> · source at <a href="https://github.com/glossarist/glossarist-server">github.com/glossarist/glossarist-server</a></p>
  </div>
</div></footer>
</body>
</html>`;
}

export async function homePage(req: Request, env: Env): Promise<Response> {
  const [catalog, metaRows, entry] = await Promise.all([
    env.DB.prepare(
      "SELECT id, title, subtitle, concept_count, edition, series, languages FROM registers ORDER BY series, edition",
    ).all() as Promise<{ results: unknown }>,
    env.DB.prepare(
      "SELECT key, value FROM meta WHERE key IN ('build_id','generated_at')",
    ).all() as Promise<{ results: unknown }>,
    env.DB.prepare(
      `SELECT d.lang, d.designation, c.status, def.definition
       FROM designations d
       LEFT JOIN definitions def ON def.register = d.register AND def.uuid = d.uuid AND def.lang = d.lang
       LEFT JOIN concepts c ON c.register = d.register AND c.uuid = d.uuid
       WHERE d.register = ? AND d.uuid = ? AND d.designation IS NOT NULL AND d.designation != ''
       ORDER BY CASE d.lang WHEN 'eng' THEN 0 WHEN 'fra' THEN 1 ELSE 2 END, d.lang
       LIMIT 4`,
    ).bind(HERO_REGISTER, HERO_UUID).all() as Promise<{ results: unknown }>,
  ]);

  const html = renderHome(
    catalog.results as RegisterRow[],
    Object.fromEntries(((metaRows.results as { key: string; value: string }[]) ?? []).map((r) => [r.key, r.value])),
    (entry.results as EntryRow[]) ?? [],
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
