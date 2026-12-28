// GET /changelog — the API changelog and stability policy (2027 roadmap item).
//
// The policy: additive changes within /v1 are non-breaking and ship
// continuously; field names are never reused; breaking changes need a new
// API version (/v2) with an overlap window; deprecations are listed here
// with a sunset date before removal.
import { json } from "./http.js";

export const API_STABILITY_POLICY =
  "Additive changes within /v1 are non-breaking and ship continuously; breaking changes require a new API version (/v2) with an overlap window. Field names are never reused, and deprecations are listed here with a sunset date before removal.";

export function changelogDocument(): Record<string, unknown> {
  return {
    api: "/v1",
    policy: API_STABILITY_POLICY,
    releases: [
      {
        version: "1.3.7",
        date: "2026-12-28",
        changes: [
          { kind: "added", note: "GET /v1/alignment/candidates?register=a&target=b — semantic cross-register alignment candidates (glossarist-server#244): a bounded sample of register a's concepts (up to 25 per request, deterministic natural-id order) is embedded and searched semantically against target register b (Vectorize, register-filtered, namespace = lang when given) and merged with a label-match arm (designation normalization: NFKC, case, punctuation and whitespace folded; parenthetical qualifiers folded at score 0.9). A label match outranks a vector-only match. Candidate fields follow the Ruby finder — concept_a_uuid, concept_a_id, concept_b_uuid, concept_b_id, language, term, term_a, term_b, score, definition_similarity, suggested_type (exact_match when definition_similarity >= 0.6 else close_match), ambiguous — plus source (label | vector | both), paste-ready related entries (related_entry_a/b) and ready POST /v1/proposals payloads (proposal_a/b; accepted candidates become related entries through the existing proposal API — no direct writes). Paginated by cursor (source offset), limit capped at 50, daily budget 429 alignment_budget (ALIGNMENT_DAILY_BUDGET, default 300)." },
          { kind: "added", note: "MCP tool alignment_candidates returns the same bounded report; the MCP server card lists it. OpenAPI documents the path and the AlignmentCandidate(sReport) schemas." },
        ],
      },
      {
        version: "1.3.6",
        date: "2026-12-28",
        changes: [
          { kind: "added", note: "GET /v1/registers/{id}/feed — the register's Atom 1.0 change feed served from the ingested build (application/atom+xml; also application/xml, text/xml; Accept: application/json returns the parsed entries as {register, build, updated, entries}). Served byte-for-byte from data/<id>/feed.xml; ETag/304, Last-Modified, and Link: rel=\"alternate\" to the register's dataset page. A build produced before the feed emitter existed answers 404 feed-not-available naming the build id — a feed is never synthesized." },
          { kind: "added", note: "The feed is advertised where the machine surfaces live: /dcat emits a dcat:distribution (dcat:mediaType application/atom+xml) for each register the build carries a feed for, /llms.txt lists one feed URL per register, and the MCP register_feed tool returns the parsed entries." },
        ],
      },
      {
        version: "1.3.5",
        date: "2026-12-21",
        changes: [
          { kind: "added", note: "Product webhook deliveries carry CloudEvents 1.0 binary-mode headers (ce-specversion, ce-id, ce-source, ce-type, ce-time) and RFC 9421 HTTP Message Signatures (hmac-sha256 over @method, @target-uri, content-digest, ce-id, ce-type) with RFC 9530 Content-Digest; legacy X-Glossarist-* headers remain." },
          { kind: "added", note: "docs/contracts.md publishes the webhook event catalog, receiver verification helper (verifyWebhookMessageSignature) and replay instructions." },
        ],
      },
      {
        version: "1.3.4",
        date: "2026-12-20",
        changes: [
          { kind: "fixed", note: "Edition-lineage lookups include incoming edges recorded by newer editions (to_uuid = \"<register>:<uuid>\") — older editions' /v1/concepts/{uuid}/lineage, concept lineage and the MCP get_lineage tool show their successors again." },
        ],
      },
      {
        version: "1.3.3",
        date: "2026-12-20",
        changes: [
          { kind: "fixed", note: "Relation lookups match stored concept IRIs (…/dataset/<register>/concept/<uuid>) as well as legacy bare uuids — /v1/concepts/{uuid}, /v1/concepts/{uuid}/relations and the MCP get_concept tool return the modeled relations again." },
          { kind: "added", note: "GET /v1/ask answer mode follows one hop of the concept graph (typed relations, edition lineage, hyperedge members); graph-expanded citations carry score: null and via: {register, uuid, predicate, direction}. ?graph=off is the A/B control (flat RAG)." },
        ],
      },
      {
        version: "1.3.2",
        date: "2026-12-19",
        changes: [
          { kind: "added", note: "POST /admin/events — admin-token-gated enqueue for product webhook events (register.build-published, catalog.updated)." },
          { kind: "added", note: "Product webhooks — signed (X-Glossarist-Signature: t=…,v1=…) and replay-protected (±300 s timestamp window) delivery of proposal.state-changed, register.build-published, and catalog.updated from a D1 outbox with 24h exponential-backoff retries." },
        ],
      },
      {
        version: "1.3.1",
        date: "2026-12-19",
        changes: [
          { kind: "added", note: "GET /.well-known/oauth-protected-resource and /.well-known/oauth-protected-resource/mcp — RFC 9728 OAuth Protected Resource Metadata for the MCP endpoint (authorization_servers = OIDC_ISSUER when configured; 404 oauth_not_configured otherwise)." },
        ],
      },
      {
        version: "1.3.0",
        date: "2026-12-18",
        changes: [
          { kind: "added", note: "GET /changelog — the public API changelog and stability policy." },
          { kind: "added", note: "POST /v1/registers/{id}/verify resolves the issuer's credential status lists (W3C Bitstring Status List v1.0 or a JSON statuses map, 60 s KV cache); the summary adds suspended/revoked counters." },
          { kind: "added", note: "GET /ontologies/re and /ontologies/re-shacl serve the recognized-entity (re) module ontology and SHACL shapes." },
          { kind: "added", note: "POST /hooks/cloudflare-issues — Cloudflare Notifications webhook receiver (cf-webhook-auth secret, 15-minute body-hash replay window)." },
          { kind: "changed", note: "Paged concept and item listings sort by the clause-aware natural key of the identifier; the opaque cursor is the last row's uuid." },
          { kind: "changed", note: "OpenAPI 3.1 and AsyncAPI 3.0 documents are validated in CI; golden validates Turtle API responses against the vendored SHACL shapes." },
        ],
      },
    ],
  };
}

export async function changelogEndpoint(): Promise<Response> {
  return json(changelogDocument());
}
