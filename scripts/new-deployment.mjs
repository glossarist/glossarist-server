#!/usr/bin/env node
// Provision a NEW glossarist-server deployment: create the Cloudflare
// resources, apply the schema, write a wrangler config with the deployment
// manifest (vars), and print the secrets checklist and the dataset-load
// command. One client, one config file, one command each — no deployment
// value lives in source.
//
//   node scripts/new-deployment.mjs --name acme-vocab --mounts vocab \
//        --canonical-origin https://vocab.acme.org [--route vocab.acme.org] \
//        [--db acme-glossarist] [--config wrangler.acme.jsonc] [--deploy] [--dry-run]
//
// Requires: wrangler authenticated, CLOUDFLARE_ACCOUNT_ID set. Resources
// that already exist are reused only when their ids are passed explicitly;
// otherwise they are created. Secrets are never set by this script — it
// prints the commands (secret values are the operator's).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { requireAccountId, parseDeployedUrl } from "./lib/cloudflare.mjs";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const DRY = args.includes("--dry-run");
const ENABLE_ASK = args.includes("--enable-ask");
const NAME = opt("name");
const MOUNTS = (opt("mounts") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const BROWSER_MOUNT = opt("browser-mount") ?? MOUNTS[0] ?? "";
const ORIGIN = opt("canonical-origin") ?? null;
const ROUTE = opt("route") ?? null;
const DB = opt("db") ?? (NAME ? `${NAME}-glossarist` : null);
const BUCKET = opt("bucket") ?? (NAME ? `${NAME}-artifacts` : null);
const CONFIG_OUT = opt("config") ?? (NAME ? `wrangler.${NAME}.jsonc` : null);

if (!NAME || !MOUNTS.length || !CONFIG_OUT) {
  console.error("usage: new-deployment.mjs --name <worker> --mounts <seg,seg> [--canonical-origin <url>] [--route <domain>] [--db <name>] [--bucket <name>] [--config <out>] [--enable-ask] [--deploy] [--dry-run]");
  process.exit(2);
}
if (!/^[a-zA-Z][a-zA-Z0-9-_]*$/.test(NAME)) {
  console.error(`invalid worker name "${NAME}": letters, digits, "-" and "_" only (Cloudflare worker naming rules)`);
  process.exit(2);
}
for (const m of MOUNTS) {
  if (!/^[a-z0-9-]+$/.test(m)) { console.error(`invalid mount segment "${m}": lowercase letters, digits and "-" only`); process.exit(2); }
}
const ACCOUNT = !DRY ? requireAccountId() : null;
if (existsSync(CONFIG_OUT)) { console.error(`refusing to overwrite ${CONFIG_OUT}`); process.exit(2); }

const wr = (a, opts = {}) => {
  console.log(`+ wrangler ${a.join(" ")}`);
  if (DRY) return "";
  return execFileSync("npx", ["wrangler", ...a], { encoding: "utf8", stdio: opts.quiet ? ["ignore", "pipe", "ignore"] : "inherit", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, maxBuffer: 16 * 1024 * 1024 });
};

// 1. D1 + schema. wrangler's create output varies by version; on failure
//    (typically "already exists"), look the id up by name.
console.log(`\n— D1 database ${DB}`);
let dbId = null;
try {
  const d1Out = wr(["d1", "create", DB], { quiet: true });
  dbId = (d1Out.match(/"database_id":\s*"([0-9a-f-]{36})"/) ?? [])[1]
      ?? (d1Out.match(/database_id:\s*([0-9a-f-]{36})/) ?? [])[1] ?? null;
} catch { /* exists, or the create failed — resolved below */ }
if (!dbId) {
  try {
    const list = wr(["d1", "list", "--json"], { quiet: true });
    dbId = (JSON.parse(list.slice(list.indexOf("["))).find((d) => d.name === DB) ?? {}).uuid ?? null;
  } catch { /* printed below */ }
}
if (!DRY && !dbId) { console.error(`could not resolve the D1 id for ${DB}`); process.exit(1); }
if (!DRY) wr(["d1", "execute", DB, "--remote", "-y", "--file", "schema.sql"]);

// 2. R2 bucket (an existing bucket of the same name is fine — builds are
//    keyed by build id under the deployment's own prefix).
console.log(`\n— R2 bucket ${BUCKET}`);
if (!DRY) {
  try { wr(["r2", "bucket", "create", BUCKET]); }
  catch {
    // A create failure may mean it already exists and is ours: probe it.
    try { wr(["r2", "bucket", "info", BUCKET], { quiet: true }); console.log("  already exists (owned)"); }
    catch { throw new Error(`could not create or resolve the R2 bucket ${BUCKET}`); }
  }
}

// 3. KV namespace (the serving switch).
console.log("\n— KV namespace VERSIONS (the serving switch)");
const kvTitle = `${NAME}-versions`;
let kvId = null;
try {
  const kvOut = wr(["kv", "namespace", "create", kvTitle], { quiet: true });
  kvId = (kvOut.match(/"id":\s*"([0-9a-f]{32})"/) ?? [])[1]
      ?? (kvOut.match(/id:\s*([0-9a-f]{32})/) ?? [])[1] ?? null;
} catch { /* exists, or the create failed — resolved by title below */ }
if (!kvId) {
  try {
    const list = wr(["kv", "namespace", "list"], { quiet: true });
    kvId = (JSON.parse(list).find((n) => n.title === kvTitle) ?? {}).id ?? null;
  } catch { /* printed below */ }
}
if (!DRY && !kvId) { console.error(`could not resolve the KV namespace id for title ${kvTitle}`); process.exit(1); }

// 4. Vectorize index — PER DEPLOYMENT (never a shared name: two deployments
//    on one account must not share a semantic index), WITH the register
//    metadata index (a plain index makes ?register= silently match nothing;
//    the 2026-12-09 lesson).
const VECTOR_INDEX = opt("vectorize") ?? `${NAME}-semantic`;
console.log(`\n— Vectorize index ${VECTOR_INDEX} (1024 dims, cosine, register metadata index)`);
if (!DRY) {
  try {
    try { wr(["vectorize", "create", VECTOR_INDEX, "--dimensions", "1024", "--metric", "cosine"]); }
    catch { console.log("  index already exists"); }
    wr(["vectorize", "create-metadata-index", VECTOR_INDEX, "--property-name", "register", "--property-type", "string"]);
  } catch {
    console.error(`  the vectorize commands failed — create ${VECTOR_INDEX} in the dashboard WITH a string metadata index on \`register\` (the ?register= filter silently matches nothing without it).`);
  }
}

// 5. The wrangler config: bindings + the deployment manifest (vars).
const cfg = {
  name: NAME,
  main: "src/index.ts",
  workers_dev: !ROUTE,
  compatibility_date: "2026-11-01",
  compatibility_flags: ["webcrypto_modern_algorithms"],
  observability: { enabled: true, head_sampling_rate: 1 },
  ...(ROUTE ? { routes: [{ pattern: ROUTE, custom_domain: true }] } : {}),
  assets: { directory: "./public", binding: "ASSETS" },
  d1_databases: [{ binding: "DB", database_name: DB, database_id: dbId ?? "<d1 id>" }],
  r2_buckets: [{ binding: "ARTIFACTS", bucket_name: BUCKET }],
  kv_namespaces: [{ binding: "VERSIONS", id: kvId ?? "<kv id>" }],
  durable_objects: { bindings: [{ name: "REVIEW_QUEUE", class_name: "ReviewQueueDurableObject" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["ReviewQueueDurableObject"] }],
  ai: { binding: "AI" },
  vectorize: [{ binding: "VECTORIZE", index_name: VECTOR_INDEX }],
  send_email: [{ name: "EMAIL" }],
  vars: {
    SITE_MOUNTS: MOUNTS.join(","),
    ...(BROWSER_MOUNT ? { BROWSER_MOUNT } : {}),
    ...(ORIGIN ? { CANONICAL_ORIGIN: ORIGIN } : {}),
    ...(ENABLE_ASK ? { ASK_ENABLED: "true" } : {}),
  },
};
const jsonc = JSON.stringify(cfg, null, 2);
let deployedUrl = null;
if (DRY) {
  console.log(`\n— dry run: would write ${CONFIG_OUT}:\n${jsonc}`);
} else {
  writeFileSync(CONFIG_OUT, jsonc + "\n");
  console.log(`\n— wrote ${CONFIG_OUT}`);
  if (args.includes("--deploy")) {
    console.log("\n— deploying the worker (secrets added later need one more deploy)");
    const deployOut = wr(["deploy", "-c", CONFIG_OUT], { quiet: true });
    deployedUrl = parseDeployedUrl(deployOut);
    console.log(deployOut.trim().split("\n").filter((l) => /https:|Current Version/i.test(l)).join("\n"));
  }
}

// 6. The operator's checklist.
const originHint = ORIGIN ?? (ROUTE ? `https://${ROUTE}` : deployedUrl ?? `<worker-url>`);
console.log(`
Next steps (values are yours to set — secrets are never scripted):

  1. Secrets:
       npx wrangler secret put ADMIN_TOKEN -c ${CONFIG_OUT}      # required: admin/editorial gates + batched uploads
     Until ADMIN_TOKEN is set, the deployment serves read-only: /v1/keys,
     /v1/entities and any write gate answer 401 honestly, and ingest prints
     the exact remediation command (that is the designed failure mode —
     nothing is half-configured).
       # optional, when the deployment needs them:
       npx wrangler secret put GH_TOKEN -c ${CONFIG_OUT}         # proposal publish-merge to the dataset repo
       npx wrangler secret put GH_REPOS -c ${CONFIG_OUT}         # {"<repo>": "<owner>/<repo>"} mapping
       npx wrangler secret put OIDC_ISSUER -c ${CONFIG_OUT}      # editorial OIDC role binding
       npx wrangler secret put VC_ISSUER_ID -c ${CONFIG_OUT}     # credential issuer id
       npx wrangler secret put VC_ISSUER_JWK -c ${CONFIG_OUT}    # {ed25519: JWK, mldsa?: JWK}
  2. Deploy:      npx wrangler deploy -c ${CONFIG_OUT}   (already done with --deploy; re-run after secrets)
  3. Load data:   build the client site, then
       ADMIN_TOKEN=<your-token> node scripts/ingest.mjs --site <client>/dist --push \\
            --config ${CONFIG_OUT} --r2-via ${originHint}
     Bundled GLOSS ontologies upload automatically; the switch refuses to flip
     unless every declared mount (${MOUNTS.join(", ")}) and the ontologies are present.
  4. Verify:      node scripts/verify-deployment.mjs ${originHint} --config ${CONFIG_OUT}
  5. Optional:    populate semantic search & Ask embeddings${ENABLE_ASK ? " (ASK_ENABLED=true is set — recommended)" : " (set ASK_ENABLED=true first if you want /v1/ask answers)"}:
       ADMIN_TOKEN=<your-token> node scripts/embed-walk.mjs --base ${originHint}
  6. CI/CD:       copy .github/workflows/deploy-client.yml (reusable workflow) into your dataset repository.
`);
