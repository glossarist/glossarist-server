# API contracts — Problem Details codes, `?lang=`, emitter version keys

The write-ups the red-team review (glossarist-server#11) asked for: the
error-code taxonomy, the `?lang=` parameter semantics, and the
emitter↔reader version-key contract. Each is enforced by tests or code, not
just prose.

## Problem Details error-code taxonomy

Every non-2xx API response is RFC 9457 Problem Details
(`content-type: application/problem+json`) with the shape

```json
{ "type": "https://glossarist.org/problems/<code>", "title": "…", "detail": "…", "status": 404 }
```

`type` is the stable machine-readable identifier — clients branch on the
`<code>` suffix of the URI, never on `title`/`detail` (those are human text
and may change). Codes currently emitted by `src/`:

| Code | Status | Meaning |
|---|---|---|
| `alignment_budget` | 429 | The daily alignment-candidate budget is used up (`ALIGNMENT_DAILY_BUDGET`, default 300; resets daily) |
| `alignment_failed` | 502 | The embedding or vector query on the alignment route failed |
| `ask_budget` | 429 | The daily answer budget is used up |
| `ask_disabled` | 409 | Ask-the-register is not enabled on this deployment |
| `ask_failed` | 502 | AI Search query failed |
| `bad_batch` | 400 | The uploaded batch is not valid NDJSON / exceeds a batch limit |
| `bridge_unavailable` | 503 | No PR bridge configured for this register |
| `feed-not-available` | 404 | The ingested build carries no Atom feed for the register (`detail` names the build id) — no feed is synthesized |
| `forbidden` | 403 | The authenticated subject lacks the required role |
| `format_not_offered` | 406 | This document is offered as JSON-LD or Turtle only |
| `internal` | 500 | Internal error |
| `invalid_attestation` | 400 | `attestation` must be the envelope `{credential (signed), proofSuite, validFrom?, validTo?, statusList?}` |
| `invalid_cursor` | 400 | The alignment cursor is not a non-negative integer offset |
| `invalid_json` | 400 | Request body must be JSON |
| `invalid_limit` | 400 | The alignment `limit` is not a number (it is clamped 1..50) |
| `invalid_min_score` | 400 | The alignment `min_score` is not a number |
| `invalid_proposal` | 400 | `register` and `title` are required |
| `invalid_transition` | 409 | The transition is not legal from the proposal's current state |
| `invalid_workflow_spec` | 422 | Workflow specification failed validation |
| `issuer_unconfigured` | 503 | No issuer key is configured on this deployment |
| `items_class_not_enabled` | 409 | The item data plane is not enabled for this class |
| `method_not_allowed` | 405 | The route exists but not for this method |
| `no_attestations` | 404 | No attestations are recorded for that item |
| `not_found` | 404 | The requested resource does not exist in this build |
| `not_ingested` | 503 | No build has been ingested yet |
| `profile_unavailable` | 503 | The SKOS profile document is not available in this build |
| `query_required` | 400 | The `q` query parameter is required |
| `query_too_long` | 400 | The question exceeds the 500-character cap |
| `register_required` | 400 | The `register` query parameter is required |
| `replayed_webhook` | 409 | The same webhook delivery was already accepted within the 15-minute replay window |
| `source_required` | 400 | Where the attestation was obtained must be recorded (provenance) |
| `sparql_cost` | 400 | Query exceeded the solution ceiling |
| `sparql_error` | 400 | Query evaluation error (message in `title`) |
| `sparql_syntax` | 400 | SPARQL syntax error |
| `sparql_timeout` | 408 | Query exceeded the wall-clock deadline |
| `suite_unavailable` | 409 | The requested proof suite is not available on this deployment |
| `target_required` | 400 | The alignment route's `target` query parameter is required |
| `unauthorized` | 401 | Authentication is required (admin token or OIDC bearer) |
| `unknown_concept` | 404 | Unknown concept |
| `unknown_entity` | 404 | Unknown entity |
| `unknown_format` | 404 | Unknown format — supported: jsonld, turtle, csv, gcr |
| `unknown_item` | 404 | No register item with that uuid |
| `unknown_item_class` | 404 | Unknown item class |
| `unknown_ontology` | 404 | Ontology not present in the current build |
| `unknown_proposal` | 404 | No such proposal |
| `unknown_register` | 404 | Unknown register |
| `unknown_source` | 404 | No bibliography record for that URN |
| `uuid_required` | 400 | The entry uuid is required |
| `workflow_not_configured` | 409 | This register has no editorial workflow configured |
| `webhook_unconfigured` | 503 | `CF_ISSUES_WEBHOOK_SECRET` is not set on this deployment |

Statuses follow the standard meanings (400 bad request, 401 unauthenticated,
403 unauthorised, 404 unknown, 406 unacceptable, 408 timeout, 409 conflict,
422 semantic validation, 429 rate/budget limit, 502 upstream failure,
503 unavailable/not configured).

## API stability policy

`/v1` is additive-only: new endpoints and new response fields ship continuously, field names are never reused, and deprecations carry a sunset date before removal. A breaking change requires a new API version (`/v2`) with an overlap window. The machine-readable changelog is served at `GET /changelog` (`{ api, policy, releases[] }`), alongside the versioned OpenAPI document (`GET /openapi.json`, currently 1.3.7).

## `?lang=` semantics

`lang` names an ISO 639-2/T or 639-2/B code that matches the dataset's
language tags exactly (as in `registers.languages`, e.g. `eng`, `fra`,
`deu`, `pol`, `spa`).

- **Absent** — no language filter: every language in the register is
  searched/returned.
- **Present** — accepts only rows whose language equals `lang` (exact
  compare, case-sensitive — use the lower-case codes). An unknown language
  is not an error; it simply matches nothing.
- **Where it applies** — `GET /v1/registers/{id}/concepts?lang=`,
  `GET /v1/search?lang=` (keyword arm), `GET /v1/search?semantic=true&lang=`
  (the Vectorize namespace is the language code), `GET /v1/ask?lang=`, and
  the MCP tools' `lang` options.
- **Default and fallback order — from the deployment's own site config.**
  `site-config.yml`'s `ui_languages` list (the built `site-config.json`
  field `uiLanguages: [{ code, label }]`) declares the languages the site
  offers to people; the first entry is the default display language and
  the list order is the fallback order. The API stores the built config in
  D1 `meta.site_config` and serves it; the `/v1/ask` definition lookup uses
  the requested `lang`, then `eng`, then the document's own languages.
- **Unknown `lang`** returns an empty result set, never an unsupported-media
  error and never an arbitrary fallback language.

## Emitter↔reader version-key contract

The concept-browser build is the emitter; the server ingest is the reader.

- **Artifact `schemaVersion`** — concept-browser stamps `schemaVersion:
  "1.0.0"` on every dataset's `manifest.json`, `index.json` and
  `index-meta.json`. The server reader's accepted set is
  `SUPPORTED_ARTIFACT_SCHEMA_VERSIONS` in `src/artifact-contract.ts`;
  `scripts/ingest.mjs` refuses (exit 2) a manifest whose `schemaVersion` is
  not in that set, so an emitter bump fails loud instead of silently
  mis-reading the artifact.
- **Concept JSON-LD keys** — the reader consumes the `gl:`-prefixed shapes
  (`gl:domain`, `gl:source`, `gl:origin`/`gl:ref`, `gl:localizedConcept`,
  `gl:definition`). `test/contract-drift.test.ts` exercises those readers
  against the emitted fixture shapes (`test/fixtures/emitter-*.json`) and
  fails if the emitter's contract drifts.
- **Build-version key `build_id`** — the ingest writes `meta.build_id` in
  D1 (and a KV `/build_id` hint). The worker's cache/hydration version key
  is read from D1 only (`SELECT value FROM meta WHERE key = 'build_id'`),
  never from the eventually-consistent KV; `test/contract-drift.test.ts`
  enforces that no worker source reads a build-version key from KV (the KV
  namespace is used only for the ingest hint and the 60 s status-list cache).

## Credential status lists at verify time (#48 §5)

`POST /v1/registers/{id}/verify` resolves credential status from the issuer's
live status list when the attestation carries a pointer
(`credential.credentialStatus` and/or the envelope `statusList`):

- **W3C Bitstring Status List v1.0** — `credentialStatus.statusListCredential`
  (URL) + `credentialStatus.statusListIndex`; the document's
  `credentialSubject.encodedList` is a GZIP-compressed bitstring (multibase
  base64url, `u` prefix), read LSB-first: 0 = valid, 1 = the `statusPurpose`
  (`revocation` → `credential-revoked`, `suspension` → `credential-suspended`).
- **Plain JSON status document** served at the `statusList` URL —
  `{"statuses": {"<credential id>": "valid" | "suspended" | "revoked"}}`; the
  key may be the credential `id`, its `credentialSubject.id`, or the stored
  attestation id.
- Unreachable, non-https, malformed or out-of-range lists stay
  **`status-unavailable`** → counted as `unresolvable` in the summary; never a
  silent pass. Fetched documents are cached 60 s in the `VERSIONS` KV
  namespace (best-effort). The summary adds `suspended` and `revoked` counters
  beside `verified` / `invalid` / `stale` / `unresolvable`.
- Implementation: `src/credential-status.ts` (resolution) → `verifyAttestation`
  (`src/recognized-entities/poc.ts`, suite-agnostic) → `credentials.ts`
  `verifyOne` for every verify route.

## Egress controls on the Worker's AI/ask path (#219)

The ask and embedding paths reach the network in exactly two ways:

- **Cloudflare bindings** — `env.AI` (Workers AI), `env.VECTORIZE`, and
  `env.ARTIFACTS` take no caller-supplied URL and resolve inside the account.
  Every model id passed to `env.AI.run` (and the AI Search `ASK_MODEL`
  override) MUST be a Workers AI model (`@cf/...`): `assertWorkersAiModel`
  (`src/egress.ts`) refuses anything else before the call. `ASK_MODEL` is
  therefore an override among Workers AI models, never an arbitrary endpoint.
- **The concept-document fallback** in `src/ask.ts` — a URL fetch to the
  register's configured static host (`uri_base`) when the R2 browser mount has
  no document. It goes through `egressFetch`, which refuses any URL whose
  origin is not allow-listed before a request leaves the Worker: the
  deployment's `CANONICAL_ORIGIN`, the serving request's origin, and the
  register's own `uri_base` origin — https only. A refused URL degrades to a
  designation-only citation (stated, not hidden).

`test/egress.test.ts` locks the controls: the allow-list rules, a refused
fetch makes no network call, no raw `fetch(` call exists in `src/ask.ts` or
`src/semantic.ts`, and every `env.AI.run` call on those files is guarded.

## OAuth Protected Resource Metadata for MCP (#22)

When `OIDC_ISSUER` is configured, the server publishes RFC 9728 OAuth
Protected Resource Metadata for its MCP endpoint at both well-known locations:

- `GET /.well-known/oauth-protected-resource/mcp` — the path-aware form for the
  resource `https://<stable origin>/mcp`
- `GET /.well-known/oauth-protected-resource` — the root form

The document names the resource (`<stable origin>/mcp`, where stable origin is
`CANONICAL_ORIGIN` when declared, else the request origin), the authorization
server (`authorization_servers: [OIDC_ISSUER]`), `bearer_methods_supported:
["header"]`, and `resource_documentation: <origin>/docs`. The MCP server card
(`/mcp-server-card.json`) links it under `auth.resource_metadata`.

With `OIDC_ISSUER` unset the document is not published — the route answers
`404 oauth_not_configured` (MCP read tools require no auth; write gates are
admin-token-only in that mode). `test/oauth-metadata.test.ts` locks both shapes.

## Product webhooks (#215)

Events (AsyncAPI 3.0 at `/asyncapi.json`):

- `proposal.state-changed` — every ISO 19135 proposal transition:
  `{proposalId, register, from, to, at, actor?, pullRequestUrl?}`
- `register.build-published` — after a successful serving switch:
  `{buildId, publishedAt, registers, dcat?, shaclPass?}`
- `catalog.updated` — when the DCAT catalogue content changes:
  `{buildId, updatedAt, dcat}`

Subscriptions are deployment configuration in the `PRODUCT_WEBHOOKS` secret —
a JSON array `[{id, url, secret, events?}]` (`events` omitted = all events;
https URLs only). `emitProductEvent` records one outbox row per matching
subscriber in `webhook_deliveries`; the scheduled handler (`*/5 * * * *`)
delivers due rows. Failed deliveries retry with exponential backoff (60 s,
5 min, 15 min, 1 h, 4 h, 12 h) until 24 h after creation, then stop.
Out-of-band events (the ingest's build publication and catalog update) enter
through the admin-token-gated `POST /admin/events`.

Delivery request headers (CloudEvents 1.0 binary content mode):

- `ce-specversion: 1.0`
- `ce-id: <delivery id>` — the idempotency key (same value as `X-Glossarist-Delivery`)
- `ce-source: <deployment CANONICAL_ORIGIN>` (falls back to `urn:glossarist:webhooks`)
- `ce-type: <event>` — one of the catalog names above
- `ce-time: <delivery created_at, RFC 3339>`
- `Content-Digest: sha-256=:<base64 SHA-256 of the raw body>:` (RFC 9530)
- `Signature-Input: glossarist=("@method" "@target-uri" "content-digest" "ce-id" "ce-type");created=<unix>;expires=<unix + 300>;keyid="<subscription id>";alg="hmac-sha256"`
- `Signature: glossarist=:<base64 HMAC-SHA256(secret, signature base)>:` (RFC 9421)

Legacy headers remain for compatibility: `X-Glossarist-Event`,
`X-Glossarist-Delivery`, and
`X-Glossarist-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.

Receiver-side verification: check `Content-Digest` against the raw body, then verify
the RFC 9421 message signature with the subscription secret
(`verifyWebhookMessageSignature` in `src/product-webhooks.ts`; `@target-uri` is the
subscribed URL). The legacy header can be checked with `verifyWebhookSignature`.
Reject timestamps outside ±300 s and expired signatures.

Replay instructions: delivery is at-least-once; retries reuse the same `ce-id` /
`X-Glossarist-Delivery`, so deduplicate on that id. To recover a missed event, an
operator re-emits it with `POST /admin/events` (admin token) and the same event name
and payload; that creates a new delivery id, so consumers treat it as a new event.

## Ask retrieval: GraphRAG one-hop expansion (#216)

Answer mode follows one hop of the concept graph after the vector hits:
typed relation rows (`relations`, IRI-matched through `src/concept-relations.ts`),
edition `lineage`, and n-ary hyperedge members read from the hit's concept
document (`gl:partitiveRelations` / `gl:genericRelations` / `gl:sequentialRelations`,
for both the `gl:hasPartitive` and `gl:hasMember` wire shapes). Expansion is
bounded to 3 neighbours per hit and 6 in total; it adds no generation calls and
leaves the daily budget unchanged.

Expanded entries join the prompt as
`[register clause] designation (lang) — definition (via <predicate> from [hit])`
and are returned in `citations` with `score: null` and
`via: {register, uuid, predicate, direction}`. `?graph=off` is the A/B control
(the flat RAG); `test/ask-graph.test.ts` compares both prompts and citations.

## Register Atom change feed (`/v1/registers/{id}/feed`, #243)

`GET /v1/registers/{id}/feed` serves the register's Atom 1.0 change feed
straight from the ingested build: concept-browser emits
`data/<register>/feed.xml` at build time (one entry per edition when the
deployment models edition lineage, otherwise a single current-edition entry;
`atom:id` values from the register's `uriBase`, `updated` = build time, each
entry's `rel="alternate"` the edition's dataset page and its bulk formats as
`rel="enclosure"` links) and the ingest uploads that tree to R2 under the
same immutable build prefix the static site serves (`builds/<build_id>/
site/<mount>/data/<id>/feed.xml`, the browser mount first, then the other
declared mounts). The feed's bytes are served exactly as the build emitted
them — never re-serialized, and never synthesized: a build produced before
the emitter answers `404` with `type:
https://glossarist.org/problems/feed-not-available` and a `detail` naming
the build id; an unknown register answers the shared `unknown_register`
problem; no ingested build answers `503 not_ingested`.

Content negotiation: `application/atom+xml`, `application/xml` and `text/xml`
(and a wildcard or absent `Accept`) return the XML as
`application/atom+xml; charset=utf-8`; `application/json` returns the parsed
projection `{register, build, updated, entries: [{id, title, updated,
alternate, enclosures: [{href, type, length}]}]}`; anything else (e.g.
`text/turtle`, `application/ld+json`) is refused with the API's `406
format_not_offered`. Both representations carry `ETag`/`If-None-Match` (304),
`Last-Modified` (the bucket object's write time, the build's `generated_at`
when absent), `Vary: accept`, and `Link: <dataset page>; rel="alternate"`
(the feed's own alternate link, else `/<mount>/dataset/<id>`).

Discovery carries the same feed wherever the feed exists — presence is read
from the bucket at request time, so an older build is reported as it is:
`/dcat` emits a `dcat:distribution` (`dcat:mediaType application/atom+xml`,
`dcat:accessURL` the feed URL) for each register the build has a feed for (no
entry otherwise), `/llms.txt` lists one feed URL per such register, and the
MCP `register_feed` tool (`{register}` → the same JSON projection, honest
`isError` refusals otherwise) returns the parsed entries. OpenAPI documents
the path (`RegisterFeed` schema) and `/docs` lists it with the rest of the
register routes. `test/register-feed.test.ts` covers all of it against a
fixture build carrying the emitter's feed.

Manual golden check (the feed exists only on builds produced by a
concept-browser release that emits it, so the deployment-agnostic core suite
has no honest fixed expectation): on a deployment ingested from such a build,
`curl -sI -H 'Accept: application/atom+xml' $BASE/v1/registers/<id>/feed`
answers `200` with `content-type: application/atom+xml; charset=utf-8`, an
`ETag`, and `Link: …; rel="alternate"`; repeating with `If-None-Match: <etag>`
answers `304`; `-H 'Accept: application/json'` answers the `RegisterFeed`
document; on an older build the same request answers `404` with
`type: https://glossarist.org/problems/feed-not-available` naming the build.

## Semantic cross-register alignment candidates (`/v1/alignment/candidates`, #244)

`GET /v1/alignment/candidates?register=a&target=b[&lang=…][&limit=…][&cursor=…][&min_score=…]`
is the server-side companion of the Ruby alignment finder
(glossarist-ruby#325 slice 1, `glossarist align-candidates`): it proposes
mapping edges between two registers that word the same concept differently
(paraphrase) or in different languages. Read-only — nothing but the D1
budget counter is written.

**Bounded sampling.** Per request at most 25 source concepts of `register`
(`sample_cap`, `ALIGNMENT_SAMPLE_CAP`) are sampled in deterministic
natural-id order (`concepts.uuid_sort, uuid`); `cursor` is the opaque source
offset taken from `next_cursor` (`null` when the register is exhausted).
`sampled` is the sample size this page, `concept_count_a`/`concept_count_b`
the register concept counts.

**Two arms, merged.**

- *Vector arm* — each sampled concept's designation + definition (in `lang`
  when given, else `eng`, else the concept's first language) is embedded
  with bge-m3 (one Workers AI call for the batch) and queried against the
  target register's Vectorize namespace (`filter: { register: target }`,
  `namespace: lang` when given, `topK = 5`
  (`ALIGNMENT_VECTOR_TOP_K`)). For vector-only candidates `score` is the
  Vectorize cosine similarity (rounded to 4 decimals).
- *Label arm* — the Ruby `LabelNormalizer` ported to `src/alignment.ts`:
  NFKC, lowercase, punctuation → space, whitespace collapsed; `fold`
  additionally drops parenthetical qualifiers with a linear scan. A shared
  normalized key scores `1.0` (exact label) or `0.9` (qualifier-folded); the
  target register's designations are scanned for the sample's languages up
  to `ALIGNMENT_LABEL_SCAN_CAP` (10,000) rows — a truncated scan is reported
  in `notes`.
- Merge: a pair matched by both arms becomes `source: "both"` (keeping the
  label score); `source` is `"label"` or `"vector"` otherwise. A pair matched
  by more than one shared label key (e.g. both the exact and the folded key)
  is emitted once, the stronger score winning. Label matches
  (label | both) outrank vector-only matches; within an arm the stronger
  score first, then `language`, `term`, `concept_a_uuid`, `concept_b_uuid`.

**Candidate shape** (the Ruby finder's fields plus `source` and the bridge
fields): `concept_a_uuid`, `concept_a_id`, `concept_b_uuid`, `concept_b_id`,
`language`, `term` (shared normalized key; the normalized source
designation for vector-only matches), `term_a`, `term_b`, `score`,
`definition_similarity` (definition token Jaccard 0..1),
`suggested_type` (`exact_match` when `definition_similarity >= 0.6`, else
`close_match`), `ambiguous` (homonym on either side), `source`
(`label | vector | both`), `related_entry_a` / `related_entry_b` (the
paste-ready `related` entry each side points at the other:
`{type, content: {lang: term}, ref: {source: <other register's publication
URN>, id: <other concept uuid>}}` — the source is the other register's
`datasetUri` from its served manifest, e.g. `urn:oiml:pub:v:1:2022`, the
dataset convention for cross-dataset `related` refs; the register id is
the fallback when the manifest declares none) and `proposal_a` /
`proposal_b` (ready `POST /v1/proposals` bodies, see below). `min_score`
drops candidates below the threshold.

**Pagination and `limit`.** The response is the report shape
`{register, target, languages, concept_count_a, concept_count_b,
candidates, next_cursor, sampled, limit, sample_cap, candidates_total,
notes}`. `limit` (default 20, hard cap 50) slices the sorted candidate list
of that page; `candidates_total` is the count before the slice (and a note
says how many were withheld). `next_cursor` advances the source sample.

**Rate limit.** The same daily-budget mechanism as `/v1/ask`: D1 meta
`alignment_daily` (`{day, n}`) against `ALIGNMENT_DAILY_BUDGET` (default
300 requests/day, approximate across isolates); exhausted → `429
alignment_budget`. Bad parameters answer `400` (`register_required`,
`target_required`, `invalid_limit`, `invalid_cursor`, `invalid_min_score`);
an unknown register or target answers the shared `404 unknown_register`;
an embedding/vector failure answers `502 alignment_failed`.

**Proposal bridge (no direct writes).** An accepted candidate becomes a
`related` entry of type `exact_match`/`close_match` (external
`ConceptReference`) only through the existing proposal API —
`POST /v1/proposals` (identity-gated). `src/alignment-proposal.ts` builds
the ready payload `{register, title: "Related: <term> ↔ <other id>",
changes: [{op: "update", uuid, data}]}` where `data` is the concept's
**served wire document** (`data/<register>/concepts/<uuid>.json` — the
`gl:` JSON-LD the editor loads) with the new `gl:related` entry appended
(existing relations are preserved; an identical entry is not duplicated;
the ref source is the other register's publication URN from its manifest,
else its register id).
`changesToFiles` renders it to `concepts/<uuid>.yaml` in the v3 dataset
shape the dataset builds and validators read:
- the related entry lands at the head doc's top-level `related:`
  (`{type, ref: {source, id}, content}`);
- `gl:domain` → `data.domains` (`[{concept_id, source, ref_type}]`),
  `gl:source` → `data.sources`, `gl:schemaVersion` → top-level
  `schema_version`, `gl:partitiveRelations` / `gl:genericRelations` →
  top-level `partitive_relations` / `generic_relations`;
- content entries (`gl:definition` / `gl:notes` / `gl:examples` /
  `gl:annotations` members): `gl:hasDefinitionType` (a bare enum value or
  the definition-type taxonomy IRI) → `type`, entry-level `gl:source` →
  `sources` (the concept-source list shape);
- derived-only wire projections (`gl:references`) are dropped — no dataset
  author writes them and ingest re-derives them;
- storage ids come from the served dataset YAML copy
  (`data/<register>/concepts/<uuid>.yaml`, emitted verbatim by the
  concept-browser build): the managed doc `id`, each localization doc `id`,
  and the head doc's `localized_concepts` map values.

`POST /v1/proposals` does the same enrichment for editor changes: a
single-localization payload is merged into the concept's served wire
document (so the other localizations and every concept-level field
survive), and identities are read from the served YAML. The `proposal_a` /
`proposal_b` fields of each candidate are exactly the payload for each side
(post them as-is with the reviewer's credentials); when the served wire
document is not found in the build the payload is **omitted** (and a note
says so) — a minimal seed would render a lossy concept file (#256).

**MCP.** `alignment_candidates` (`{register, target, lang?, limit?, cursor?,
min_score?}`) returns the same report as JSON text; refusals are honest
`isError: true` results. `test/alignment-candidates.test.ts` covers the
route, both arms, merging, pagination, bounds, budgets, the MCP tool and the
proposal bridge over real SQLite.

