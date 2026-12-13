# Deploying a new client's vocabulary service on Cloudflare

The operator flow, end to end. Every deployment value lives in ONE wrangler
config per client (bindings + the manifest vars) and in the client's own
site-config — nothing deployment-specific exists in the server source.

## 0. Prerequisites

- Node 24+, and this repository checked out and `npm install`ed.
- Preflight: `npm run doctor`.
- A Cloudflare account. Single-account wrangler logins need nothing else (the
  account id is auto-detected); multi-account logins export
  `CLOUDFLARE_ACCOUNT_ID=<id>`.
- The client's dataset project. From zero, one command scaffolds a working
  one (a valid register and a sample concept included):
  `npx @glossarist/concept-browser init --id <id> --title "<title>" --base-path /vocab <dir>`;
  then replace `datasets/<id>/concepts/*.yaml` with the register's concepts
  and `npm install && npx concept-browser build` (produces `dist/`,
  `dist/data/`, `dist/site-config.json`).
- Optional zero-account preview first: `npm run try-local -- <client>/dist`.

## 1. Provision

```sh
node scripts/new-deployment.mjs --name acme-vocab --mounts vocab \
     --canonical-origin https://vocab.acme.org --route vocab.acme.org
```

The script creates the D1 database (and applies `schema.sql`), the R2 bucket,
the KV namespace (the serving switch) and the Vectorize index **with the
`register` metadata index**, writes `wrangler.acme.jsonc` (bindings + the
manifest vars `SITE_MOUNTS` / `BROWSER_MOUNT` / `CANONICAL_ORIGIN`), and
prints the secrets checklist. Add `--enable-ask` to also set
`ASK_ENABLED=true`. Secrets are set by the operator:

```sh
npx wrangler secret put ADMIN_TOKEN -c wrangler.acme.jsonc
```

## 2. Deploy the worker

```sh
npx wrangler deploy -c wrangler.acme.jsonc
```

The origin root renders the client's brand from the client's site-config —
the server source carries no deployment values.

## 3. Load the datasets — one command

```sh
ADMIN_TOKEN=<the secret you set> node scripts/ingest.mjs \
     --site <client>/dist --push \
     --config wrangler.acme.jsonc --r2-via https://vocab.acme.org
```

One command: `--site <client>/dist` implies the data dir, the bundled GLOSS
ontologies upload automatically (override with `--ontologies <dir>`, skip
with `--no-ontologies`), and the build id derives from the UTC timestamp
unless `--build-id` is passed. It uploads the register aggregates, the site
tree and the ontologies to R2 under the build id, populates D1 (including
the site-config for the front door), and writes the KV `build_id` switch
**last**. Before the switch, a parity gate compares the new build against
the currently served one — every declared mount and the ontologies must be
present, or the run refuses to flip and names what is missing (fix and
re-run; nothing switched). A base-path/mount mismatch in the build is
warned about (silent browser-asset 404s otherwise).

Multi-mount deployments: carry the other tenants first with `--no-switch`
(their own `--data` and `--mount`), then run the switching run last. Tenant
carries never overwrite the deployment's site-config.

A D1-only refresh (data changed, site unchanged): add `--no-r2`.

## 4. Verify — never claim done without the gates

```sh
node scripts/verify-deployment.mjs https://vocab.acme.org --config wrangler.acme.jsonc
```

One command runs the API golden suite and the real-browser smoke (the
latter follows the deployment's feature flags and checks the 390px viewport;
it needs one devDependency plus one browser download:
`npm i -D playwright && npx playwright install chromium`). The golden suite
defaults to `--suite core` — the deployment-agnostic contract, including
search/MCP checks discovered from the deployment's own registers. `--suite
full` adds the reference deployment's tenant-specific cases. The suites can
also be run individually: `scripts/golden.mjs` and `scripts/smoke.mjs`.

A deploy is done when both suites pass on the custom domain.

## 5. Optional: semantic search and Ask embeddings

```sh
ADMIN_TOKEN=<token> node scripts/embed-walk.mjs --base https://vocab.acme.org
```

## 6. Tear down

```sh
node scripts/teardown-deployment.mjs --config wrangler.acme.jsonc --yes --empty-r2
```

Deletes the worker, the D1 database, the R2 bucket (emptied first when
`--empty-r2` is passed, via the `cf` CLI's paginated list + bulk-delete), the
KV namespace and the Vectorize index the config names; refuses the shared
environment configs.

## 7. Rollback

```sh
npx wrangler kv key put build_id <previous-build-id> --namespace-id <kv id> --remote
npx wrangler rollback -c wrangler.acme.jsonc          # worker code, if needed
```

Builds are immutable per id; the switch is one KV value.

## CI/CD

Reuse the ready-made `workflow_call` workflow from the dataset repository —
`.github/workflows/deploy-register.yml`:

```yaml
name: Deploy vocabulary service
on:
  push: { branches: [main] }
  workflow_dispatch:
jobs:
  deploy:
    uses: glossarist/glossarist-server/.github/workflows/deploy-client.yml@main
    with:
      origin: https://vocab.acme.org
      wrangler-config: wrangler.acme.jsonc
    secrets:
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      ADMIN_TOKEN: ${{ secrets.ADMIN_TOKEN }}
```

On every push it builds the concept-browser site, ingests it (bundled
ontologies included, parity-gated switch), refreshes embeddings, and
verifies the live deployment (golden + smoke). Inputs (`npm-script`,
`dist-dir`, `run-embed`, `server-ref`) are documented in
[.github/workflows/deploy-client.yml](../.github/workflows/deploy-client.yml).
