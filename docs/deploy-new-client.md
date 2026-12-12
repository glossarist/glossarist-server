# Deploying a new client's vocabulary service on Cloudflare

The operator flow, end to end. Every deployment value lives in ONE wrangler
config per client (bindings + the manifest vars) and in the client's own
site-config — nothing deployment-specific exists in the server source.

## 0. Prerequisites

- A Cloudflare account id and an authenticated wrangler (`npx wrangler login`).
- This repository checked out; Node 24+.
- The client's dataset project. From zero, one command scaffolds a working
  one (a valid register and a sample concept included):
  `npx @glossarist/concept-browser init --id <id> --title "<title>" --base-path /vocab <dir>`;
  then replace `datasets/<id>/concepts/*.yaml` with the register's concepts
  and `npm install && npx concept-browser build` (produces `dist/`,
  `dist/data/`, `dist/site-config.json`).
- The GLOSS ontology artifacts (`concept-model` `dist/gloss*.ttl|jsonld`).

## 1. Provision

```sh
export CLOUDFLARE_ACCOUNT_ID=<account>
node scripts/new-deployment.mjs --name acme-vocab --mounts vocab \
     --canonical-origin https://vocab.acme.org --route vocab.acme.org
```

The script creates the D1 database (and applies `schema.sql`), the R2 bucket,
the KV namespace (the serving switch) and the Vectorize index **with the
`register` metadata index**, writes `wrangler.acme.jsonc` (bindings + the
manifest vars `SITE_MOUNTS` / `BROWSER_MOUNT` / `CANONICAL_ORIGIN`), and
prints the secrets checklist. Secrets are set by the operator:

```sh
npx wrangler secret put ADMIN_TOKEN -c wrangler.acme.jsonc
```

## 2. Deploy the worker

```sh
npx wrangler deploy -c wrangler.acme.jsonc
```

The origin root renders the client's brand from the client's site-config —
the server source carries no deployment values.

## 3. Load the datasets

```sh
node scripts/ingest.mjs --data <client>/dist/data --site <client>/dist \
     --ontologies <concept-model dist> --build-id <yyyymmdd>-v1 --push \
     --db acme-glossarist --config wrangler.acme.jsonc --r2-via https://vocab.acme.org
```

One command: uploads the register aggregates, the site tree and the
ontologies to R2 under the build id, populates D1 (including the site-config
for the front door), and writes the KV `build_id` switch **last**. Before the
switch, a parity gate compares the new build against the currently served
one — every declared mount and the ontologies must be present, or the run
refuses to flip and names what is missing (fix and re-run; nothing switched).

Multi-mount deployments: carry the other tenants first with `--no-switch`
(their own `--data` and `--mount`), then run the switching run last. Tenant
carries never overwrite the deployment's site-config.

A D1-only refresh (data changed, site unchanged): add `--no-r2`.

## 4. Verify — never claim done without the gates

```sh
node scripts/verify-deployment.mjs https://vocab.acme.org --mount vocab
```

One command runs the API golden suite and the real-browser smoke (the
latter follows the deployment's feature flags and checks the 390px viewport;
it needs one devDependency plus one browser download:
`npm i -D playwright && npx playwright install chromium`). The suites can
also be run individually: `scripts/golden.mjs` and `scripts/smoke.mjs`.

The smoke follows the deployment's own feature flags (read from the served
`site-config.json`) and exercises every enabled surface plus the 390px
viewport; Playwright comes from `PLAYWRIGHT_MODULE` or a local install. A
deploy is done when both suites pass on the custom domain.

## 5. Tear down

```sh
node scripts/teardown-deployment.mjs --config wrangler.acme.jsonc --yes
```

Deletes the worker, the D1 database, the R2 bucket, the KV namespace and the
Vectorize index the config names; refuses the shared environment configs.
Empty the bucket first if builds remain (wrangler deletes objects one key at
a time; the dashboard or the S3 API can empty it in one step).

## 6. Rollback

```sh
npx wrangler kv key put build_id <previous-build-id> --namespace-id <kv id> --remote
npx wrangler rollback -c wrangler.acme.jsonc          # worker code, if needed
```

Builds are immutable per id; the switch is one KV value.
