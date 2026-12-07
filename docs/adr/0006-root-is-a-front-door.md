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
