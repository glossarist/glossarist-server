#!/usr/bin/env node
// Tear down a glossarist-server deployment created by new-deployment.mjs:
// the worker, the D1 database, the R2 bucket (emptied first), the KV
// namespace and the Vectorize index — read from the deployment's wrangler
// config. Refuses to run without --yes and refuses the production config
// names as a guard against fat-fingering.
//
//   node scripts/teardown-deployment.mjs --config wrangler.acme.jsonc --yes [--empty-r2]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const CONFIG = opt("config");
const YES = args.includes("--yes");
const EMPTY_R2 = args.includes("--empty-r2");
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

// 3. R2: wrangler refuses to delete a non-empty bucket. With --empty-r2,
//    empty it first via the Cloudflare CLI (`cf`) in paginated batches;
//    otherwise instruct the operator if wrangler refuses.
function emptyBucketViaCf(bucketName) {
  const cfEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CF_ACCOUNT_ID: ACCOUNT };
  const tmpKeys = join(tmpdir(), `glossarist-r2-keys-${process.pid}.json`);
  let total = 0;
  try {
    for (let page = 0; page < 500; page++) {
      const raw = execFileSync("cf", ["r2", "buckets", "objects", "list", "--bucket-name", bucketName, "--per-page", "1000"], { encoding: "utf8", env: cfEnv, maxBuffer: 32 * 1024 * 1024 });
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed.result ?? parsed.objects ?? []);
      const keys = list.map((o) => o?.key).filter(Boolean);
      if (keys.length === 0) break;
      writeFileSync(tmpKeys, JSON.stringify(keys));
      execFileSync("cf", ["r2", "buckets", "objects", "bulk-delete", "--bucket-name", bucketName, "--body", `@${tmpKeys}`, "--force"], { stdio: ["ignore", "pipe", "pipe"], env: cfEnv, maxBuffer: 16 * 1024 * 1024 });
      total += keys.length;
      console.log(`  emptied ${total} objects from ${bucketName}…`);
    }
  } finally {
    rmSync(tmpKeys, { force: true });
  }
}

if (bucket) {
  console.log(`— R2 bucket ${bucket}`);
  if (EMPTY_R2) {
    try {
      emptyBucketViaCf(bucket);
    } catch (e) {
      console.error(`  --empty-r2 requires the Cloudflare CLI (\`cf\`) authenticated for your Cloudflare account: ${String(e?.message ?? e).split("\n")[0]}`);
      process.exit(1);
    }
  }
  try {
    wr(["r2", "bucket", "delete", bucket]);
    console.log(`  deleted ${bucket}`);
  } catch (e) {
    const msg = String(e?.stderr ?? e?.message ?? e);
    if (/not empty|non-empty/i.test(msg)) {
      console.error(`  ${bucket} is not empty — re-run with --empty-r2 (uses the \`cf\` CLI to paginate list + bulk-delete) or empty the bucket in the dashboard first.`);
      process.exit(1);
    }
    if (/does not exist|not found|10006/i.test(msg)) {
      console.log("  R2 bucket: already gone");
    } else {
      throw e;
    }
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
