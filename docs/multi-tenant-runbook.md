# Multi-tenant runbook (draft) — onboarding the first external SDO

Status: DRAFT — preparation only. **No external onboarding without owner go** (every
step marked GATE touches shared infrastructure or external parties).

The stack today runs one deployment per tenant (vocab.oimlsmart.org on the
`oimlsmart` Cloudflare account; cie-eilv, iala-vocab as dataset sites). This runbook
describes the platform path — many tenants on shared Workers infrastructure — using
Workers for Platforms (WfP) dispatch, per-tenant metering, and Durable Object Facets.
Preparation for the first external SDO; nothing here is deployed.

## 1. Topology

| Layer | Today (single-tenant) | Platform path |
|---|---|---|
| API worker | one `glossarist-server` worker, custom domain per tenant route | WfP **dispatch namespace**: `api` uploads tenant workers; the dispatch worker routes `Host` → tenant script |
| Static site | R2 `builds/{build_id}/site/…` per deployment | per-tenant R2 namespace or key prefix `t/{tenant}/builds/{build_id}/…` |
| D1 | one `glossarist` DB, `registers` keyed by register id | per-tenant D1 DB (strong isolation; cheap — registers are small) |
| Vectorize | per-language index namespaces | per-tenant index (`glossarist-semantic-{tenant}`); embeddings pipeline reads tenant config |
| Durable Objects | `REVIEW_QUEUE` per register | **DO Facets**: same DO class, per-tenant facet → isolated storage + billing dimension |
| MCP | same worker, `/mcp` | unchanged; tenant identity from the dispatch route |

Why per-tenant D1 + shared dispatch: a tenant's registers/concepts/proposals are
strongly theirs (regulatory data); the dispatch worker is stateless routing. This
matches the WfP model where the platform (us) owns the namespace and tenants upload
only their config, not arbitrary code — the tenant worker is OUR `glossarist-server`
image instantiated with tenant bindings. Tenants never upload code (that would be a
different, unreviewed trust boundary — owner gate if ever wanted).

## 2. Dispatch namespace (GATE: requires the platform account + WfP enabled)

1. `wrangler dispatch-namespace create glossarist-platform` (owner account).
2. Upload the tenant image: same `glossarist-server` build, bindings templated:
   `DB` → tenant D1 id, `ARTIFACTS` → tenant bucket/prefix, `VERSIONS`/`VECTORIZE` →
   tenant ids, `REVIEW_QUEUE` → facet name = tenant.
3. Dispatch routing: Host-based (`{tenant}.vocab.example.org`) via the dispatch
   worker's `fetch`; custom-domain CNAMEs point at the namespace (DNS token = owner).
4. Outbound: same `GH_TOKEN`-less posture as today — per-tenant `GH_REPOS` map comes
   from tenant config in D1 `meta`, secrets per tenant via WfP secret bindings (GATE).

## 3. Per-tenant metering

- **What counts**: /v1 API requests, SPARQL queries, MCP tool calls, semantic searches
  (Workers AI calls), R2 reads, DO requests.
- **How**: the dispatch worker (or a shared middleware module in the image) appends a
  meter row to a **platform-level** D1 (`platform_meters`: tenant, route-class, count,
  bytes, ai_units, at) — batched per request via `ctx.waitUntil`, never blocking the
  response.
- **Aggregation**: hourly rollup (Workflows or cron) into `platform_usage_hourly`;
  invoices/reports derive from that. DO Facets give per-tenant DO billing dimensions
  automatically for review queues.
- **Honesty rule**: meters measure our costs; they are shown to tenants, never used to
  gate availability while a tenant is current on payment (that's an owner policy
  decision, not an engineering default).

## 4. Tenant onboarding checklist (every item owner-gated unless marked auto)

1. (auto) Tenant record: id, display name, canonical origin (`CANONICAL_ORIGIN`
   pattern — stable IRIs independent of serving host), GH repos map.
2. (auto) Provision: D1 DB + schema migration, R2 prefix, KV id, Vectorize index
   (skip until semantic is enabled), DO facet id.
3. (GATE) DNS + certificate: hostname CNAME + CF cert (DNS token).
4. (GATE) Git SSOT: dataset repo created under the tenant's org or ours (owner picks);
   proposal bridge credentials (GH_TOKEN per tenant) installed as WfP secrets.
5. (auto) First ingest: dataset repo → R2 + D1 (scripts/ingest.mjs with tenant env).
6. (GATE) Workflow config: FERIN register specification PUT per register (roles and
   control-body identities are the tenant's to state — we never invent them).
7. (auto) Golden suite against the new origin — must be green before handoff.
8. (GATE) Handoff: credentials, runbook URL, escalation contact.

## 5. Isolation & failure containment

- Tenant D1s are separate databases — no cross-tenant query by construction. The
  current cross-tenant SPARQL demo (CIE + OIML in one store) is a **single-account
  convenience**, not the platform model; on the platform, cross-tenant query would be
  an explicit federation feature (out of scope until a tenant asks).
- R2 key guard already rejects `..`; tenant prefix is derived from the dispatch route,
  never from user input.
- Rate limits: per-tenant limits at the dispatch worker (KV token bucket) protect the
  shared AI/Vectorize budget.
- The `../` R2-key and build-prefix incidents (2026-11-29) are codified here as
  invariants: uploads always go through the manifest+accounting driver; `build_id`
  flips are full-ingest events, never used for single-asset deploys.

## 6. What we deliberately do NOT build yet

- Tenant-uploaded code (WfP custom workers) — trust boundary changes, owner decision.
- Self-serve onboarding portal — first tenants are hand-held by us.
- Cross-tenant SPARQL federation — needs a multi-graph store story first (the honest
  single-graph limitation in docs/EVIDENCE.md applies).
