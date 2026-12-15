// The origin root: a human front door for the vocabulary registers, rendered
// live from the register catalog.
//
// This server serves every client deployment. NOTHING deployment-specific
// lives here: the service name, description, marks, palette, type, footer
// links, credit and dataset labels all come from the deployment's
// site-config — the same file `concept-browser` accepts — written to D1
// meta (`site_config`) at ingest from the consumer's built site-config.json.
// Consumed keys (all optional; snake_case in the YAML, camelCase here):
//   title, description, subtitle, copyright, base_path
//   branding.logo {light, dark, alt}          — header mark pair
//   branding.footer_logo {light, dark, alt}   — footer badge pair
//   branding.primary_color, dark_primary_color — accent (dark theme too)
//   branding.fonts {title, heading, body, mono} — {family, category}
//   branding.base_path                      — the mount segment the browser is served under
//   branding.font_css                        — the deployment's font kit stylesheet
//   branding.owner_name, owner_url           — footer owner link
//   branding.theme_light / theme_dark        — {paper, paper_soft, paper_raised,
//                                               ink, ink_soft, ink_muted, rule, rule_soft}
//   features.powered_by {message, url}       — footer credit
//   social.github, footer_nav [{label, route}]
//   dataset_groups [{id, label, kind}]       — series labels and order
// With no configuration the page renders with neutral defaults: the request
// hostname as the name, system type, a grayscale palette, no marks.
import type { Env } from "./types.js";
import { deployment } from "./deployment.js";

const LANG_NAMES: Record<string, string> = {
  eng: "English", fra: "French", deu: "German", spa: "Spanish", pol: "Polish",
};

interface RegisterRow {
  id: string; title: string | null; subtitle: string | null;
  concept_count: number | null; edition: string | null; series: string | null; languages: string | null;
}

interface LogoConfigLike { light?: string; dark?: string; path?: string; alt?: string }
interface ThemeVars {
  paper?: string; paperSoft?: string; paperRaised?: string;
  ink?: string; inkSoft?: string; inkMuted?: string; rule?: string; ruleSoft?: string;
}
interface FontSlotLike { family?: string; category?: string }
interface SiteConfigLike {
  title?: string; subtitle?: string; description?: string; copyright?: string; basePath?: string;
  branding?: {
    primaryColor?: string; darkPrimaryColor?: string;
    logo?: LogoConfigLike; footerLogo?: LogoConfigLike;
    ownerName?: string; ownerUrl?: string; fontCss?: string;
    /** The mount segment the browser is served under (front-door extension). */
    basePath?: string;
    fonts?: { title?: FontSlotLike; heading?: FontSlotLike; body?: FontSlotLike; mono?: FontSlotLike };
    themeLight?: ThemeVars; themeDark?: ThemeVars;
  };
  features?: { poweredBy?: { message?: string; title?: string; url?: string } };
  social?: { github?: string };
  footerNav?: { label?: string; route?: string }[];
  datasetGroups?: { id?: string; label?: string; kind?: string }[];
}

const NEUTRAL_LIGHT: Required<ThemeVars> = {
  paper: "#ffffff", paperSoft: "#ffffff", paperRaised: "#f6f6f4",
  ink: "#16181d", inkSoft: "#3d434d", inkMuted: "#6b7280",
  rule: "#e2e3df", ruleSoft: "#eeefec",
};
const NEUTRAL_DARK: Required<ThemeVars> = {
  paper: "#0f1115", paperSoft: "#0f1115", paperRaised: "#1a1d23",
  ink: "#f2f3f5", inkSoft: "#c3c7ce", inkMuted: "#8b919c",
  rule: "#2a2f38", ruleSoft: "#22262e",
};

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

// ── contrast helpers (the accent fill needs readable text, computed not assumed) ──
function luminance(hex: string): number | null {
  const m = hex.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1];
  const channel = (i: number) => {
    const c = parseInt(h.slice(i * 2, i * 2 + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  if (la == null || lb == null) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
/** White or near-black, whichever reads better on the accent fill. */
function onAccent(accent: string): string {
  return contrast("#ffffff", accent) >= contrast("#0f1115", accent) ? "#ffffff" : "#0f1115";
}

function fontStack(slot: FontSlotLike | undefined, fallback: string): string {
  if (!slot?.family) return fallback;
  const category = slot.category === "monospace" ? "ui-monospace, Menlo, Consolas, monospace"
    : slot.category === "sans-serif" ? "system-ui, sans-serif" : "Georgia, serif";
  return `'${slot.family}', ${category}`;
}

function parseConfig(raw: Record<string, string>): SiteConfigLike {
  try {
    const parsed = JSON.parse(raw.site_config || "{}");
    return parsed && typeof parsed === "object" ? parsed as SiteConfigLike : {};
  } catch { return {}; }
}

function registerRow(r: RegisterRow, base: string): string {
  const langs = parseLangs(r.languages).map((l) => LANG_NAMES[l] ?? l).join(", ");
  const meta = [
    r.edition ? `${esc(r.edition)} edition` : null,
    `${num(r.concept_count ?? 0)} concepts`,
    langs || null,
  ].filter(Boolean).join(" · ");
  const dl = ["jsonld", "turtle", "csv"].map((f) =>
    `<a class="dl" href="/v1/registers/${esc(r.id)}/exports/${f}">${f === "jsonld" ? "JSON-LD" : f}</a>`,
  ).join("");
  return `<li class="reg-row"><a class="reg-main" href="${esc(base)}/dataset/${esc(r.id)}">
      <span class="reg-name">${esc(r.title ?? r.id)}</span><span class="reg-meta">${meta}</span></a>
    <span class="reg-dls">${dl}</span></li>`;
}

// The icons are generic interface glyphs (24×24, 1.5 stroke).
const ICON = {
  search: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path stroke-linecap="round" d="m21 21-4.35-4.35"/></svg>',
  moon: '<svg class="i icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"/></svg>',
  sun: '<svg class="i icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-4.932 5.893 1.591 1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"/></svg>',
  menu: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5"/></svg>',
  close: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M6 18 18 6M6 6l12 12"/></svg>',
  chevron: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5"/></svg>',
};

/** The theme-aware mark pair, from the deployment's configured logo. */
function markPair(logo: LogoConfigLike | undefined, cls: string, size: number): string {
  const light = logo?.light ?? logo?.path;
  const dark = logo?.dark ?? logo?.path;
  if (!light || !dark) return "";
  return `<img class="${cls} logo-light" src="${esc(light)}" alt="" width="${size}" height="${size}"><img class="${cls} logo-dark" src="${esc(dark)}" alt="" width="${size}" height="${size}">`;
}

function header(cfg: SiteConfigLike, name: string, base: string): string {
  const mark = markPair(cfg.branding?.logo, "mark", 32);
  return `<header class="site-header"><div class="head-in">
    <a class="brand" href="/" aria-label="${esc(name)} — home">${mark}<span class="brand-name">${esc(name)}</span></a>
    <div class="head-end">
      <a class="howto" href="#start">How to use</a>
      <a class="head-cta" href="${esc(base)}/">Open the browser${ICON.chevron}</a>
      <button class="icon-btn" type="button" data-theme-toggle aria-label="Switch to dark mode">${ICON.moon}${ICON.sun}</button>
      <button class="icon-btn menu-btn" type="button" data-menu-button aria-label="Open menu" aria-expanded="false" aria-controls="mobile-menu">${ICON.menu}</button>
    </div>
  </div></header>`;
}

function mobileMenu(cfg: SiteConfigLike, name: string, base: string): string {
  const mark = markPair(cfg.branding?.logo, "mark", 32);
  return `<div class="mobile-menu" id="mobile-menu" hidden role="dialog" aria-modal="true" aria-label="Menu">
    <div class="mm-head">
      <a class="brand" href="/">${mark}<span class="brand-name">${esc(name)}</span></a>
      <button class="icon-btn" type="button" data-menu-close aria-label="Close menu">${ICON.close}</button>
    </div>
    <nav class="mm-nav" aria-label="Menu">
      <a href="#start">How to use</a>
      <a href="#registers">Registers</a>
      <a href="#tools">Tools and services</a>
      <a class="mm-cta" href="${esc(base)}/">Open the browser</a>
      <a href="${esc(base)}/ask">Ask</a>
      <a href="${esc(base)}/sparql">SPARQL</a>
      <a href="${esc(base)}/agents">Agents</a>
      <a href="https://www.glossarist.org/docs/software/">The Glossarist suite</a>
    </nav>
  </div>`;
}

function footer(cfg: SiteConfigLike, meta: Record<string, string>, origin: string, base: string): string {
  const b = cfg.branding ?? {};
  const build = meta.build_id ? `${esc(meta.build_id)}${meta.generated_at ? `, ${esc(meta.generated_at)}` : ""}` : "unknown";
  const badge = markPair(b.footerLogo, "foot-badge", 112);
  const links: string[] = [];
  for (const nav of cfg.footerNav ?? []) {
    if (nav?.label && nav?.route) links.push(`<a href="${esc(nav.route)}">${esc(nav.label)}</a>`);
  }
  if (b.ownerName && b.ownerUrl) links.push(`<a href="${esc(b.ownerUrl)}">${esc(b.ownerName)}</a>`);
  if (cfg.social?.github) links.push(`<a href="${esc(cfg.social.github)}">GitHub</a>`);
  const credit = cfg.features?.poweredBy;
  const creditText = credit?.message ?? credit?.title;
  const note = creditText
    ? `<span class="foot-note">${credit?.url ? `<a href="${esc(credit.url)}">${esc(creditText)}</a>` : esc(creditText)}</span>`
    : "";
  const fineParts = [
    cfg.copyright ? esc(cfg.copyright) : null,
    "Software MIT",
    `Build ${build}`,
    `canonical base <code>${esc(origin + base)}</code>`,
  ].filter(Boolean).join(" · ");
  return `<footer class="site-footer"><div class="foot-in">
    <div class="foot-row">
      ${badge}
      <span class="foot-links">${links.join("")}</span>
      ${note}
    </div>
    <p class="foot-fine">${fineParts}</p>
  </div></footer>`;
}

function howTo(base: string): string {
  const items: [string, string, string, string][] = [
    ["Find a term", "Search in any of the register's languages; each result shows its register, status and definition.", `${base}/search`, "Open Search"],
    ["Read a concept page", "Every concept has its own page: designations in each language, definitions, sources, and its place in the register.", `${base}/`, "Open the browser"],
    ["Ask in plain language", "The answer is composed from the registers themselves and cites the concepts it used.", `${base}/ask`, "Open Ask"],
    ["Compare editions", "Series that span several editions can be compared side by side to see what was added, changed or removed.", `${base}/`, "Open the browser"],
    ["Download a register", "Each register downloads whole as JSON-LD, Turtle, CSV or a GCR package — lossless, one file.", "#registers", "Jump to the registers"],
    ["Use it from software", "Read the OpenAPI description, query every register over SPARQL, or connect an agent through the Model Context Protocol.", "/openapi.json", "openapi.json"],
    ["Propose a change", "Maintainers work through the proposals workflow: propose, review, accept — every step recorded.", `${base}/proposals`, "Open proposals"],
  ];
  return `<section class="block" id="start">
    <h2 class="label">How to use this site</h2>
    <ol class="rows">${items.map(([title, desc, href, link], i) =>
      `<li class="row"><span class="row-num">${i + 1}</span>
        <span class="row-body"><span class="row-title">${esc(title)}</span><span class="row-desc">${esc(desc)}</span></span>
        <a class="row-link" href="${esc(href)}">${esc(link)}</a></li>`).join("")}</ol>
  </section>`;
}

function tools(base: string): string {
  const items: [string, string, string][] = [
    ["Browse", "The person-readable site: search, concept pages, edition lineage, diffs and groups.", `${base}/`],
    ["Ontology", "The shared upper vocabulary behind every register, published as OWL.", "/ontologies/gloss"],
    ["SHACL shapes", "The machine-checkable contract for releases; every build is validated against it.", "/ontologies/gloss-shacl"],
    ["REST API", "Register catalogs, concepts, search and bulk exports — interactive explorer and OpenAPI 3.1.", "/docs"],
    ["SPARQL", "One read-only endpoint across all registers — SELECT, ASK and CONSTRUCT.", "/sparql"],
    ["Ask", "Natural-language questions over the registers, answered by retrieval with citations.", `${base}/ask`],
    ["Agents", "Tools over the Model Context Protocol, plus machine-readable indexes of the surface.", "/mcp"],
    ["Trust", "Self-checked conformance claims, verifiable credentials, and PROV-O build provenance.", "/conformance"],
    ["Linked data", "A DCAT 3 catalog and dereferenceable IRIs for every concept entry.", "/dcat"],
    ["Curation", "Propose changes through the ISO 19135-style workflow: proposal, review, acceptance.", `${base}/proposals`],
  ];
  return `<section class="block" id="tools">
    <h2 class="label">Tools and services</h2>
    <ul class="tools">${items.map(([name, desc, href]) =>
      `<li class="tool"><a class="tool-name" href="${esc(href)}">${esc(name)}</a><span class="tool-desc">${esc(desc)}</span></li>`).join("")}</ul>
  </section>`;
}

function themeCss(cfg: SiteConfigLike): string {
  const b = cfg.branding ?? {};
  const L = { ...NEUTRAL_LIGHT, ...(b.themeLight ?? {}) };
  const D = { ...NEUTRAL_DARK, ...(b.themeDark ?? {}) };
  const accent = b.primaryColor ?? L.ink;
  const accentDark = b.darkPrimaryColor ?? accent;
  const sizes = `--font-title:${fontStack(b.fonts?.title, "Georgia, serif")}; --font-heading:${fontStack(b.fonts?.heading ?? b.fonts?.title, "Georgia, serif")}; --font-sans:${fontStack(b.fonts?.body, "system-ui, sans-serif")}; --font-mono:${fontStack(b.fonts?.mono, "ui-monospace, Menlo, Consolas, monospace")};`;
  const vars = (t: Required<ThemeVars>) =>
    `--color-paper:${t.paper};--color-paper-soft:${t.paperSoft};--color-paper-raised:${t.paperRaised};` +
    `--color-ink:${t.ink};--color-ink-soft:${t.inkSoft};--color-ink-muted:${t.inkMuted};` +
    `--color-rule:${t.rule};--color-rule-soft:${t.ruleSoft};`;
  return `:root{${vars(L)}${sizes}--color-accent:${accent};--on-accent:${onAccent(accent)};}
html.dark{${vars(D)}--color-accent:${accentDark};--on-accent:${onAccent(accentDark)};color-scheme:dark;}`;
}

function renderHome(
  rows: RegisterRow[],
  meta: Record<string, string>,
  origin: string,
  hostname: string,
  browserMount = "",
  askEnabled = false,
): string {
  const cfg = parseConfig(meta);
  const fallbackBase = browserMount ? `/${browserMount}` : "";
  const base = (cfg.branding?.basePath ?? cfg.basePath ?? fallbackBase).replace(/\/+$/, "");
  const registers = rows.length;
  const concepts = rows.reduce((n, r) => n + (r.concept_count ?? 0), 0);
  const name = cfg.title || hostname;
  const lede = cfg.description || cfg.subtitle
    || "Every concept of the registers this service publishes, with its own page, a stable address and downloadable data.";
  const groupsCfg = cfg.datasetGroups ?? [];
  const groupLabel = new Map(groupsCfg.filter((g) => g.id).map((g) => [g.id as string, g.label ?? g.id as string]));
  const groupOrder = groupsCfg.filter((g) => g.id).map((g) => g.id as string);
  const groupNames = groupsCfg.filter((g) => g.label).map((g) => g.label as string);

  const seriesSeen = new Set(rows.map((r) => r.series ?? ""));
  const seriesKeys = [
    ...groupOrder.filter((s) => seriesSeen.has(s)),
    ...[...seriesSeen].filter((s) => s && !groupOrder.includes(s)).sort(),
    ...(seriesSeen.has("") ? [""] : []),
  ];
  const groups = seriesKeys.map((s) => {
    const label = groupLabel.get(s) ?? (s || "Other registers");
    return `<h3 class="series">${esc(label)}</h3><ul class="regs">${rows.filter((r) => (r.series ?? "") === s).map((r) => registerRow(r, base)).join("")}</ul>`;
  }).join("");

  const ladderEditions = groupNames.length
    ? `${groupNames.join(" · ")} — ${registers} registers, each compiled from its authoritative publication.`
    : `${registers} registers, each compiled from its authoritative publication.`;
  const fontCss = cfg.branding?.fontCss
    ? `<link rel="stylesheet" href="${esc(cfg.branding.fontCss)}">`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${esc(cfg.description || `${name}: ${registers} registers and ${num(concepts)} concepts — browse, search, ask questions, download data, and connect software through the API, SPARQL or MCP.`)}">
<meta name="theme-color" content="${esc(cfg.branding?.primaryColor ?? NEUTRAL_LIGHT.ink)}">
<meta name="color-scheme" content="light dark">
<title>${esc(name)}</title>
<script>var stored = null
try { stored = localStorage.getItem("theme") } catch (e) {}
var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
if (stored === "dark" || ((!stored || stored === "system") && prefersDark)) {
  document.documentElement.classList.add("dark")
}</script>
${fontCss}
<style>
  ${themeCss(cfg)}
  /* The page's machinery: neutral defaults, all deployment values ride the
     custom properties above (see the header comment for the config keys). */
  body { background: var(--color-paper); color: var(--color-ink); font-family: var(--font-sans); }
  .skip { position: absolute; left: -999px; top: 0.5rem; z-index: 400; background: var(--color-paper-raised);
    color: var(--color-ink); border: 1px solid var(--color-rule); border-radius: 0.375rem; padding: 0.5rem 1rem; }
  .skip:focus { left: 0.5rem; }
  .i { width: 1rem; height: 1rem; display: block; }
  .logo-light { display: inline-block; }
  .logo-dark { display: none; }
  html.dark .logo-light { display: none; }
  html.dark .logo-dark { display: inline-block; }
  :focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }

  .site-header { position: sticky; top: 0; z-index: 50; background: color-mix(in srgb, var(--color-paper-soft) 82%, transparent);
    -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
    border-bottom: 1px solid color-mix(in srgb, var(--color-rule) 60%, transparent); }
  .head-in { max-width: 80rem; margin: 0 auto; padding: 0 1rem; height: 3.5rem;
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  @media (min-width: 40rem) { .head-in { padding: 0 1.5rem; } }
  .brand { display: inline-flex; align-items: center; gap: 0.5rem; flex-shrink: 0; text-decoration: none; color: var(--color-ink); min-width: 0; }
  .brand .mark { height: 2rem; width: 2rem; object-fit: contain; flex-shrink: 0; }
  .brand-name { font-family: var(--font-heading); font-size: 15px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .head-end { display: flex; align-items: center; gap: 0.5rem; }
  .howto { display: none; padding: 0.375rem 0.75rem; border-radius: 0.375rem; font-size: 13px; font-weight: 500;
    color: var(--color-ink-soft); text-decoration: none; }
  @media (min-width: 40rem) { .howto { display: inline-flex; align-items: center; } }
  .howto:hover { color: var(--color-accent); background: color-mix(in srgb, var(--color-accent) 8%, transparent); }
  .head-cta { display: none; align-items: center; gap: 0.375rem; padding: 0.375rem 0.875rem; border-radius: 0.375rem;
    font-size: 14px; font-weight: 500; background: var(--color-accent); color: var(--on-accent); text-decoration: none; }
  @media (min-width: 40rem) { .head-cta { display: inline-flex; } }
  .head-cta:hover { background: color-mix(in srgb, var(--color-accent) 85%, var(--color-ink)); }
  .head-cta .i { width: 0.875rem; height: 0.875rem; }
  .icon-btn { display: inline-flex; align-items: center; justify-content: center; padding: 0.5rem; border: 0;
    border-radius: 0.375rem; background: transparent; color: var(--color-ink-muted); cursor: pointer; }
  .icon-btn:hover { background: color-mix(in srgb, var(--color-accent) 8%, transparent); color: var(--color-accent); }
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
  .mm-nav a:hover { background: color-mix(in srgb, var(--color-accent) 8%, transparent); color: var(--color-accent); }
  .mm-nav .mm-cta { margin-top: 0.5rem; background: var(--color-accent); color: var(--on-accent); text-align: center; }

  main { min-height: 60vh; }
  .page { max-width: 48rem; margin: 0 auto; padding: 2.5rem 1.5rem; }
  @media (min-width: 64rem) { .page { padding: 3.5rem 1.5rem; } }
  .hero { margin-bottom: 2.5rem; }
  .hero h1 { font-family: var(--font-title); font-weight: 600; font-size: 1.875rem; line-height: 1.15;
    letter-spacing: -0.025em; color: var(--color-ink); margin: 0; }
  @media (min-width: 64rem) { .hero h1 { font-size: 2.25rem; } }
  .hero .lede { margin: 0.75rem 0 0; font-size: 1rem; line-height: 1.6; color: var(--color-ink-muted); max-width: 42rem; }
  .hero-cta { margin-top: 1rem; display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem;
    border-radius: 0.5rem; font-size: 14px; font-weight: 500; background: var(--color-accent); color: var(--on-accent); text-decoration: none; }
  .hero-cta:hover { background: color-mix(in srgb, var(--color-accent) 85%, var(--color-ink)); }
  .hero-cta .i { width: 0.875rem; height: 0.875rem; }

  .ask { position: relative; margin: 2rem 0 0; }
  .ask .src { position: absolute; left: 0.875rem; top: 50%; transform: translateY(-50%);
    width: 1.25rem; height: 1.25rem; color: var(--color-ink-muted); pointer-events: none; }
  .ask input { width: 100%; height: 3rem; padding: 0 1rem 0 2.75rem; border-radius: 0.75rem;
    border: 1px solid var(--color-rule); background: var(--color-paper-soft); color: var(--color-ink);
    font: 400 15px/1.4 var(--font-sans); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }
  .ask input::placeholder { color: var(--color-ink-muted); }
  .ask input:focus { outline: none; border-color: var(--color-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-accent) 35%, transparent); }
  .ask .hint { margin: 0.5rem 0 0 0.25rem; font-size: 12px; color: var(--color-ink-muted); }
  .ask button { position: absolute; right: 0.375rem; top: 0.375rem; height: 2.25rem; padding: 0 0.875rem;
    border: 0; border-radius: 0.5rem; background: var(--color-accent); color: var(--on-accent);
    font: 500 13px/1 var(--font-sans); cursor: pointer; }
  .ask button:hover { background: color-mix(in srgb, var(--color-accent) 85%, var(--color-ink)); }

  .ladder { list-style: none; margin: 2.5rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
  .ladder .rung { display: flex; gap: 0.75rem; align-items: flex-start; padding: 1rem;
    background: var(--color-paper-raised); border: 1px solid var(--color-rule); border-radius: 0.75rem; }
  .ladder .num { flex-shrink: 0; width: 1.75rem; height: 1.75rem; border-radius: 0.375rem; display: flex;
    align-items: center; justify-content: center; font-size: 13px; font-weight: 600;
    background: color-mix(in srgb, var(--color-accent) 10%, transparent); color: var(--color-accent); }
  .ladder b { display: block; font-size: 14px; font-weight: 600; color: var(--color-ink); }
  .ladder p { margin: 0.25rem 0 0; font-size: 13px; line-height: 1.55; color: var(--color-ink-muted); }
  .ladder .link { font-size: 12px; color: var(--color-ink-muted); padding-left: 3.25rem; }

  .suite { margin-top: 3rem; }
  .suite-grid { display: grid; grid-template-columns: 1fr; gap: 0.75rem; }
  @media (min-width: 48rem) { .suite-grid { grid-template-columns: 1fr 1fr; } }
  .suite-card { display: flex; flex-direction: column; gap: 0.375rem; padding: 1rem;
    background: var(--color-paper-raised); border: 1px solid var(--color-rule); border-radius: 0.75rem;
    text-decoration: none; color: inherit; }
  .suite-card:hover { border-color: color-mix(in srgb, var(--color-accent) 45%, var(--color-rule)); }
  .suite-card b { font-size: 14px; font-weight: 600; color: var(--color-accent); }
  .suite-card span { font-size: 13px; line-height: 1.5; color: var(--color-ink-muted); }

  .block { margin-top: 3rem; }
  .label { margin: 0 0 0.75rem; font-size: 12px; font-weight: 600; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--color-ink-muted); }
  .series { margin: 1.25rem 0 0.5rem; font-size: 13px; font-weight: 600; color: var(--color-ink-soft); }
  ul.regs, ol.rows, ul.tools { list-style: none; margin: 0; padding: 0; }
  ul.regs { border: 1px solid var(--color-rule); border-radius: 0.75rem; overflow: hidden; background: var(--color-paper-raised); }
  ul.regs .reg-row { display: flex; align-items: baseline; gap: 0.75rem; padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--color-rule-soft); }
  ul.regs .reg-row:last-child { border-bottom: 0; }
  ul.regs .reg-row:hover { background: color-mix(in srgb, var(--color-accent) 6%, transparent); }
  .reg-main { display: flex; align-items: baseline; gap: 0.75rem; flex: 1; min-width: 0; text-decoration: none; }
  .reg-name { flex-shrink: 0; font-size: 14px; font-weight: 600; color: var(--color-accent); }
  .reg-meta { font-size: 13px; color: var(--color-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reg-dls { display: flex; gap: 0.5rem; flex-shrink: 0; }
  .dl { font-size: 12px; color: var(--color-accent); text-decoration: none; }
  .dl:hover, .reg-main:hover .reg-name { text-decoration: underline; }

  ol.rows { border: 1px solid var(--color-rule); border-radius: 0.75rem; overflow: hidden; background: var(--color-paper-raised); }
  .row { display: flex; align-items: baseline; gap: 0.75rem; padding: 0.875rem 1rem;
    border-bottom: 1px solid var(--color-rule-soft); }
  .row:last-child { border-bottom: 0; }
  .row:hover { background: color-mix(in srgb, var(--color-accent) 6%, transparent); }
  .row-num { flex-shrink: 0; width: 1.5rem; height: 1.5rem; border-radius: 0.375rem; display: flex;
    align-items: center; justify-content: center; font-size: 11px; font-weight: 600;
    background: color-mix(in srgb, var(--color-accent) 10%, transparent); color: var(--color-accent); }
  .row-body { min-width: 0; flex: 1; }
  .row-title { display: block; font-size: 14px; font-weight: 600; color: var(--color-ink); }
  .row-desc { display: block; margin-top: 0.125rem; font-size: 13px; line-height: 1.5; color: var(--color-ink-muted); }
  .row-link { flex-shrink: 0; font-size: 13px; color: var(--color-accent); text-decoration: none; }
  .row-link:hover { text-decoration: underline; }

  ul.tools { display: grid; grid-template-columns: 1fr; gap: 0.25rem 2rem; }
  @media (min-width: 48rem) { ul.tools { grid-template-columns: 1fr 1fr; } }
  .tool { padding: 0.5rem 0; border-bottom: 1px solid var(--color-rule-soft); }
  .tool-name { font-size: 14px; font-weight: 600; color: var(--color-accent); text-decoration: none; margin-right: 0.5rem; }
  .tool-name:hover { text-decoration: underline; }
  .tool-desc { font-size: 13px; color: var(--color-ink-muted); }

  .site-footer { background: var(--color-paper-raised); border-top: 1px solid var(--color-rule); margin-top: 3.5rem; }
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
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${header(cfg, name, base)}
${mobileMenu(cfg, name, base)}
<main id="main"><div class="page">
  <section class="hero">
    <h1>${esc(name)}</h1>
    <p class="lede">${esc(lede)}</p>
    <a class="hero-cta" href="#start">New here? Read how to use the site${ICON.chevron}</a>
  </section>

  <form class="ask" action="${esc(base)}${askEnabled ? "/ask" : "/search"}" method="get" role="search">
    <span class="src">${ICON.search}</span>
    <input id="q" name="q" type="search" autocomplete="off" aria-label="${askEnabled ? "Ask a question" : "Search terms"}"
      placeholder="${askEnabled ? "Ask a question, or search for a term…" : "Search terms across all registers…"}">
    <button type="submit">${askEnabled ? "Ask" : "Search"}</button>
    <p class="hint">${askEnabled ? "Answers come from the registers themselves, with citations back to the concepts." : "Search designations and definitions across every published register."}</p>
  </form>

  <ol class="ladder">
    <li class="rung"><span class="num">1</span><div><b>The editions</b>
      <p>${esc(ladderEditions)}</p></div></li>
    <li class="link">↓ each edition is served as</li>
    <li class="rung"><span class="num">2</span><div><b>Entries</b>
      <p>${num(concepts)} concepts, every one a record with its designations in each language, its definition, the edition and clause it came from, and its relations.</p></div></li>
    <li class="link">↓ every entry is reachable through</li>
    <li class="rung"><span class="num">3</span><div><b>Surfaces</b>
      <p>The browser, the REST API, SPARQL, MCP for agents, whole-register exports, and verifiable credentials — one base: <code>${esc(origin + base)}</code>.</p></div></li>
  </ol>

  ${howTo(base)}

  <section class="suite" id="suite">
    <h2 class="label">Part of the Glossarist suite · <a class="dl" href="https://www.glossarist.org/docs/software/">All 8 tools</a></h2>
    <div class="suite-grid">
      <a class="suite-card" href="https://www.glossarist.org/docs/software/desktop">
        <b>Desktop App</b>
        <span>Native GUI editor for concept registries — draft change requests and review proposals without touching YAML.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-ruby">
        <b>Glossarist Ruby</b>
        <span>Ruby SDK — read, write, and validate YAML/GCR datasets; TBX, SKOS, and Turtle export with SHACL validation.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-js">
        <b>Glossarist JS</b>
        <span>JavaScript/TypeScript SDK — the same model for Node and build pipelines, with RDF emitters.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/concept-browser">
        <b>Concept Browser</b>
        <span>The static vocabulary browser this deployment serves — scaffold a project, author concepts, build, and deploy to any host.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-server">
        <b>Glossarist Server</b>
        <span>This service: REST, /docs, SPARQL, MCP, cited answers, credentials — self-hosted on Cloudflare Workers in minutes.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-sparql">
        <b>Glossarist SPARQL</b>
        <span>The zero-dependency SPARQL 1.1 engine behind /sparql — also embeddable in Node, Workers, and browsers.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-mcp">
        <b>Glossarist MCP</b>
        <span>The Model Context Protocol tools behind /mcp — run locally over stdio or against this live endpoint.</span>
      </a>
      <a class="suite-card" href="https://www.glossarist.org/docs/software/glossarist-term">
        <b>Glossarist Term</b>
        <span>The embeddable &lt;glossarist-term&gt; card — one script tag renders live concept cards from this deployment on any webpage.</span>
      </a>
    </div>
  </section>

  <section class="block" id="registers">
    <h2 class="label">The registers</h2>
    ${registers === 0 ? `<p class="lede">No build has been ingested yet — the register catalog is empty.</p>` : groups}
  </section>

  ${tools(base)}
</div></main>
${footer(cfg, meta, origin, base)}
<script>
(function () {
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  var KEY = 'theme';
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
      "SELECT key, value FROM meta WHERE key IN ('build_id','generated_at','site_config')",
    ).all() as Promise<{ results: unknown }>,
  ]);

  const url = new URL(req.url);
  const html = renderHome(
    (catalog.results as RegisterRow[]) ?? [],
    Object.fromEntries(((metaRows.results as { key: string; value: string }[]) ?? []).map((r) => [r.key, r.value])),
    url.origin,
    url.hostname,
    deployment(env).browserMount,
    env.ASK_ENABLED === "true",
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
