# glossarist-server

The dynamic server of the Glossarist suite — a Cloudflare Workers deployment
serving any terminology register:

- **Vocab API** (`/v1/*`) — REST, JSON-LD-first content negotiation
- **SPARQL endpoint** (`/sparql`) — read-only engine (glossarist-sparql)
- **MCP** (`/mcp`) — glossarist-mcp tools over Streamable HTTP
- **The site** — concept-browser static assets + `/id/*` IRIs, `/ontologies`, `/dcat`

A deployment is **configuration, never source**: one wrangler config per
client (bindings + the manifest vars `SITE_MOUNTS` / `BROWSER_MOUNT` /
`CANONICAL_ORIGIN`) and the client's own `site-config.yml` for everything the
front door and machine surfaces render about it. The shared source carries no
client branding and no client dataset. Unconfigured deployments render
neutral defaults (hostname as the name, system type, a grayscale palette).

## Quick start (a new deployment, from zero)

```sh
# 1. Scaffold a dataset project that builds (valid register + sample concept included)
npx @glossarist/concept-browser init --id my-vocab --title "My Vocabulary" --base-path /vocab my-vocab
cd my-vocab && npm install && npx concept-browser build && cd ..

# 2. Provision Cloudflare resources, write the wrangler config, deploy the worker
export CLOUDFLARE_ACCOUNT_ID=<your account id>
node scripts/new-deployment.mjs --name my-vocab --mounts vocab \
     --canonical-origin https://vocab.example.org --route vocab.example.org --deploy
npx wrangler secret put ADMIN_TOKEN -c wrangler.my-vocab.jsonc
npx wrangler deploy -c wrangler.my-vocab.jsonc

# 3. Load the build and flip the serving switch (one command; bundled
#    GLOSS ontologies upload automatically; the switch refuses a half-built release)
ADMIN_TOKEN=<token> node scripts/ingest.mjs --site my-vocab/dist --push \
     --config wrangler.my-vocab.jsonc --r2-via https://vocab.example.org

# 4. Verify: the API golden suite + the real-browser smoke, one verdict
node scripts/verify-deployment.mjs https://vocab.example.org --config wrangler.my-vocab.jsonc

# 5. Optional: populate semantic search & Ask embeddings
ADMIN_TOKEN=<token> node scripts/embed-walk.mjs --base https://vocab.example.org
```

Every step is walked through in `docs/end-to-end.md`; the operator runbook is
`docs/deploy-new-client.md`; every configuration place is listed in
`docs/configuration.md`. Tearing a deployment down is one command:
`node scripts/teardown-deployment.mjs --config wrangler.my-vocab.jsonc --yes [--empty-r2]`.

CI/CD: copy `docs/examples/deploy-register.yml` into your dataset repository
to build, ingest, embed, and verify on every push.

## The origin root (front door)

`/` renders a deployment-branded front page from the register catalog and the
deployment's **site-config** (D1 meta `site_config`, written at ingest from the
build's `site-config.json` — the same file concept-browser accepts). The consumed
keys are documented at the top of `src/home.ts`; see ADR 0006.

## Reference deployment (OIML vocabularies)

The first production deployment serves the OIML vocabularies at
[vocab.oimlsmart.org](https://vocab.oimlsmart.org) (worker config
`wrangler.jsonc`). Its operational runbook — staging topology, site releases,
the `/cie/` mount, seeding steps, tenant carries — lives in
[`docs/staging.md`](docs/staging.md).

The golden suite's default `--suite core` covers only the deployment-agnostic
contract; `--suite full` additionally asserts the OIML reference
deployment's registers, entities, credentials and mounts.

## Docs index

| Doc | Contents |
|---|---|
| `docs/end-to-end.md` | The complete journey from zero to a verified service |
| `docs/deploy-new-client.md` | Operator runbook (provision, deploy, load, verify, tear down, rollback) |
| `docs/configuration.md` | Every configuration place (wrangler vars, secrets, site-config keys, ingest flags) |
| `docs/staging.md` | Reference deployment ops (staging worker, tenants, site releases) |
| `docs/adr/` | Architecture decision records |
| `docs/EVIDENCE.md` | Dated evidence log of live verifications |
