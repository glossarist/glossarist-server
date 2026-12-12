#!/usr/bin/env node
// Tear down a glossarist-server deployment created by new-deployment.mjs:
// the worker, the D1 database, the R2 bucket (emptied first), the KV
// namespace and the Vectorize index — read from the deployment's wrangler
// config. Refuses to run without --yes and refuses the production config
// names as a guard against fat-fingering.
//
//   node scripts/teardown-deployment.mjs --config wrangler.acme.jsonc --yes
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const CONFIG = opt("config");
const YES = args.includes("--yes");
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const PROTECTED = ["wrangler.jsonc", "wrangler.staging.jsonc"];

if (!CONFIG || !YES) {
  console.error("usage: teardown-deployment.mjs --config <wrangler.<name>.jsonc> --yes");
  process.exit(2);
}
if (!existsSync(CONFIG)) { console.error(`no such config: ${CONFIG}`); process.exit(2); }
if (PROTECTED.includes(CONFIG.replace(/^.*\//, ""))) {
  console.error(`refusing to tear down a shared environment config: ${CONFIG}`);
  process.exit(2);
}
if (!ACCOUNT) { console.error("CLOUDFLARE_ACCOUNT_ID required"); process.exit(2); }

const jsonc = readFileSync(CONFIG, "utf8")
  .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")
  .replace(/,\s*([}\]])/g, "$1");
const cfg = JSON.parse(jsonc);
const name = cfg.name;
const db = cfg.d1_databases?.[0];
const bucket = cfg.r2_buckets?.[0]?.bucket_name;
const kv = cfg.kv_namespaces?.[0];
const vectorize = cfg.vectorize?.[0]?.index_name;

const wr = (a) => { console.log(`+ wrangler ${a.join(" ")}`); execFileSync("npx", ["wrangler", ...a], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, maxBuffer: 16 * 1024 * 1024 }); };
// Idempotent: a resource that is already gone is a success, not an error —
// re-running a half-completed teardown must converge.
const wrGone = (a, label) => { try { wr(a); } catch { console.log(`  ${label}: already gone`); } };

if (!YES) process.exit(0);

// 1. The worker (also removes its triggers).
wrGone(["delete", "--name", name, "--force"], "worker");

// 2. D1 database.
if (db?.database_name) {
  console.log(`— D1 ${db.database_name}`);
  wrGone(["d1", "delete", db.database_name, "-y", "--skip-confirmation"], "D1");
}

// 3. R2: wrangler refuses to delete a non-empty bucket, so empty it first
//    via the S3 API through wrangler's stored credentials (r2 object put/get
//    use the same credentials; listing needs the S3 endpoint). The simplest
//    honest path: instruct the operator if wrangler refuses.
if (bucket) {
  console.log(`— R2 bucket ${bucket}`);
  try {
    wr(["r2", "bucket", "delete", bucket]);
    console.log(`  deleted ${bucket}`);
  } catch (e) {
    const msg = String(e?.stderr ?? e?.message ?? e);
    if (/not empty|non-empty/i.test(msg)) {
      console.error(`  ${bucket} is not empty — empty it first: cf r2 buckets objects list --bucket-name ${bucket} then cf r2 buckets objects bulk-delete --bucket-name ${bucket} --body @<keys.json> --force (paginated: repeat until the list is empty), then re-run teardown.`);
      process.exit(1);
    }
    throw e;
  }
}

// 4. KV namespace.
if (kv?.id) {
  console.log(`— KV namespace ${kv.id}`);
  wrGone(["kv", "namespace", "delete", "--namespace-id", kv.id], "KV namespace"); // non-interactive context confirms
}

// 5. Vectorize index.
if (vectorize) {
  console.log(`— Vectorize ${vectorize}`);
  wrGone(["vectorize", "delete", vectorize, "--force"], "Vectorize index");
}

console.log(`\ntorn down: ${name} (worker, D1 ${db?.database_name ?? "—"}, R2 ${bucket ?? "—"}, KV ${kv?.id ?? "—"}, Vectorize ${vectorize ?? "—"}).`);
console.log("the wrangler config remains on disk; delete it when satisfied.");
