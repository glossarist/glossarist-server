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

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const DRY = args.includes("--dry-run");
const NAME = opt("name");
const MOUNTS = (opt("mounts") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const BROWSER_MOUNT = opt("browser-mount") ?? MOUNTS[0] ?? "";
const ORIGIN = opt("canonical-origin") ?? null;
const ROUTE = opt("route") ?? null;
const DB = opt("db") ?? (NAME ? `${NAME}-glossarist` : null);
const BUCKET = opt("bucket") ?? (NAME ? `${NAME}-artifacts` : null);
const CONFIG_OUT = opt("config") ?? (NAME ? `wrangler.${NAME}.jsonc` : null);
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;

if (!NAME || !MOUNTS.length || !CONFIG_OUT) {
  console.error("usage: new-deployment.mjs --name <worker> --mounts <seg,seg> [--canonical-origin <url>] [--route <domain>] [--db <name>] [--bucket <name>] [--config <out>] [--dry-run]");
  process.exit(2);
}
if (!ACCOUNT && !DRY) { console.error("CLOUDFLARE_ACCOUNT_ID required"); process.exit(2); }
if (existsSync(CONFIG_OUT)) { console.error(`refusing to overwrite ${CONFIG_OUT}`); process.exit(2); }

const wr = (a, opts = {}) => {
  console.log(`+ wrangler ${a.join(" ")}`);
  if (DRY) return "";
  return execFileSync("npx", ["wrangler", ...a], { encoding: "utf8", stdio: opts.quiet ? ["ignore", "pipe", "ignore"] : "inherit", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, maxBuffer: 16 * 1024 * 1024 });
};

// 1. D1 + schema.
console.log(`\n— D1 database ${DB}`);
const d1Out = wr(["d1", "create", DB, "--json"], { quiet: true });
let dbId = null;
try { dbId = JSON.parse(d1Out.slice(d1Out.indexOf("{"))).uuid; } catch { /* printed above on failure */ }
if (!DRY && !dbId) { console.error("d1 create did not return an id"); process.exit(1); }
if (!DRY) wr(["d1", "execute", DB, "--remote", "-y", "--file", "schema.sql"]);

// 2. R2 bucket.
console.log(`\n— R2 bucket ${BUCKET}`);
if (!DRY) wr(["r2", "bucket", "create", BUCKET]);

// 3. KV namespace (the serving switch).
console.log("\n— KV namespace VERSIONS (the serving switch)");
const kvOut = wr(["kv", "namespace", "create", "VERSIONS", "--json"], { quiet: true });
let kvId = null;
try { kvId = JSON.parse(kvOut.slice(kvOut.indexOf("{"))).id; } catch { /* printed above */ }
if (!DRY && !kvId) { console.error("kv namespace create did not return an id"); process.exit(1); }

// 4. Vectorize index — the semantic search index, WITH the register metadata
//    index (a plain index makes ?register= silently match nothing; the
//    2026-12-09 lesson).
console.log("\n— Vectorize index glossarist-semantic (1024 dims, cosine, register metadata index)");
if (!DRY) {
  try {
    wr(["vectorize", "create", "glossarist-semantic", "--dimensions", "1024", "--metric", "cosine",
        "--metadata-index-type", "string", "--metadata-index", "register"]);
  } catch {
    console.error("  vectorize create rejected the metadata flags — create it in the dashboard WITH a string metadata index on `register`, then pass --vectorize <name> on future runs.");
  }
}

// 5. The wrangler config: bindings + the deployment manifest (vars).
const cfg = {
  name: NAME,
  main: "src/index.ts",
  workers_dev: !ROUTE,
  compatibility_date: "2026-11-01",
  observability: { enabled: true, head_sampling_rate: 1 },
  ...(ROUTE ? { routes: [{ pattern: ROUTE, custom_domain: true }] } : {}),
  assets: { directory: "./public", binding: "ASSETS" },
  d1_databases: [{ binding: "DB", database_name: DB, database_id: dbId ?? "<d1 id>" }],
  r2_buckets: [{ binding: "ARTIFACTS", bucket_name: BUCKET }],
  kv_namespaces: [{ binding: "VERSIONS", id: kvId ?? "<kv id>" }],
  durable_objects: { bindings: [{ name: "REVIEW_QUEUE", class_name: "ReviewQueueDurableObject" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["ReviewQueueDurableObject"] }],
  ai: { binding: "AI" },
  vectorize: [{ binding: "VECTORIZE", index_name: "glossarist-semantic" }],
  vars: {
    SITE_MOUNTS: MOUNTS.join(","),
    ...(BROWSER_MOUNT ? { BROWSER_MOUNT } : {}),
    ...(ORIGIN ? { CANONICAL_ORIGIN: ORIGIN } : {}),
  },
};
const jsonc = JSON.stringify(cfg, null, 2);
if (DRY) {
  console.log(`\n— dry run: would write ${CONFIG_OUT}:\n${jsonc}`);
} else {
  writeFileSync(CONFIG_OUT, jsonc + "\n");
  console.log(`\n— wrote ${CONFIG_OUT}`);
  if (args.includes("--deploy")) {
    console.log("\n— deploying the worker (secrets added later need one more deploy)");
    wr(["deploy", "-c", CONFIG_OUT]);
  }
}

// 6. The operator's checklist.
console.log(`
Next steps (values are yours to set — secrets are never scripted):

  1. Secrets:
       npx wrangler secret put ADMIN_TOKEN -c ${CONFIG_OUT}      # required: admin/editorial gates + batched uploads
       # optional, when the deployment needs them:
       npx wrangler secret put GH_TOKEN -c ${CONFIG_OUT}         # proposal publish-merge to the dataset repo
       npx wrangler secret put GH_REPOS -c ${CONFIG_OUT}         # {"<repo>": "<owner>/<repo>"} mapping
       npx wrangler secret put OIDC_ISSUER -c ${CONFIG_OUT}      # editorial OIDC role binding
       npx wrangler secret put VC_ISSUER_ID -c ${CONFIG_OUT}     # credential issuer id
       npx wrangler secret put VC_ISSUER_JWK -c ${CONFIG_OUT}    # {ed25519: JWK, mldsa?: JWK}
  2. Deploy:      npx wrangler deploy -c ${CONFIG_OUT}   (already done with --deploy; re-run after secrets)
  3. Load data:   build the client site, then
       node scripts/ingest.mjs --data <client>/dist/data --site <client>/dist \\
            --ontologies <concept-model dist> --build-id <date>-v1 --push \\
            --db ${DB} --config ${CONFIG_OUT} --r2-via <worker-url>
     The switch refuses to flip unless every declared mount (${MOUNTS.join(", ")})
     and the ontologies are present in the new build.
  4. Verify:      node scripts/golden.mjs <origin> and the showcase smoke.
`);
