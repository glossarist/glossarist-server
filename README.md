# glossarist-server

The dynamic server of the Glossarist suite — Cloudflare Workers deployment serving:

- **Vocab API** (`/v1/*`) — REST, JSON-LD-first content negotiation, for JCGM WG2
- **SPARQL endpoint** (`/sparql`) — roll-our-own engine (glossarist-sparql)
- **MCP** (`/mcp`) — glossarist-mcp tools over Streamable HTTP
- **The site** — concept-browser static assets (feature parity required) + `/id/*` IRIs, `/ontologies`, `/dcat`

Plan: `GLOSSARIST-SERVER-PLAN.md` (workspace). First tenant: OIML vocabularies (oimlsmart/vocab).

## Deploying a client

A deployment is configuration, never source: one wrangler config per client
(bindings + the manifest vars `SITE_MOUNTS` / `BROWSER_MOUNT` /
`CANONICAL_ORIGIN`) and the client's own site-config for everything the
front door and the machine surfaces render about it.

- Provision (D1 + schema, R2, KV, Vectorize with the register metadata
  index, the wrangler config, the secrets checklist):
  `node scripts/new-deployment.mjs --name <worker> --mounts <segments> ...`
- Load the datasets and switch:
  `node scripts/ingest.mjs --data <client>/dist/data --site <client>/dist --ontologies <dir> --build-id <id> --push --config <config> --r2-via <worker>` —
  the switch refuses to flip until every declared mount and the ontologies
  are present in the new build.
- Operator flow: `docs/deploy-new-client.md`.
- Configuration reference (manifest vars, secrets, the site-config channels,
  ingest flags): `docs/configuration.md`.

## The origin root (front door)

`/` renders a deployment-branded front page from the register catalog and the
deployment's **site-config** (D1 meta `site_config`, written at ingest from the
build's `site-config.json` — the same file concept-browser accepts). The shared
source carries no client branding: unconfigured deployments get neutral defaults
(the request hostname as the name, system type, a grayscale palette, no marks).
The consumed keys are documented at the top of `src/home.ts`; see ADR 0006.

The complete journey — a dataset project from zero, provision + deploy, one ingest, one verify — is `docs/end-to-end.md`. Provisioning a new client is one command (`scripts/new-deployment.mjs` — D1 + schema, R2, KV, Vectorize with the register metadata index, a wrangler config with the manifest vars, and the secrets checklist; see `docs/deploy-new-client.md`). One command verifies a deployment (`scripts/verify-deployment.mjs <origin>` — the golden suite plus the real-browser smoke). Loading a client's datasets is one command: build the client site, then
`node scripts/ingest.mjs --data <client>/dist/data --build-id <id> --push
--r2-via <worker-url>` — it uploads the site tree and register aggregates to
R2, populates D1 (including the site-config for the front door), and flips the
KV serving switch last. Per-client Cloudflare configuration is a wrangler
config (bindings) plus secrets; the staging topology below shows the pattern.

## Staging environment

A second worker, `glossarist-server-staging`, deployed from the same source via
[`wrangler.staging.jsonc`](wrangler.staging.jsonc) (no custom domain — workers.dev only):

```
https://glossarist-server-staging.<account>.workers.dev
```

Isolation topology — staging owns what staging is meant to mutate, shares what is
read-mostly:

| Resource | Staging | Shared with production? |
| --- | --- | --- |
| D1 | `glossarist-staging` (own id) | **no** — staging-owned |
| Durable Objects | own `ReviewQueueDurableObject` namespace (own migrations, same class) | **no** — own id space |
| workers.dev URL / custom domain | own URL; **no** custom domain route | **no** |
| R2 `ARTIFACTS` (`glossarist-artifacts`) | read-only from staging | **yes** — content is immutable per build |
| KV `VERSIONS` (build_id switch) | never written by staging | **yes** — serving switch |
| AI + Vectorize `glossarist-semantic` | read-only queries | **yes** |

Deploy staging (never touches the production worker or `vocab.oimlsmart.org`):

```
npx wrangler deploy -c wrangler.staging.jsonc
```

Seed staging D1 (schema + the same ingest passes as production, `--no-r2` so the
shared R2 bucket and KV switch are never written; `--db` selects the target
database, default `glossarist` = production):

```
npx wrangler d1 execute glossarist-staging --remote -y --file schema.sql
node scripts/ingest.mjs --push --no-r2 --db glossarist-staging --data <oiml vocab dist/data>
node scripts/ingest.mjs --push --no-r2 --db glossarist-staging --class unit      --data <units tenant dist/data>
node scripts/ingest.mjs --push --no-r2 --db glossarist-staging --class quantity  --data <units tenant dist/data>
```

Site releases (the `--site` tree is ~45k objects): upload through the worker's
binding instead of one `wrangler r2 object put` per object. Run a remote-binding
dev session and point the ingest at it — the batched path writes the same keys,
then does the D1 writes and the build-id switch exactly like the wrangler path:

```
npx wrangler dev --remote                       # local .dev.vars supplies ADMIN_TOKEN
node scripts/ingest.mjs --push --build-id <id> --data <dist/data> --site <dist> \
  --ontologies data/ontologies --r2-via http://localhost:8787
```

Populate a new build id with every tenant first (`--no-switch` on all but the
last run), so the switch never exposes a half-populated build.

The `/cie/` mount (`site/cie/` — a small static landing, not a dataset site) is
not produced by any ingest run; carry it from the previous build before the switch:

```
node scripts/copy-site-mount.mjs --from <previous build id> --to <new build id> \
  --mount cie --via http://localhost:8787
```

Two seed steps that `--no-r2` intentionally skips and staging must do explicitly:

1. **build_id** — R2 content is keyed by the production build, so staging's D1
   needs the pointer (read it from production: `SELECT value FROM meta WHERE key='build_id'`,
   then upsert it into staging's `meta`).
2. **Item classes** — staging is where flag-gated surfaces are exercised, so all
   classes are enabled there: `UPDATE item_classes SET enabled=1;` (production
   enables classes by owner directive; ingest registration never flips the flag).

Verify: the golden suite is origin-agnostic — run it against the staging URL:

```
node scripts/golden.mjs https://glossarist-server-staging.<account>.workers.dev
```
