// The origin root: a human front door for the vocabulary systems, rendered
// live from the register catalog. The browser build is compiled under
// /vocab/, and the root also hosts the machine surfaces (/v1, /sparql, /mcp,
// /ontologies, /dcat, …) — so the front door is this page, not a redirect
// into one mount (supersedes the 308 that used to live in site.ts).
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

function renderHome(rows: RegisterRow[], meta: Record<string, string>): string {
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
    return `<h3>${esc(label)}</h3><ul class="regs">${rows.filter((r) => (r.series ?? "") === s).map(registerRow).join("")}</ul>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="How to use the OIML vocabularies: ${registers} registers and ${num(concepts)} concepts — browse, search, ask questions, compare editions, download data, and connect software through the API, SPARQL or MCP.">
<title>OIML Vocabulary Systems — vocab.oimlsmart.org</title>
<!-- The OIML SMART type stack (IBM Plex Sans, IBM Plex Mono, Fraunces), served same-origin
     from the /vocab/ site mount; the front door and the browser share one kit. -->
<link rel="stylesheet" href="/vocab/fonts/fonts.css">
<style>
  /* OIML SMART tokens, the same values the /vocab/ build applies: Brand Blue as the
     light accent and Sky Blue as the dark one, paper and ink from the design tokens.
     --on-accent is the text color that clears WCAG AA on the accent in each theme. */
  :root {
    --bg: #faf6ee; --ink: #0a1628; --muted: #5c6577; --line: #ddd2bd;
    --accent: #004996; --accent-soft: rgba(0, 73, 150, 0.08); --on-accent: #ffffff;
    --card: #ffffff; --chip: #f5ede0;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #0a1628; --ink: #f5efe4; --muted: #8d9bb4; --line: #1f3357;
      --accent: #61b4ff; --accent-soft: rgba(97, 180, 255, 0.12); --on-accent: #001e41;
      --card: #13233d; --chip: #18294a; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink);
    font: 16px/1.6 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  code { font-family: 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; font-size: 0.92em; }
  a { color: var(--accent); }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 0 24px; }
  header.bar { border-bottom: 1px solid var(--line); background: var(--card); }
  .bar-in { display: flex; align-items: center; gap: 20px; padding: 14px 0; flex-wrap: wrap; }
  .brand { font-weight: 700; text-decoration: none; color: var(--ink); display: flex; align-items: center; gap: 10px; }
  .brand .mark { height: 30px; width: auto; display: block; flex-shrink: 0; }
  .brand .mark-dark { display: none; }
  @media (prefers-color-scheme: dark) { .brand .mark-light { display: none; } .brand .mark-dark { display: block; } }
  .brand small { color: var(--muted); font-weight: 400; }
  nav { margin-left: auto; display: flex; gap: 18px; align-items: center; flex-wrap: wrap; }
  nav a { text-decoration: none; color: var(--muted); }
  nav a:hover { color: var(--ink); }
  nav a.cta { background: var(--accent); color: #fff; padding: 7px 14px; border-radius: 6px; font-weight: 600; }
  nav a.cta { color: var(--on-accent); }
  h1, h2, h3 { font-family: 'Fraunces', Georgia, "Times New Roman", serif; line-height: 1.25; }
  h1 { font-size: 2.1rem; margin: 0 0 12px; }
  h2 { font-size: 1.45rem; margin: 0 0 10px; }
  h3 { font-size: 1.02rem; margin: 26px 0 8px; }
  .hero { padding: 56px 0 8px; }
  .hero p.lead { font-size: 1.08rem; color: var(--muted); max-width: 46em; margin: 0 0 20px; }
  .stats { display: flex; gap: 12px; flex-wrap: wrap; margin: 18px 0 10px; }
  .stat { background: var(--chip); border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; }
  .stat b { display: block; font-size: 1.25rem; }
  .stat span { color: var(--muted); font-size: 0.82rem; }
  .buttons { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 14px; }
  .buttons a { text-decoration: none; font-weight: 600; padding: 10px 18px; border-radius: 7px; }
  .buttons a.primary { background: var(--accent); color: var(--on-accent); }
  .buttons a.ghost { border: 1px solid var(--line); color: var(--ink); }
  .askbox { max-width: 640px; margin-top: 22px; }
  .askbox label { display: block; font-weight: 600; margin-bottom: 8px; }
  .askrow { display: flex; gap: 8px; }
  .askrow input { flex: 1; padding: 11px 14px; border: 1px solid var(--line); border-radius: 7px;
    background: var(--card); color: var(--ink); font: inherit; }
  .askrow input:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: var(--accent); }
  .askrow button { padding: 11px 20px; border: none; border-radius: 7px; background: var(--accent);
    color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; }
  .askhint { color: var(--muted); font-size: 0.82rem; margin: 8px 0 0; }
  section.block { padding: 34px 0 6px; }
  ul.regs { list-style: none; margin: 0; padding: 0; }
  ul.regs li { border-bottom: 1px solid var(--line); padding: 10px 2px; display: flex; gap: 8px 18px; flex-wrap: wrap; align-items: baseline; }
  ul.regs li > a { font-weight: 600; text-decoration: none; }
  ul.regs li > a:hover { text-decoration: underline; }
  ul.regs .meta { color: var(--muted); font-size: 0.88rem; }
  ul.regs .sub { color: var(--muted); font-size: 0.88rem; }
  ul.regs .dlrow { margin-left: auto; font-size: 0.8rem; white-space: nowrap; }
  ul.regs a.dl { margin-left: 8px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; }
  .card h3 { margin: 0 0 6px; font-family: inherit; font-size: 1rem; }
  .card p { margin: 0 0 8px; color: var(--muted); font-size: 0.92rem; }
  .card p.links { margin: 0; }
  .card a { margin-right: 12px; font-size: 0.9rem; }
  .card .note { font-size: 0.82rem; }
  .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px;
    counter-reset: step; }
  .step { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px 14px; position: relative; }
  .step h3 { margin: 0 0 6px; font-size: 1rem; font-family: inherit; }
  .step h3::before { counter-increment: step; content: counter(step);
    display: inline-block; width: 22px; height: 22px; line-height: 22px; text-align: center;
    margin-right: 8px; border-radius: 50%; background: var(--accent-soft); color: var(--accent);
    font-size: 0.8rem; font-weight: 700; font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif; }
  .step p { margin: 0 0 8px; color: var(--muted); font-size: 0.92rem; }
  .step p.links { margin: 0; }
  .step a { margin-right: 12px; }
  footer { border-top: 1px solid var(--line); margin-top: 44px; padding: 26px 0 44px; color: var(--muted); font-size: 0.88rem; }
  footer p { margin: 6px 0; }
</style>
</head>
<body>
<header class="bar"><div class="wrap bar-in">
  <a class="brand" href="/">${MARK_LIGHT}${MARK_DARK}<span>OIML Vocabulary Systems <small>vocab.oimlsmart.org</small></span></a>
  <nav>
    <a href="#start">How to use</a>
    <a href="#registers">Registers</a>
    <a href="#tools">Tools</a>
    <a href="https://www.oimlsmart.org/vocab/">Docs ↗</a>
    <a class="cta" href="/vocab/">Open the browser</a>
  </nav>
</div></header>
<main class="wrap">
  <div class="hero">
    <h1>The OIML vocabularies, as data</h1>
    <p class="lead">Welcome. This is where OIML's vocabularies live: the VIML and VIM edition lineage, the
    OIML Complete Vocabulary, SI quantities and units, and the CIE International Lighting Vocabulary.
    Every concept has its own page, a stable IRI and downloadable data — and everything here can be
    used by a person in a browser or by software through the API.</p>
    <div class="stats">
      <div class="stat"><b>${num(registers)}</b><span>registers</span></div>
      <div class="stat"><b>${num(concepts)}</b><span>concepts</span></div>
      <div class="stat"><b>${langs.size}</b><span>languages</span></div>
      <div class="stat"><b>SHACL</b><span>validated releases</span></div>
    </div>
    <div class="buttons">
      <a class="primary" href="/vocab/">Browse the vocabularies</a>
      <a class="ghost" href="/vocab/search">Search concepts</a>
    </div>
    <form class="askbox" action="/vocab/ask" method="get">
      <label for="q">Ask the vocabularies a question</label>
      <div class="askrow">
        <input id="q" name="q" type="search" placeholder="e.g. What is the difference between accuracy and precision?" autocomplete="off">
        <button type="submit">Ask</button>
      </div>
      <p class="askhint">Answers come from the registers themselves, with citations back to the concepts.</p>
    </form>
  </div>

  <section class="block" id="start">
    <h2>How to use this site</h2>
    <div class="steps">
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
      ${CARD("Browse", "The person-readable site: search, concept pages, edition lineage, diffs and groups across all registers.", [["/vocab/", "vocab.oimlsmart.org/vocab"], ["/vocab/learn", "Learn the model"]])}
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
<footer><div class="wrap">
  <p>Build ${esc(meta.build_id ?? "unknown")}${meta.generated_at ? `, generated ${esc(meta.generated_at)}` : ""} — site, data and API are one immutable build.</p>
  <p>Vocabulary content © OIML/BIML; VIM/VIML vocabulary text © JCGM/BIPM/ISO as applicable; CIE content © CIE. Software: MIT.</p>
  <p>Canonical base <code>vocab.oimlsmart.org/vocab</code> · docs at <a href="https://www.oimlsmart.org/vocab/">www.oimlsmart.org/vocab</a> · source at <a href="https://github.com/glossarist/glossarist-server">github.com/glossarist/glossarist-server</a></p>
</div></footer>
</body>
</html>`;
}

// The OIML SMART icon mark (designer artwork from oimlsmart/branding, current
// generation), inlined so the front door needs no extra asset route. The pair
// follows the color scheme; both are decorative beside the text brand.
const MARK_LIGHT = `<svg class="mark mark-light" aria-hidden="true" focusable="false" id="uuid-cca49120-0576-4658-a032-0fd4bec21d2f" xmlns="http://www.w3.org/2000/svg" width="450" height="450" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 450 450"><defs><clipPath id="uuid-b1c5887f-5a1c-42e4-8092-8bb242c65afb"><path d="m56.41,55.11v334.94h334.94V55.11H56.41Zm293.54,225.67H94.44v-105.89h255.51v105.89Z" style="fill:none; stroke-width:0px;"/></clipPath><clipPath id="uuid-050de89d-865f-4001-ba75-de164d5fc7f4"><circle cx="221.41" cy="224.95" r="165" style="fill:none; stroke-width:0px;"/></clipPath></defs><g style="clip-path:url(#uuid-b1c5887f-5a1c-42e4-8092-8bb242c65afb);"><path d="m221.41,63.95c12.65,0,25.44,16.62,35.1,45.59,10.26,30.77,15.9,71.75,15.9,115.41s-5.65,84.64-15.9,115.41c-9.66,28.97-22.45,45.59-35.1,45.59s-25.44-16.62-35.1-45.59c-10.26-30.77-15.9-71.75-15.9-115.41s5.65-84.64,15.9-115.41c9.66-28.97,22.45-45.59,35.1-45.59m0-4c-30.38,0-55,73.87-55,165s24.62,165,55,165,55-73.87,55-165-24.62-165-55-165h0Z" style="fill:#004996; stroke-width:0px;"/><path d="m221.41,63.95c58.45,0,106,72.22,106,161s-47.55,161-106,161-106-72.22-106-161S162.97,63.95,221.41,63.95m0-4c-60.75,0-110,73.87-110,165s49.25,165,110,165,110-73.87,110-165-49.25-165-110-165h0Z" style="fill:#004996; stroke-width:0px;"/><path d="m221.41,63.95c43,0,83.44,16.75,113.84,47.16,30.41,30.41,47.16,70.84,47.16,113.84s-16.75,83.44-47.16,113.84c-30.41,30.41-70.84,47.16-113.84,47.16s-83.44-16.75-113.84-47.16c-30.41-30.41-47.16-70.84-47.16-113.84s16.75-83.44,47.16-113.84c30.41-30.41,70.84-47.16,113.84-47.16m0-4c-91.13,0-165,73.87-165,165s73.87,165,165,165,165-73.87,165-165S312.54,59.95,221.41,59.95h0Z" style="fill:#004996; stroke-width:0px;"/><line x1="221.41" y1="60.2" x2="221.41" y2="389.95" style="fill:none; stroke:#004996; stroke-linejoin:round; stroke-width:4px;"/><g style="clip-path:url(#uuid-050de89d-865f-4001-ba75-de164d5fc7f4);"><path d="m221.41,8.18c25.62,0,49.64,5.62,67.65,15.82,17.29,9.79,26.81,22.56,26.81,35.96s-9.52,26.16-26.81,35.96c-18,10.2-42.03,15.82-67.65,15.82s-49.64-5.62-67.65-15.82c-17.29-9.79-26.81-22.56-26.81-35.96s9.52-26.16,26.81-35.96c18-10.2,42.03-15.82,67.65-15.82m0-4c-54.38,0-98.45,24.97-98.45,55.77s44.08,55.77,98.45,55.77,98.45-24.97,98.45-55.77S275.79,4.18,221.41,4.18h0Z" style="fill:#004996; stroke-width:0px;"/><path d="m221.41,338.18c25.62,0,49.64,5.62,67.65,15.82,17.29,9.79,26.81,22.56,26.81,35.96s-9.52,26.16-26.81,35.96c-18,10.2-42.03,15.82-67.65,15.82s-49.64-5.62-67.65-15.82c-17.29-9.79-26.81-22.56-26.81-35.96s9.52-26.16,26.81-35.96c18-10.2,42.03-15.82,67.65-15.82m0-4c-54.38,0-98.45,24.97-98.45,55.77s44.08,55.77,98.45,55.77,98.45-24.97,98.45-55.77-44.08-55.77-98.45-55.77h0Z" style="fill:#004996; stroke-width:0px;"/></g></g><path d="m31.86,226.01c0-23.1,20.3-46.48,43.68-46.48s43.54,23.38,43.54,46.48c0,25.62-15.82,51.24-43.54,51.24s-43.68-25.62-43.68-51.24Zm66.64-14.84c0-5.04-.7-9.8-2.1-14-2.8-8.54-8.54-14.14-20.86-14.14s-18.48,5.6-21,14.14c-1.26,4.2-2.1,8.96-2.1,14v30.52c0,5.46.28,10.78,1.54,15.68,2.52,9.66,8.4,16.38,21.56,16.38s19.04-6.72,21.56-16.38c1.26-4.9,1.4-10.22,1.4-15.68v-30.52Z" style="stroke-width:0px;"/><path d="m175.75,271.65h13.86v3.5h-45.64v-3.5h13.86v-86.52h-13.86v-3.5h45.64v3.5h-13.86v86.52Z" style="stroke-width:0px;"/><path d="m308.19,271.65h13.86v3.5h-45.64v-3.5h13.86v-84.14h-.42l-28,87.64h-4.76l-27.86-87.64h-.28v84.14h13.58v3.5h-31.92v-3.5h13.86v-86.52h-13.86v-3.5h36.12l19.6,63.98,20.3-63.98h35.42v3.5h-13.86v86.52Z" style="stroke-width:0px;"/><path d="m340.67,275.15v-3.5h13.86v-86.52h-13.86v-3.5h46.34v3.5h-14.56v86.52h18.34c17.78,0,24.08-11.9,24.64-28h4.34l-1.4,31.5h-77.7Z" style="stroke-width:0px;"/></svg>`;
const MARK_DARK = `<svg class="mark mark-dark" aria-hidden="true" focusable="false" id="uuid-1243716e-f60e-438f-8e4c-cff84c469625" xmlns="http://www.w3.org/2000/svg" width="450" height="450" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 450 450"><defs><clipPath id="uuid-e5d28b8c-97e8-4616-bd1d-09f89e51c472"><path d="m56.41,57.48v334.94h334.94V57.48H56.41Zm293.54,225.67H94.44v-105.89h255.51v105.89Z" style="fill:none; stroke-width:0px;"/></clipPath><clipPath id="uuid-6f29de70-1b40-42f0-ad85-0e957cb7fe92"><circle cx="221.41" cy="227.32" r="165" style="fill:none; stroke-width:0px;"/></clipPath></defs><g style="clip-path:url(#uuid-e5d28b8c-97e8-4616-bd1d-09f89e51c472);"><path d="m221.41,66.32c12.65,0,25.44,16.62,35.1,45.59,10.26,30.77,15.9,71.75,15.9,115.41s-5.65,84.64-15.9,115.41c-9.66,28.97-22.45,45.59-35.1,45.59s-25.44-16.62-35.1-45.59c-10.26-30.77-15.9-71.75-15.9-115.41s5.65-84.64,15.9-115.41c9.66-28.97,22.45-45.59,35.1-45.59m0-4c-30.38,0-55,73.87-55,165s24.62,165,55,165,55-73.87,55-165-24.62-165-55-165h0Z" style="fill:#61b4ff; stroke-width:0px;"/><path d="m221.41,66.32c58.45,0,106,72.22,106,161s-47.55,161-106,161-106-72.22-106-161,47.55-161,106-161m0-4c-60.75,0-110,73.87-110,165s49.25,165,110,165,110-73.87,110-165-49.25-165-110-165h0Z" style="fill:#61b4ff; stroke-width:0px;"/><path d="m221.41,66.32c43,0,83.44,16.75,113.84,47.16,30.41,30.41,47.16,70.84,47.16,113.84s-16.75,83.44-47.16,113.84-70.84,47.16-113.84,47.16-83.44-16.75-113.84-47.16c-30.41-30.41-47.16-70.84-47.16-113.84s16.75-83.44,47.16-113.84c30.41-30.41,70.84-47.16,113.84-47.16m0-4c-91.13,0-165,73.87-165,165s73.87,165,165,165,165-73.87,165-165S312.54,62.32,221.41,62.32h0Z" style="fill:#61b4ff; stroke-width:0px;"/><line x1="221.41" y1="62.57" x2="221.41" y2="392.32" style="fill:none; stroke:#61b4ff; stroke-linejoin:round; stroke-width:4px;"/><g style="clip-path:url(#uuid-6f29de70-1b40-42f0-ad85-0e957cb7fe92);"><path d="m221.41,10.55c25.62,0,49.64,5.62,67.65,15.82,17.29,9.79,26.81,22.56,26.81,35.96s-9.52,26.16-26.81,35.96c-18,10.2-42.03,15.82-67.65,15.82s-49.64-5.62-67.65-15.82c-17.29-9.79-26.81-22.56-26.81-35.96s9.52-26.16,26.81-35.96c18-10.2,42.03-15.82,67.65-15.82m0-4c-54.38,0-98.45,24.97-98.45,55.77s44.08,55.77,98.45,55.77,98.45-24.97,98.45-55.77S275.79,6.55,221.41,6.55h0Z" style="fill:#61b4ff; stroke-width:0px;"/><path d="m221.41,340.55c25.62,0,49.64,5.62,67.65,15.82,17.29,9.79,26.81,22.56,26.81,35.96s-9.52,26.16-26.81,35.96c-18,10.2-42.03,15.82-67.65,15.82s-49.64-5.62-67.65-15.82c-17.29-9.79-26.81-22.56-26.81-35.96s9.52-26.16,26.81-35.96c18-10.2,42.03-15.82,67.65-15.82m0-4c-54.38,0-98.45,24.97-98.45,55.77s44.08,55.77,98.45,55.77,98.45-24.97,98.45-55.77-44.08-55.77-98.45-55.77h0Z" style="fill:#61b4ff; stroke-width:0px;"/></g></g><path d="m31.86,228.38c0-23.1,20.3-46.48,43.68-46.48s43.54,23.38,43.54,46.48c0,25.62-15.82,51.24-43.54,51.24s-43.68-25.62-43.68-51.24Zm66.64-14.84c0-5.04-.7-9.8-2.1-14-2.8-8.54-8.54-14.14-20.86-14.14s-18.48,5.6-21,14.14c-1.26,4.2-2.1,8.96-2.1,14v30.52c0,5.46.28,10.78,1.54,15.68,2.52,9.66,8.4,16.38,21.56,16.38s19.04-6.72,21.56-16.38c1.26-4.9,1.4-10.22,1.4-15.68v-30.52Z" style="fill:#fff; stroke-width:0px;"/><path d="m175.75,274.02h13.86v3.5h-45.64v-3.5h13.86v-86.52h-13.86v-3.5h45.64v3.5h-13.86v86.52Z" style="fill:#fff; stroke-width:0px;"/><path d="m308.19,274.02h13.86v3.5h-45.64v-3.5h13.86v-84.14h-.42l-28,87.64h-4.76l-27.86-87.64h-.28v84.14h13.58v3.5h-31.92v-3.5h13.86v-86.52h-13.86v-3.5h36.12l19.6,63.98,20.3-63.98h35.42v3.5h-13.86v86.52Z" style="fill:#fff; stroke-width:0px;"/><path d="m340.67,277.52v-3.5h13.86v-86.52h-13.86v-3.5h46.34v3.5h-14.56v86.52h18.34c17.78,0,24.08-11.9,24.64-28h4.34l-1.4,31.5h-77.7Z" style="fill:#fff; stroke-width:0px;"/></svg>`;

export async function homePage(req: Request, env: Env): Promise<Response> {
  const rows = (await env.DB.prepare(
    "SELECT id, title, subtitle, concept_count, edition, series, languages FROM registers ORDER BY series, edition",
  ).all()).results as unknown as RegisterRow[];
  const metaRows = (await env.DB.prepare(
    "SELECT key, value FROM meta WHERE key IN ('build_id','generated_at')",
  ).all()).results as unknown as { key: string; value: string }[];

  const html = renderHome(rows, Object.fromEntries(metaRows.map((r) => [r.key, r.value])));
  return new Response(req.method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
