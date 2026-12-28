# Cost model

What the Glossarist vocabulary service costs to run, what drives the bill, and
the guards that keep any single surface from becoming an open meter. Stated
for the reference OIML deployment (`vocab.oimlsmart.org`, paid Cloudflare
account) and the same shape for any tenant — a deployment is configuration,
so its cost is the same formula with its own data volumes.

## Shape

Everything runs on Cloudflare's edge: Workers (the API, SPARQL, MCP, static
site and front door), D1 (relational index), R2 (immutable per-build
artifacts), KV (a build-id hint only), Vectorize (semantic index) and, only
for Ask, Workers AI. There is no JVM fleet, no search cluster, no database
server, and no CDN bill — the static site is streamed from R2 by the Worker
under the same origin as the API.

## Fixed platform cost

- **Workers Paid plan** — the base plan ($5/month) is what unlocks Durable
  Objects (the editorial `ReviewQueue`), Queues (ingest fan-out) and the
  platform tier; Workers for Platforms is only needed when the multi-tenant
  dispatch (SDO tenant #2+) is switched on. The reference deployment runs on
  the paid plan even when those features are idle.
- **No per-seat or per-register licence** — a new register is rows and
  objects in the existing namespaces, not a new installation.

## Volume drivers (reference deployment, 2026-12-16)

| Store | What is in it | Size at reference |
|---|---|---|
| R2 (`glossarist-artifacts`) | One immutable site tree per build (`builds/{build_id}/…`), plus the per-register interchange exports and bundled ontologies | ~45,300 objects / ~382 MB per switching build |
| D1 (`glossarist`) | 16 registers · 11,350 concepts · 15,714 designations · 11,356 items · definitions, sources, relations, lineage, proposals, credentials | tens of MB — inside D1's free/entry tier at this scale |
| Vectorize (`glossarist-semantic`) | One vector per `(register, uuid, lang)` entry, 1,024-dim bge-m3, one namespace per language | 15,714 vectors |
| KV (`VERSIONS`) | The build id of the served build — a hint written by the ingest | one key |
| Workers AI | `@cf/baai/bge-m3` for the embed sweep (`POST /admin/embed`) and one query embedding per Ask; `@cf/meta/llama-3.3-70b-instruct-fp8-fast` only for a budgeted Ask answer | paid per token / per call |

Read traffic is the cheapest thing in the system: a concept lookup, a keyword
search or a SPARQL query is a small D1/R2 read at the edge. The dominant
variable costs are Workers AI (semantic embeddings and Ask generation) and
Durable Object time (only while an editorial review workflow is active).

At launch-like traffic (≈1,000 lookups/day, ≈10 SPARQL queries/day, semantic
search off until enabled) a tenant of this shape is **under $5/month
equivalent compute** — the paid plan's included allowance covers it.

## Guards that cap the variable surfaces

- **Ask answers** — `takeBudget()` in `src/ask.ts` keeps a per-day counter in
  D1 `meta` (`ask_daily`) against `ASK_DAILY_BUDGET` (default **300
  answers/day**, approximate across isolates); the 301st answer returns `429
  ask_budget` while retrieval-only `mode=search` keeps working. The question
  is capped at 500 characters (`query_too_long`); one retrieval + at most one
  generation per request; no hits → no generation; the system prompt is
  derived from the deployment's own site-config.
- **Embeddings** — run as an admin sweep (`POST /admin/embed`, admin-token
  gated), one batch per call, idempotent vector ids; the Workers AI embed
  model is the only call. The sweep is not on any public request path.
- **Semantic search** — one bge-m3 embedding + one Vectorize query per
  request, `limit` clamped to 25 (topK ≤ 3× at most), one language namespace
  per query.
- **Alignment candidates** — one batched bge-m3 embedding for the sampled
  source concepts (at most 25) + at most 25 Vectorize queries (`topK` 5) per
  request, `limit` clamped to 50, `min_score` filtering, and a per-day
  counter in D1 `meta` (`alignment_daily`) against `ALIGNMENT_DAILY_BUDGET`
  (default **300 requests/day**, approximate across isolates) — the 301st
  request returns `429 alignment_budget`.
- **SPARQL** — engine-level cost ceiling (`sparql_cost`), wall-clock deadline
  (`sparql_timeout`) and a read-only engine; a whole-store scan is refused
  before it costs CPU.
- **No managed-AI dependency** — the Ask answer path is local RAG over the
  register's own R2 documents; a bound AI Search instance (the #37 trial
  path) takes precedence only if the owner creates one. No token → no bill.
- **Static delivery** — the site is served from R2 through the Worker; no
  third-party CDN or font service (fonts are self-hosted) so there is no
  egress-metered dependency.

## Multi-tenant metering

In the Workers-for-Platforms shape each tenant gets its own D1, R2 prefix,
KV namespace, Vectorize index and DO facet; the dispatch worker writes a
**meter row** per request-class to a platform-level D1 (`platform_meters`:
tenant, route-class, count, …), rolled up hourly. The meters measure our
costs and are shown to tenants — they are never used to silently throttle a
tenant; the platform-level AI/Vectorize budgets are the shared ceiling.

## Where to look

- `/conformance` — live service classes and their evidence.
- Workers Observability (full head sampling on production and staging) —
  request/latency/error dashboards for the run rate.
- `docs/EVIDENCE.md` — measured ingest sizes and sweep counts.
- `docs/first-tenant-dry-run.md` — worked tenant cost note.
- `docs/deploy-new-client.md` — the one-command journey and its resource
  provisioning.
