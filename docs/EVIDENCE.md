# Evidence — glossarist-server v1 (live 2026-11-27)

Deployment: https://vocab.oimlsmart.org (branded custom domain; same Cloudflare account as the worker) and https://glossarist-server.oimlsmart-06c.workers.dev (technical fallback).

## Wave 1 additions (live 2026-11-28)
- **Semantic search** (#36): 12,365 designation vectors (Workers AI bge-m3, 1024-dim, per-language Vectorize namespaces); `/v1/search?semantic=true` live; **cross-lingual verified** (English query → French designations, score 0.62; designation-level — definition-level embeddings sharpen it, noted as future work). MCP tool `search_concepts_semantic` live (protocol 2026-07-28 negotiation + git-dep interim pending the owner's v0.2.0 tag).
- **SHACL** (#33): `/ontologies/gloss-shacl` serves the generated 46-shape artifact (conneg; generation pipeline concept-model#96); ingest validation gate with honest statuses (pass / vacuous-pass — OIML aggregates are pure SKOS, pending the dual-typing decision glossarist-js#157 — / validator-unavailable).
- **/conformance** (#38): 12 ISO-19135-style classes with honest statuses and evidence links.
- **Editorial workflow** (#45): design note + slices 0–5 live — **round-trip proven on GitHub**: proposal branch → PR [glossarist/vocab-scratch#1](https://github.com/glossarist/vocab-scratch/pull/1) → squash-merged (938e1ca) → proposed content verified on main (2026-11-28); local-git proof in scripts/proposal-roundtrip.mjs. The in-Worker GitHubBridge activates with GH_TOKEN + GH_REPOS (owner-gated secrets) — procedure config API (FERIN machine-profile validation, vim-2012 configured live), proposal core (state machine from the register config, append-only events, admin-token gates pending OAuth role binding), GitHub bridge architecture (token-gated, honest 503 accept without it), **round-trip proven on a scratch dataset repo** (draft → submitted → under-review → accepted, real git merge; scripts/proposal-roundtrip.mjs).
- **Sweep wiring** (#45 slice 5, PR #84): `POST /v1/sweep` (admin-token gated) + cron `scheduled` handler; per-register control-body window from the FERIN config (`x-glossarist.minReviewWindowDays`, default 14); report logged until the Email Service binding is configured (owner-gated). PR #84 also repaired main — the ReviewQueue DO and sweep sources from PR #80 had not landed (main did not build standalone). The CLI twin lives in glossarist-ruby (PR glossarist/glossarist-ruby#286: `glossarist proposal open|status`, local git round-trip + GitHub PR opening, FERIN trailers, 33 specs).
- **Units tenant** (#41): si-units (126, qudt:Unit) + si-quantities (200, qudt:QuantityKind) live from unitsdb (QUDT typing, MIT/NIST-PD provenance); typed SPARQL verified. IEV subset + SIDF crosswalk tenants built and staged (owner-gated: IEC licensing, deploy go).
- **CIE tenant** (#40): cie-2011 (1,448) + cie-2020 (1,347) registers live; `/cie/` site; **cross-tenant SPARQL** (CIE + OIML in one queryable store).
- **Browser features** (#259/#260/#266/#267): relation graph view (vim-2012 graph: 241 nodes / 1,165 edges live; three section-only registers honestly emit empty graphs with a projected-out explanation), curation queues (per-register worklists: e.g. oiml-complete — 0 invalid / 6,031 missing translations / 6,031 without sources), and **tree/facet navigation** (#267 — `/dataset/{id}/browse` with a clause tree and languages/status/standards facets; `data/<register>/navigation.json` live for all 11 registers), all live at /vocab/ after the 0.7.143 redeploy (45,096 files additive into the live build prefix; golden 37/37 held throughout — additive uploads into `builds/{build_id}` never touch the switch; full-URL coverage sweep for the gap proof). Root-caused en route: the 0.7.143 tarball shipped `cli/index.mjs` mode 0644, so installs silently fell through to a global concept-browser 0.7.140 (no curation lines, non-exiting generate) — fixed in concept-browser#269 (exec bit + regression test); the vocab lockfile was also found still resolving the git interim, re-pinned to the registry artifact (oimlsmart/vocab#132/#133).
- **/llms-full.txt** + **OpenAPI 3.1 completion** (21 paths, 5 schemas) + **AsyncAPI 3.0** (/mcp transport + planned webhook channels) + observability (Logs + Traces).
- **Engine** (sparql#17/#19–#21): subqueries, BIND, MINUS, EXISTS/NOT EXISTS → 21/26 = 81% coverage; bench suite (4.9 ms warm total).

## Golden suite (run against production)
**37 pass, 0 fail on both origins** (vocab.oimlsmart.org + workers.dev, 2026-11-29) — the original 24 cases plus: conformance, semantic search (plain + cross-lingual), CIE site index, cross-tenant SPARQL, /asyncapi.json, the proposal API (list, create-refusal, transition-refusal, honest no-bridge) and **sweep-refusal** (POST /v1/sweep without a token → 401 Problem). — earlier figures: 36 (Wave-2 sweep wiring), 32 (round-trip wave), 24 (Wave 1).

Two production bugs the suite caught and killed: (1) If-None-Match used byte comparison while the runtime serves compressed responses with weakened validators — fixed to RFC 7232 weak comparison (#50); (2) directory URLs built a double-slash R2 key for the clean-URL index fallback, then served it as octet-stream — fixed at the mapping layer + fallback content-type (#51, #52).

## Latency (3 samples, 2026-11-27)
| Route | Cold | Warm |
|---|---|---|
| /v1/search?q=measurement | 29.9 s (isolate cold start + hydration) | 15–23 ms |
| /sparql (FILTER regex+lang over all registers) | 16.1 s (hydrate 11 aggregates from R2) | 18–33 ms |

Warm-isolate SPARQL at ~20 ms covers the full 8177-concept corpus. Cold-start improvement (lazy per-register hydration) is queued for Phase 2.

## SPARQL engine coverage (glossarist-sparql, W3C SPARQL 1.1 subset)
Denominator: a 26-item query-surface checklist appropriate to read-only vocabulary data access (query forms, solution modifiers, graph patterns, expressions, prologue).

| Family | Implemented | Missing (honest) |
|---|---|---|
| Query forms | SELECT, ASK, CONSTRUCT, DESCRIBE (4/4) | — |
| Graph patterns | BGP, OPTIONAL, UNION, VALUES, MINUS (5/5) | — |
| Solution composition | subqueries, BIND, EXISTS/NOT EXISTS (3/3) | — |
| Expressions | FILTER, &&, \|\|, !, regex/str/lang/datatype/bound, = != < > <= >= (3/3) | — |
| Solution modifiers | DISTINCT, ORDER BY ASC/DESC, LIMIT, OFFSET (4/4) | — |
| Prologue | PREFIX, BASE (2/2) | — |
| Datasets | — (0/2) | FROM, FROM NAMED/GRAPH (single-graph store by design) |
| Query forms note | DESCRIBE shipped (4/4 forms) | — |
| Advanced | property paths (alternatives, ZeroOrMorePath, OneOrMorePath, inverse, ZeroOrOnePath), aggregates + GROUP BY/HAVING (3/3) | — |
| Projection | plain variables (1/1) | (expr AS ?var) — semantic need partly covered by BIND |

**Coverage after DESCRIBE (glossarist-sparql#25, 2026-11-30): 24/26 = 92%** — simple DESCRIBE (symmetric closure over the single default graph, WHERE-bound vars, multiple terms; query forms 4/4) joins the paths completion (glossarist-sparql#24, 2026-11-30): 23/26 = 88% — OneOrMorePath (`elt+`), inverse (`^elt`, binds tighter than `|`), and ZeroOrOnePath (`?`) join the paths story; nested compositions (`(^a|b)+`) fall out of the recursive evaluator; alternatives fixed to set-union distinct per §18.4; bench 11 queries with no material regression (glossarist-sparql#24, 118/118 engine tests). Wave-2 figure: 22/26 = 85% (glossarist-sparql#22) of the defined read-access surface — aggregates (COUNT/SUM/MIN/MAX/AVG/SAMPLE/GROUP_CONCAT), GROUP BY/HAVING, (expr AS ?var) projections, and the property-paths stretch (alternatives + ZeroOrMorePath with ALP cycle protection) landed; bench extended to 10 queries, 12.96 ms warm total (88/88 engine tests). Wave-1 figure: 21/26 = 81% (glossarist-sparql#19–#21). — subqueries, BIND, MINUS, EXISTS/NOT EXISTS added; a bench suite shipped (8 queries over a 5,000-quad fixture, 4.9 ms warm total; 49/49 engine tests green). Pre-Wave-1 figure corrected to 17/26 = 65% (the earlier "18/26" double-counted one row). Paths (all forms incl. OneOrMorePath/inverse/ZeroOrOnePath) and DESCRIBE shipped (#24/#25); the remaining 2 items — FROM/FROM NAMED — require a multi-graph store redesign and are honestly unreachable on the current single-graph store. **All of it is live on the endpoint since glossarist-sparql 0.1.4 + the server dep bump (deployed 13bd5e76, 2026-12-01): DESCRIBE of si-units/concept/ampere returns the full closure in Turtle, elt+ parses, FROM returns the honest single-graph error — live-verified.** SPARQL UPDATE is out of scope permanently — the endpoint is read-only by design (writes go through the register procedure). Engine roadmap with runnable-gap notes: https://github.com/glossarist/docs/blob/main/cookbook/sparql-cookbook.md#5-engine-roadmap-honest-non-coverage. Two earlier gaps (`<=`/`>=`, unary `!`) were found by live-probing the production endpoint while verifying the cookbook and fixed in glossarist-sparql#14.

## Coverage
- Registers ingested: 11 (VIM 1984–2012 lineage, VIML 1968–2022, oiml-complete). g18-2010/g18-202X pending their site-config inclusion in oimlsmart/vocab (OIML's own consolidation work — tracked).
- Lineage coverage: 0 — reported honestly; edition supersession is not yet modeled in the datasets (OIML consolidation TODO).
- Concepts in the aggregates are typed `skos:Concept` (dual-typing `gloss:Concept` is an owner decision tracked in glossarist-js#157).

## Architecture note (parity)
Per-concept artifacts (json/ttl/tbx/jsonld/yaml) are served by the tenant's static host (today: oimlsmart.github.io/vocab, mirrored at www.oimlsmart.org/vocab) — `/id` IRIs and RDF-form requests 303 to them. The Worker serves aggregates (R2), the full dynamic API, SPARQL, MCP, /dcat, /prov, /ontologies, and the site upgrade path (#25: R2-backed static streaming — Workers Static Assets ruled out by the 45,130-file/576 MB build). Per-concept R2 mirroring is a Phase-2 option.

## Generic-items core, slice 2 proof (#46, 2026-11-29)
Glossary runs unchanged over the generic core, verified locally (local-staging equivalent — no production flag flip): local D1 seeded via `scripts/ingest.mjs --local --push --enable-class glossary` (11 registers, 8,177 concepts → `items` rows projected); `wrangler dev` + `GET /v1/items?register=vim-2012&class=glossary` → 200 with item rows through the registry projection; `class=unit` → 409 gated; `GET /v1/registers/vim-2012/concepts` byte-identical v1 shape. The `--enable-class` gate is staging/local only — production `item_classes.enabled` stays 0 until tenants need it (owner decision).

## Generic-items core, slice 3 (#46, 2026-11-29)
Unit and quantity classes render through the registry, verified locally (production flags stay 0 — owner decision): the `quantity` item class registered (ISQ, qudt:QuantityKind); ingest gained `--class <id>` to project rows under a chosen class; the item_classes seed now UPSERTs so registration never flips an enabled flag. Local proof: glossarist-units-tenant ingested as `unit` (si-units, 126) and `quantity` (si-quantities, 200) items; `/v1/items?register=si-units&class=unit` → 200 (ampere, …); `class=quantity` → 200 (1st hyperpolarizability, …); a unit query on a glossary register returns an honest empty list; glossary flags survive re-ingest.

## Wave 3 additions (2026-11-29)
- **Generic-items core** (#46, PRs #88/#89/#90): item-class registry (glossary/unit/quantity) + `items` table under the existing schema; `/v1/item-classes` public, `/v1/items` flag-gated 409 (production flags 0 — owner flip); glossary-over-generic-core local proof (slice 2); unit + quantity classes through the registry from the units tenant (slice 3); ingest `--local`/`--class`/`--enable-class`.
- **Web editor floor** (#47, concept-browser #270/#272/#273/#274/#275/#276 + server #92): CR skeleton → concept edit form (unknown-field preservation by construction) → **structured changes → real dataset-file writes** (slice 2b: round-trip proven — `concepts/1.1.yaml` written on merge, verified by YAML parse-back + glossarist-js ConceptParser) → review diff (form-model projection, LCS) → translate + outdated detection (honest-unknown rule) → collections/batch (safe filter grammar, preview before submit) → i18n (20 locales per the glossarist-ruby LANG_CODES SSOT — the roadmap's "22" was wrong; `ara` → RTL) + math previews (Plurimath→MathML — "KaTeX" was wrong, not a dependency) + `/editor/help`. 1888 vitest tests + Playwright smoke, vue-tsc strict throughout. Honest limits in-app: identities via OAuth role binding (owner-gated); first live git-data-API commit awaits GH_TOKEN.
- **concept-model #97, all four increments** (#102/#104/#103/#105): core/gloss/units module split (combined artifact graph-identical; one-way dependency + union enforcement in validate-ontologies); units/quantity model (shapes 46→50, `ontologies/units.ttl`); partitive lineage reconciliation + **#99 fully closed — all 6 OWL-vs-SHACL divergences resolved at the shared source** (langString trio #100; completeness/presence/count skos ranges; hasSubfigure → Figure per unanimous model+emitter+shapes evidence); Agent machinery in core (shapes →53/240, agent-role taxonomy). EULA findings for the units model reported on #97/#104 — the license-clean **determination is the owner's** (unitsdb LICENSE.md MIT+NIST-PD vs README CC-BY 4.0 conflict flagged; QUDT CC-BY attribution; UCUM separately licensed; sdu-smart BSD-2).
- **Multi-tenant runbook + first-tenant dry run on paper** (#87/#91): WfP dispatch hosting our image per tenant, per-tenant D1/R2/Vectorize + DO Facets, metering, GATE-marked onboarding checklist, worked IEV-paper example with the five owner decisions.
- **Golden 39/39 both origins** (vocab.oimlsmart.org + workers.dev) at close; worker deployed from main (76da63ca).

## Release wave (2026-12-01)
- glossarist-sparql **0.1.4** (paths + DESCRIBE + honest errors) published; server on ^0.1.4 — the endpoint serves **24/26 = 92%**.
- glossarist-js **0.4.66** (agent-role taxonomy IRIs + scheme quads, units/quantities output-set projections, semantic-search client) published.
- concept-browser **0.7.144** (grammar fields, sources/relations editing, edition-diff view, revision lineage, dirty guard, form follow-ups) published with the Playwright smoke gate green.
- glossarist-ruby: #286 (proposal→PR bridge CLI) + #287 (unitsdb ingest helpers, `unitsdb ~> 2.2` dependency APPROVED) + #288 (release.yml trigger fix) + #289/#290 (lutaml #1272 hardening incl. the plain-Hash residual) + #291 (translations default fix) merged.
