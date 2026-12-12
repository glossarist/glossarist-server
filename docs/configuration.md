# Configuration reference

Everything a deployment sets lives in one of four places — never in the
server source. This page is the complete list; the operator flow is
`docs/deploy-new-client.md`.

## 1. The wrangler config — bindings and the deployment manifest

One `wrangler.<name>.jsonc` per deployment (the provisioner writes it):
bindings (D1 `DB`, R2 `ARTIFACTS`, KV `VERSIONS`, Vectorize `VECTORIZE`, AI)
plus the manifest **vars** the worker resolves at runtime:

| Var | Meaning | Unset behavior |
|---|---|---|
| `SITE_MOUNTS` | Comma-separated static-site mount segments, in serving order (`"vocab,cie"`). Each is served at `/<segment>/` from `builds/<build_id>/site/<segment>/`. | No static sites are served. |
| `BROWSER_MOUNT` | The primary browser mount: ask retrieval's R2 concept documents, the item-classes' browser-surface URL templates, the root fallback. | The first `SITE_MOUNTS` entry. |
| `CANONICAL_ORIGIN` | The origin minted into stable federation IRIs (DCAT dataset/service IRIs, credential issuer ids) even when served from a fallback host. | The serving request's origin. |

Resolved by `src/deployment.ts`; the ingest reads the same file (`--config`,
default `wrangler.jsonc`) for its defaults (`--db` from the D1 binding, the
mounts, the KV namespace id at the switch).

## 2. Secrets (wrangler secret put)

| Secret | Required | Purpose |
|---|---|---|
| `ADMIN_TOKEN` | yes | Admin/editorial gates; the batched upload route. |
| `GH_TOKEN`, `GH_REPOS` | optional | Proposal publish-merge into the dataset repo (`{"repo": "owner/repo"}`). |
| `OIDC_ISSUER` | optional | Editorial OIDC role binding (subjects declared per register). |
| `VC_ISSUER_ID`, `VC_ISSUER_JWK` | optional | Verifiable-credential issuance (issuer id; `{ed25519: JWK, mldsa?: JWK}`). |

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
- `base_path` — the browser's mount path (consumed by the browser build).

**Front-door extensions** (read by the server, passed through by the
generator because they live under `branding`):

- `branding.font_css` — the deployment's self-hosted font-kit stylesheet.
- `branding.theme_light` / `theme_dark` — `{paper, paper_soft, paper_raised,
  ink, ink_soft, ink_muted, rule, rule_soft}` — the palette, both themes.
- `branding.base_path` — the mount segment the front door composes its
  browser links from (the generator passes `branding` through wholesale but
  cherry-picks top-level keys, so this rides under `branding`).

With no site-config the front door renders neutral defaults: the request
hostname as the name, system type, a grayscale palette, no marks.

## 4. Ingest flags (scripts/ingest.mjs)

| Flag | Meaning |
|---|---|
| `--data <dir>` | Required. The client build's `dist/data/`. |
| `--site <dir>` | The client build's `dist/` — staged under `site/<mount>/`. |
| `--mount <segment>` | The `--site` mount; default: the browser mount from the config. |
| `--ontologies <dir>` | The GLOSS artifacts (`*.ttl`, `*.jsonld`) staged under `ontologies/`. |
| `--build-id <id>` | The immutable build id. |
| `--push` | Write (without it: dry run). |
| `--config <path>` | The wrangler config to read defaults from. |
| `--db <name>` | The D1 database (default: the config's D1 binding). |
| `--no-switch` | Tenant carry: upload but never touch the switch or the site-config. |
| `--no-r2` | D1-only refresh. |
| `--r2-via <url>` | Upload through a worker's batched route instead of per-object wrangler calls. |
| `--local` | Staging/local proof mode. |

The switching run refuses to flip the KV `build_id` until the new build
carries everything the currently served build carries for every declared
mount and the ontologies — it names what is missing and switches nothing.

## 5. Verification tooling

- `scripts/golden.mjs <origin>` — the API-level golden suite.
- `scripts/smoke.mjs <origin>/<mount>` — the real-browser smoke; it follows
  the deployment's feature flags and exercises every enabled surface plus
  the 390px viewport.
- `scripts/verify-deployment.mjs <origin> [--mount <segment>]` — the golden
  suite and the smoke in one command; the single verification entry point.
