# End to end: from nothing to a verified vocabulary service

The complete journey — one clone, four commands, every step verified. All
deployment values live in configuration; the server source carries none.
Single-mount deployments need no edits to anything shown here.

## 0. Prerequisites

- Node 24+, npm, git.
- A Cloudflare account id (`CLOUDFLARE_ACCOUNT_ID`) and an authenticated
  wrangler (`npx wrangler login`).
- A clone of glossarist-server (this repository).

## 1. The client: a dataset project that builds

```sh
npx @glossarist/concept-browser init --id my-vocab --title "My Vocabulary" --base-path /vocab my-vocab
cd my-vocab && npm install && npx concept-browser build && cd ..
```

`init` scaffolds a complete, buildable project — `package.json`,
`site-config.yml`, and a dataset with a valid Glossarist v3 register and one
sample concept, so the build works immediately. Replace
`my-vocab/datasets/my-vocab/concepts/*.yaml` with the register's concepts and
rebuild. The result: `my-vocab/dist/` (the site tree),
`my-vocab/dist/data/` (the register aggregates) and
`my-vocab/dist/site-config.json` (the deployment's configuration — every
brand and identity value the server will render comes from this file).

## 2. The server: provision and deploy

```sh
node scripts/new-deployment.mjs --name my-vocab --mounts vocab \
     --canonical-origin https://vocab.example.org --route vocab.example.org --deploy
```

Creates the D1 database (+ schema), the R2 bucket, the KV namespace (the
serving switch) and the Vectorize index with its `register` metadata index,
writes `wrangler.my-vocab.jsonc` (bindings + the manifest vars), and deploys.
Then add your secrets and deploy once more so they take effect:

```sh
npx wrangler secret put ADMIN_TOKEN -c wrangler.my-vocab.jsonc
npx wrangler deploy -c wrangler.my-vocab.jsonc
```

At this point the origin root already renders your brand — it reads the
client's site-config (loaded in step 4) — and carries none of the server
source's values, because there are none.

## 3. Load the datasets and switch

```sh
node scripts/ingest.mjs --data my-vocab/dist/data --site my-vocab/dist \
     --ontologies <concept-model dist> --build-id <yyyymmdd>-v1 --push \
     --db my-vocab-glossarist --config wrangler.my-vocab.jsonc \
     --r2-via https://vocab.example.org
```

Uploads the register aggregates, the site tree and the GLOSS ontologies to
R2, populates D1 (including the site-config), and writes the KV switch
**last**. The parity gate refuses to flip until every declared mount and the
ontologies are present in the new build, naming anything missing — fix and
re-run; nothing was switched. Multi-mount deployments carry the other
tenants first with `--no-switch` (which also never overwrites the front
door's site-config).

## 4. Verify — one command

```sh
node scripts/verify-deployment.mjs https://vocab.example.org --mount vocab
```

Runs the API golden suite and the real-browser smoke (which follows the
deployment's feature flags and checks the 390px viewport). Playwright: one
devDependency plus one browser download
(`npm i -D playwright && npx playwright install chromium`).

## Operate

- **Tear a deployment down** (the worker, D1, R2, KV, Vectorize — read from
  the config; refuses the shared environment configs):
  `node scripts/teardown-deployment.mjs --config wrangler.my-vocab.jsonc --yes`
  (empty the R2 bucket first if builds remain).
- **Rollback**: `npx wrangler kv key put build_id <previous-id> --namespace-id <id> --remote`; worker code: `npx wrangler rollback -c <config>`.
- **Content refresh** (data changed, site unchanged): the same ingest with `--no-r2`.
- **A new client-browser version**: rebuild the client, then the same switching ingest.

Deeper reference: `docs/configuration.md` (every configuration place) and
the wrangler config's manifest vars (see `src/types.ts`).
