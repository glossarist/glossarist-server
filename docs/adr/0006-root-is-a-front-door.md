# ADR 0006 — the origin root is a human front door, not a redirect

- Status: accepted (2026-12-06)
- Context: the origin root `https://vocab.oimlsmart.org/` answered `308` to
  `/vocab/` because the browser build is compiled under the `/vocab/` base
  path and the root hosts the machine surfaces (`/v1`, `/sparql`, `/mcp`,
  `/id`, `/dcat`, `/prov`, `/ontologies`, `/conformance`, `/profile`). A human
  typing the bare domain was bounced straight into one mount with no
  introduction to the systems behind it — the front door of the platform did
  not exist.
- Decision: `GET /` serves a server-rendered home page (`src/home.ts`) built
  live from the register catalog. It is introductory and instructional: a
  "How to use this site" section walks through the common tasks (find a term,
  read a concept page, ask in plain language, compare editions, download a
  register, connect software, propose a change) with working example links;
  below it the registers are grouped by series with concept counts and direct
  data links, and the tools (browser, ontology, SHACL shapes, REST, SPARQL,
  ask, agents/MCP, trust, linked data, curation) each get a card. A question
  box submits into the browser's ask view (`/vocab/ask?q=`). The page is a
  service description — it does not reference any external proposal,
  announcement or audience. It needs no assets, no client JS, and no build
  coupling. The `/` route is part of the OpenAPI document; the route-table
  drift guard pins it. `siteKeyFor` keeps the `/` → `/vocab/` redirect only
  as a defensive fallback for non-GET methods.
- Consequences: the domain root is a person-readable site about the
  vocabulary systems, including SHACL; machine behavior on root paths is
  unchanged; the golden suite pins the home content (`site-index` now
  asserts the SHACL, ask and API links by body content, not just status);
  register counts on the page are always live, never hardcoded.
- Amendment (2026-12-11): the page mounts the house shell's machinery —
  `tokens.css` from `@oimlsmart/site-shell` (vendored, served at `/shell/`),
  its header / hero / footer anatomy, its theme contract (`dark` on `<html>`,
  a persisted light/dark preference) and the platform theme's type — so
  "no assets, no client JS" no longer holds literally: the page loads two
  same-origin stylesheets, three brand/type assets, and carries one small
  inline script (theme bootstrap + toggle + mobile menu). What still holds
  is the substance: server-rendered live from the register catalog, no
  build coupling to any site build, counts always live. The content
  structure (how-to, registers, tools, question box) is unchanged.
- Amendment (2026-12-11, later): the page styles from the shell's own
  tokens. The platform-theme override block (Inter, Source Serif 4,
  `#f0eae2`, slate) is gone: `tokens.css` now supplies the semantic
  variables and the Plex/Fraunces type stacks in both themes, the
  self-hosted kit at `/fonts/` is the house stack (byte-identical to the
  vocabulary repository's `fonts/`), and the page declares only its
  chrome literals (`--chrome`, `--h1`, `--accent-text`, `--hover-wash`),
  mapped to the palette. "Use the site-shell style fully" is now literal.
- Amendment (2026-12-11, config-driven): the front door renders from the
  deployment's site-config (D1 meta `site_config`, written at ingest from
  the build's `site-config.json`) with strictly neutral defaults. The
  shared source carries no client branding: the OIML marks, font kit,
  shell tokens, house name, footer links, copyright and the
  `oiml-smart-theme` storage key are gone from the repository; the
  deployment supplies title, description, logo and footer-logo pairs,
  accent colors, font slots and kit, surface palette, footer navigation,
  owner/social links, vendor credit, copyright, base path and
  dataset-group labels through the same channels `concept-browser`
  accepts (plus `branding.font_css`, `branding.theme_light`,
  `branding.theme_dark`). The theme storage key is `theme`, matching the
  browser. Accent-fill text color is computed from measured contrast, not
  assumed. Unconfigured deployments render the request hostname as the
  name over a grayscale palette. ADR rationale unchanged: live rendering,
  no site-build coupling.
