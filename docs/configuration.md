# Configuration reference

Everything a deployment sets lives in one of four places — never in the
server source. This page is the complete list; the operator flow is
`docs/deploy-new-client.md` and the complete journey is `docs/end-to-end.md`.

## 1. The wrangler config — bindings and the deployment manifest

One `wrangler.<name>.jsonc` per deployment (the provisioner writes it; a
hand-written example is [`wrangler.example.jsonc`](../wrangler.example.jsonc)):
bindings (D1 `DB`, R2 `ARTIFACTS`, KV `VERSIONS`, Vectorize `VECTORIZE`, AI)
plus the manifest **vars** the worker resolves at runtime:

| Var | Meaning | Unset behavior |
|---|---|---|
| `SITE_MOUNTS` | Comma-separated static-site mount segments, in serving order (`"vocab,cie"`). Each is served at `/<segment>/` from `builds/<build_id>/site/<segment>/`. | No static sites are served. |
| `BROWSER_MOUNT` | The primary browser mount: ask retrieval's R2 concept documents, the item-classes' browser-surface URL templates, the root fallback. | The first `SITE_MOUNTS` entry. |
| `CANONICAL_ORIGIN` | The origin minted into stable federation IRIs (DCAT dataset/service IRIs, credential issuer ids) even when served from a fallback host. | The serving request's origin. |
| `ASK_ENABLED` | Set `"true"` to enable `/v1/ask` retrieval-augmented generation (pass `--enable-ask` to `new-deployment.mjs` and run `embed-walk.mjs` to populate vectors). | `/v1/ask` returns 409 `ask_disabled`. |
| `ASK_MODEL` | Optional Workers AI model id override for `/v1/ask` answer generation. Must be a Workers AI model (`@cf/...`); any other id is refused by the egress guard (`assertWorkersAiModel`, `src/egress.ts`). | `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. |
| `SEARCH_CORPORA` | Cross-corpus search descriptors as a JSON array of `{id, name, url, searchPath?}` for `GET /v1/search/all` and the MCP `search_all` tool (`searchPath` defaults to `/v1/search`; descriptor origins are the egress allow-list). | `/v1/search/all` searches no corpora and returns empty results with a note. |
| `SWEEP_EMAIL_FROM` | Sender address for the stale-proposal sweep email (an address on the account's onboarded Email Sending domain, e.g. `sweep@oimlsmart.org`). Requires the `send_email` binding `EMAIL` in the wrangler config. | The sweep sends no email; its `email` field says `not-configured (…)`. |
| `SWEEP_EMAIL_TO` | Comma-separated recipients of the sweep email. | Same — no email is sent. |

Bindings: besides `DB`, `ARTIFACTS`, `VERSIONS`, `AI`, `VECTORIZE` and the
`REVIEW_QUEUE` Durable Object, the config declares the Cloudflare Email
Service sending binding `"send_email": [{ "name": "EMAIL" }]` — the sweep
emails its report through it when `SWEEP_EMAIL_FROM` and `SWEEP_EMAIL_TO`
are also set (schedule: at most once per UTC day; `POST /v1/sweep` emails on
demand).

Resolved by `src/deployment.ts`; the ingest reads the same file (`--config`,
default `wrangler.jsonc`) for its defaults (`--db` from the D1 binding, the
mounts, the KV namespace id at the switch).

## 2. Secrets (wrangler secret put)

| Secret | Required | Purpose |
|---|---|---|
| `ADMIN_TOKEN` | yes | Admin/editorial gates; the batched upload route. |
| `GH_TOKEN`, `GH_REPOS` | optional | Proposal publish-merge into the dataset repo (`{"<register>": "owner/repo"}`; add a `#path/prefix` — `"owner/repo#datasets/vim-2012"` — when the register lives in a subdirectory of a shared dataset repository). |
| `OIDC_ISSUER` | optional | Editorial OIDC role binding (subjects declared per register); when set, also published as the authorization server in the MCP OAuth Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`). |
| `VC_ISSUER_ID`, `VC_ISSUER_JWK` | optional | Verifiable-credential issuance (issuer id; `{ed25519: JWK, mldsa?: JWK}`). |
| `PRODUCT_WEBHOOKS` | optional | Product-webhook subscriptions JSON `[{id, url, secret, events?}]`; signed deliveries from the `webhook_deliveries` outbox (see `docs/contracts.md`). |

## 3. The client's site-config — identity, content, brand

The deployment's own `site-config.yml` (concept-browser's schema) rides the
build as `site-config.json`; the ingest stores it in D1 meta `site_config`.
Machine surfaces and the front door read it at request time:

**Consumed by every deployment surface** (concept-browser schema):

- `title`, `subtitle`, `description`, `copyright` — the front door's name and
  lede, the DCAT catalog title, the PROV activity title, the llms rights line.
- `branding.logo` `{light, dark, alt}` — the header mark pair.
- `branding.footer_logo` `{light, dark, alt}` — the footer badge pair.
- `branding.primary_color`, `dark_primary_color` — the accent (both themes).
- `branding.fonts` `{title, heading, body, mono}` — `{family, category}` slots.
- `branding.owner_name`, `owner_url` — the DCAT publisher and footer link.
- `features.powered_by` `{message | title, url}` — the footer credit.
- `social.github`, `footer_nav` `[{label, route}]` — footer links.
- `dataset_groups` `[{id, label, kind}]` — the front door's series labels/order.
- `base_path` — the browser's mount path (consumed by the browser build and
  the front door; falls back to `BROWSER_MOUNT` from the wrangler config when
  omitted).

**Front-door extensions** (read by the server, passed through by the
generator because they live under `branding`):

- `branding.font_css` — the deployment's self-hosted font-kit stylesheet.
- `branding.theme_light` / `theme_dark` — `{paper, paper_soft, paper_raised,
  ink, ink_soft, ink_muted, rule, rule_soft}` — the palette, both themes.
- `branding.base_path` — optional override for the mount segment the front
  door composes its browser links from (also supported for builds produced
  by older `@glossarist/concept-browser` versions that did not emit top-level
  `basePath`).

With no site-config the front door renders neutral defaults: the request
hostname as the name, system type, a grayscale palette, no marks.

## 4. Ingest flags (scripts/ingest.mjs)

| Flag | Meaning |
|---|---|
| `--site <dir>` | The client build's `dist/` — staged under `site/<mount>/`; implies `--data <dir>/data`. |
| `--data <dir>` | The client build's `dist/data/` (when not given via `--site`). |
| `--mount <segment>` | The `--site` mount; default: the browser mount from the config. |
| `--ontologies <dir>` | The GLOSS artifacts (`*.ttl`, `*.jsonld`) staged under `ontologies/`. Default: this repository's bundled `ontologies/`. |
| `--no-ontologies` | Skip the ontology upload. |
| `--build-id <id>` | The immutable build id (default: UTC timestamp `bYYYYMMDD-HHMMSS`). |
| `--push` | Write (without it: dry run). |
| `--config <path>` | The wrangler config to read defaults from. Always pass it: without it the ingest falls back to this repository's own `wrangler.jsonc` and prints a warning. |
| `--db <name>` | The D1 database (default: the config's D1 binding). |
| `--no-switch` | Tenant carry: upload but never touch the switch or the site-config. |
| `--no-r2` | D1-only refresh. |
| `--r2-via <url>` | Upload through a worker's batched route instead of per-object wrangler calls (token: `--upload-token`, `ADMIN_TOKEN` in the environment, or `ADMIN_TOKEN` in `.dev.vars`). |
| `--local` | Staging/local proof mode. |

The switching run refuses to flip the KV `build_id` until the new build
carries everything the currently served build carries for every declared
mount and the ontologies — it names what is missing and switches nothing.

## 5. Diagnostics, local sandbox, and verification tooling

- `npm run doctor [-- --config <path>]` (`scripts/doctor.mjs`) — preflight
  check for Node 24+, dependencies, bundled ontologies, Cloudflare login,
  optional `cf` / Playwright, and (with `--config`) config bindings and live
  health.
- `npm run try-local -- <client-dist> [--port 8787] [--check]`
  (`scripts/try-local.mjs`) — boots the complete server locally with zero
  Cloudflare account (`--check` runs the core golden suite against it and
  exits).
- `scripts/golden.mjs <origin> [--suite core|full] [--cases a,b] [--config <path>] [--mount <seg>]` —
  the API-level golden suite. `core` (default) is the deployment-agnostic
  contract — it also discovers a live designation from the deployment's own
  SPARQL endpoint and exercises `/v1/search` and MCP with it. `full` adds
  the reference deployment's tenant-specific cases.
- `scripts/smoke.mjs <origin>/<mount>` — the real-browser smoke; it follows
  the deployment's feature flags and exercises every enabled surface plus
  the 390px viewport.
- `scripts/verify-deployment.mjs <origin> [--config <path>] [--mount <seg>] [--suite core|full]` —
  the golden suite and the smoke in one command; `--config` supplies the
  origin and mount defaults; the single verification entry point.
- `GET /docs` — zero-CDN interactive API explorer served live by every
  deployment from `/openapi.json`.
