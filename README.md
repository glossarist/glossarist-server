# glossarist-server

The dynamic server of the Glossarist suite — a Cloudflare Workers deployment
serving any terminology register:
> **Documentation:** <https://www.glossarist.org/docs/software/glossarist-server> — part of the [Glossarist suite](https://www.glossarist.org/docs/software/) (8 products, one concept model).


- **Vocab API** (`/v1/*`) — REST, JSON-LD-first content negotiation, with a
  zero-CDN interactive explorer at **`/docs`**
- **API stability** (`/changelog`) — the public API changelog and `/v1` additive-change policy
- **SPARQL endpoint** (`/sparql`) — read-only engine (glossarist-sparql)
- **MCP** (`/mcp`) — glossarist-mcp tools over Streamable HTTP
- **Trust** — `/conformance`, verifiable credentials with verify-time status-list resolution, recognized entities at `/ontologies/re`
- **The site** — concept-browser static assets + `/id/*` IRIs, `/ontologies`, `/dcat`

A deployment is **configuration, never source**: one wrangler config per
client (bindings + the manifest vars `SITE_MOUNTS` / `BROWSER_MOUNT` /
`CANONICAL_ORIGIN`) and the client's own `site-config.yml` for everything the
front door and machine surfaces render about it. The shared source carries no
client branding and no client dataset. Unconfigured deployments render
neutral defaults (hostname as the name, system type, a grayscale palette).

## Try it in 60 seconds — one command, zero Cloudflare account

```sh
npm install
npm run init -- my-vocab --title "My Vocabulary"
```

One command scaffolds a buildable `concept-browser` project (with a sample
Glossarist v3 register), builds it, and boots the complete local server —
front door, `/vocab/` browser, `/docs` API explorer, REST, SPARQL, MCP, DCAT,
PROV, and bundled GLOSS ontologies — with no login, no account id, and no
secrets. Add `--check` to finish with the 58-case golden suite as the verdict.

Already have a built `concept-browser` `dist/`? Run `npm run try-local -- <dist>` directly.

## Deploy for real

```sh
npm run doctor                                        # preflight: node, deps, auth, config
export CLOUDFLARE_ACCOUNT_ID=<id>                     # skippable on single-account logins (auto-detected)

# 1. Provision Cloudflare resources + write the wrangler config + deploy
npm run provision -- --name my-vocab --mounts vocab \
     --canonical-origin https://vocab.example.org --route vocab.example.org --deploy
npx wrangler secret put ADMIN_TOKEN -c wrangler.my-vocab.jsonc
npx wrangler deploy -c wrangler.my-vocab.jsonc

# 2. Load the build and flip the serving switch (one command; bundled GLOSS
#    ontologies upload automatically; the switch refuses a half-built release)
ADMIN_TOKEN=<token> npm run ingest -- --site my-vocab/dist --push \
     --config wrangler.my-vocab.jsonc --r2-via https://vocab.example.org

# 3. Verify: deployment-agnostic golden suite + real-browser smoke, one verdict
npm run verify -- https://vocab.example.org --config wrangler.my-vocab.jsonc

# 4. Optional: semantic search & Ask (run --enable-ask above to set ASK_ENABLED)
ADMIN_TOKEN=<token> npm run embed -- --base https://vocab.example.org
```

CI/CD: reuse `.github/workflows/deploy-client.yml` from your dataset
repository (see its header comment) to build, ingest, embed, and verify on
every push. Tear a deployment down with
`npm run teardown -- --config wrangler.my-vocab.jsonc --yes [--empty-r2]`.

Every step is walked through in `docs/end-to-end.md`; the operator runbook is
`docs/deploy-new-client.md`; every configuration place is listed in
`docs/configuration.md`.

## The origin root (front door)

`/` renders a deployment-branded front page from the register catalog and the
deployment's **site-config** (D1 meta `site_config`, written at ingest from the
build's `site-config.json` — the same file concept-browser accepts). The consumed
keys are documented at the top of `src/home.ts`; see ADR 0006.

## Register change feeds

Every register serves its Atom 1.0 change feed at `GET /v1/registers/{id}/feed`
— the `data/<id>/feed.xml` the concept-browser build emits (one entry per
edition when the deployment models edition lineage, otherwise a single
current-edition entry; bulk formats as enclosures, `updated` = build time),
read from the same immutable build prefix the static site serves.
`application/atom+xml` (also `application/xml`, `text/xml`) returns the feed,
`application/json` returns the parsed entries, anything else is a 406;
responses carry ETag/304, `Last-Modified`, and `Link: rel="alternate"` to the
register's dataset page. A build produced before the emitter answers
`404 feed-not-available` naming the build — a feed is never synthesized. The
feed is also advertised in `/dcat` (`dcat:distribution`), `/llms.txt`, and
the MCP `register_feed` tool.

## Semantic cross-register alignment candidates

`GET /v1/alignment/candidates?register=a&target=b` proposes cross-register
mapping edges between two registers that word the same concept differently:
a bounded sample of `a`'s concepts (at most 25 per request, deterministic
natural-id order, `cursor` = source offset) is embedded and searched
semantically against `b`, and the result is merged with a label-match arm
(designation normalization: NFKC, case, punctuation and whitespace folded;
parenthetical qualifiers folded at score 0.9). A label match outranks a
vector-only match. Candidates carry the Ruby finder's fields plus `source`
(`label | vector | both`), paste-ready `related_entry_a`/`related_entry_b`
and ready `POST /v1/proposals` payloads (`proposal_a`/`proposal_b`) — the
route is read-only: an accepted candidate becomes a `related` entry only
through the existing proposal API. `limit` caps the returned candidates
(default 20, max 50); the daily budget (`ALIGNMENT_DAILY_BUDGET`, default
300) answers `429 alignment_budget`. The same report is the MCP
`alignment_candidates` tool. Contract details: `docs/contracts.md`
("Semantic cross-register alignment candidates").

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
