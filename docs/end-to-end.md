# End to end: from nothing to a verified vocabulary service

The complete journey — one clone, a handful of commands, every step verified.
All deployment values live in configuration; the server source carries none.
Single-mount deployments need no edits to anything shown here.

## 0. Prerequisites

- Node 24+, npm, git.
- For the local sandbox (step 1): nothing else — no Cloudflare account.
- For a real deployment (step 2 onward): a Cloudflare account. With wrangler
  logged in to a **single-account** login the account id is auto-detected;
  multi-account logins export `CLOUDFLARE_ACCOUNT_ID=<id>` explicitly
  (`npx wrangler whoami` lists them). A clone of glossarist-server
  (this repository), `npm install`ed.
- Preflight anything: `npm run doctor [--config wrangler.<name>.jsonc]`.

## 1. The client, and the server on your laptop (zero account)

Fastest path — one command does scaffold, install, build, and local server:

```sh
npm run init -- my-vocab --title "My Vocabulary"
```

Or run each step yourself:

```sh
npx @glossarist/concept-browser init --id my-vocab --title "My Vocabulary" --base-path /vocab my-vocab
cd my-vocab && npm install && npx concept-browser build && cd ..

npm run try-local -- my-vocab/dist
```

One command boots the complete service locally: the front door, the browser
at `http://127.0.0.1:8787/vocab/`, the interactive `/docs` API explorer,
REST, SPARQL, MCP, DCAT, PROV, the bundled GLOSS ontologies and the
conformance report. No Cloudflare login, no account id, no secrets. Add
`--check` to finish with the deployment-agnostic golden suite as the verdict,
or `--port 8788` to pick a port. When you replace the sample concepts,
rebuild and re-run — the sandbox restarts clean every time.

## 2. The server: provision and deploy

```sh
node scripts/new-deployment.mjs --name my-vocab --mounts vocab \
     --canonical-origin https://vocab.example.org --route vocab.example.org --deploy
npx wrangler secret put ADMIN_TOKEN -c wrangler.my-vocab.jsonc
npx wrangler deploy -c wrangler.my-vocab.jsonc
```

The provisioner creates the D1 database (+ schema), the R2 bucket, the KV
namespace (the serving switch) and the Vectorize index with its `register`
metadata index, writes `wrangler.my-vocab.jsonc` (bindings + the manifest
vars), and `--deploy` deploys the worker, printing its URL. Add
`--enable-ask` to also set `ASK_ENABLED=true` (the /v1/ask retrieval surface;
embeddings still need step 4). Secrets are set by the operator (never
scripted); after setting them, deploy once more so they take effect.

At this point the origin root already renders your brand — it reads the
client's site-config (loaded in step 3) — and carries none of the server
source's values, because there are none.

## 3. Load the build and switch — one command

```sh
ADMIN_TOKEN=<the secret you set> node scripts/ingest.mjs \
     --site my-vocab/dist --push \
     --config wrangler.my-vocab.jsonc \
     --r2-via https://vocab.example.org
```

`--site` implies `--data my-vocab/dist/data`. The bundled GLOSS ontologies
(`ontologies/` in this repository) upload automatically — override with
`--ontologies <dir>` or skip with `--no-ontologies`. The ingest uploads the
register aggregates, the site tree and the ontologies to R2, populates D1
(including the site-config), and writes the KV switch **last**. The parity
gate refuses to flip until every declared mount and the ontologies are
present in the new build, naming anything missing — fix and re-run; nothing
was switched. The ingest also warns when the build's `base_path` disagrees
with the target mount (a silent assets-404 otherwise). Multi-mount
deployments carry the other tenants first with `--no-switch` (which also
never overwrites the front door's site-config).

A build id is derived from the UTC timestamp when omitted; pass
`--build-id <id>` to control it.

## 4. Verify — one command

```sh
node scripts/verify-deployment.mjs https://vocab.example.org --config wrangler.my-vocab.jsonc
```

`--config` supplies the origin (from `CANONICAL_ORIGIN`) and the mount (from
`BROWSER_MOUNT`). Runs the API golden suite (`--suite core` by default — the
deployment-agnostic contract any glossarist-server deployment must pass; the
reference deployment's tenant-specific cases run with `--suite full`) and the
real-browser smoke (which follows the deployment's feature flags and checks
the 390px viewport). Playwright: one devDependency plus one browser download
(`npm i -D playwright && npx playwright install chromium`).

## 5. Optional: semantic search and Ask

The keyword search, the `/docs` explorer and every golden case work
immediately. The semantic ranker and `/v1/ask` answers additionally need
embeddings, populated by a resumable walk against the running worker:

```sh
ADMIN_TOKEN=<token> node scripts/embed-walk.mjs --base https://vocab.example.org
```

## Operate

- **Tear a deployment down** (the worker, D1, R2, KV, Vectorize — read from
  the config; refuses the shared environment configs; `--empty-r2` empties
  the bucket first via the `cf` CLI):
  `node scripts/teardown-deployment.mjs --config wrangler.my-vocab.jsonc --yes --empty-r2`
- **Rollback**: `npx wrangler kv key put build_id <previous-id> --namespace-id <id> --remote`; worker code: `npx wrangler rollback -c <config>`.
- **Content refresh** (data changed, site unchanged): the same ingest with `--no-r2`.
- **A new client-browser version**: rebuild the client, then the same switching ingest.
- **CI/CD**: reuse `.github/workflows/deploy-client.yml` from the dataset
  repository — a `workflow_call` workflow that builds, ingests, embeds and
  verifies on every push (see its header comment for the caller snippet).

Deeper reference: `docs/configuration.md` (every configuration place) and
the wrangler config's manifest vars (see `src/types.ts`).
