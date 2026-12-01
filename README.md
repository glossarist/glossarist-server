# glossarist-server

The dynamic server of the Glossarist suite — Cloudflare Workers deployment serving:

- **Vocab API** (`/v1/*`) — REST, JSON-LD-first content negotiation, for JCGM WG2
- **SPARQL endpoint** (`/sparql`) — roll-our-own engine (glossarist-sparql)
- **MCP** (`/mcp`) — glossarist-mcp tools over Streamable HTTP
- **The site** — concept-browser static assets (feature parity required) + `/id/*` IRIs, `/ontologies`, `/dcat`

Plan: `GLOSSARIST-SERVER-PLAN.md` (workspace). First tenant: OIML vocabularies (oimlsmart/vocab).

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
