#!/usr/bin/env node
// Preflight diagnostics for glossarist-server deployments.
//   node scripts/doctor.mjs [--config wrangler.<name>.jsonc] [--origin <url>]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseWranglerConfig } from "./lib/deployment-config.mjs";
import { detectCloudflareAccount } from "./lib/cloudflare.mjs";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = opt("config") ? resolve(opt("config")) : null;

let fails = 0, warns = 0;
const ok = (name, detail) => console.log(`[OK]   ${name} — ${detail}`);
const warn = (name, detail) => { warns++; console.log(`[WARN] ${name} — ${detail}`); };
const fail = (name, detail) => { fails++; console.log(`[FAIL] ${name} — ${detail}`); };

// 1. Node.js runtime (v24+ required for node:sqlite + native TS stripping)
const major = Number(process.versions.node.split(".")[0]);
if (major >= 24) ok("Node.js", `v${process.versions.node}`);
else fail("Node.js", `v${process.versions.node} found; Node 24+ is required`);

// 2. Dependencies installed
const wranglerBin = resolve(ROOT, "node_modules/.bin/wrangler");
if (existsSync(wranglerBin)) ok("Dependencies", "wrangler installed locally");
else fail("Dependencies", "node_modules missing — run `npm install`");

// 3. Bundled GLOSS ontologies
const ontFiles = ["gloss.ttl", "gloss.jsonld", "gloss-shacl.ttl", "gloss-shacl.jsonld"];
const missingOnt = ontFiles.filter((f) => !existsSync(resolve(ROOT, "ontologies", f)));
if (missingOnt.length === 0) ok("Bundled ontologies", "all 4 GLOSS/SHACL artifacts present");
else fail("Bundled ontologies", `missing in ontologies/: ${missingOnt.join(", ")}`);

// 4. Cloudflare authentication
const cfAcct = detectCloudflareAccount();
if (cfAcct.id) {
  ok("Cloudflare auth", cfAcct.source === "env" ? "CLOUDFLARE_ACCOUNT_ID set in environment" : `auto-selected "${cfAcct.name}" via wrangler whoami`);
} else if (cfAcct.source === "ambiguous") {
  warn("Cloudflare auth", `${cfAcct.accounts.length} accounts found (${cfAcct.accounts.map((a) => a.name).join(", ")}); export CLOUDFLARE_ACCOUNT_ID=<id> (see \`npx wrangler whoami\`) before provisioning`);
} else {
  warn("Cloudflare auth", "not logged in — run `npx wrangler login` (not needed for `npm run try-local`)");
}

// 5. Optional Cloudflare CLI (`cf`) for `teardown --empty-r2`
try {
  execFileSync("cf", ["--version"], { stdio: "ignore" });
  ok("Cloudflare CLI (cf)", "available (enables `teardown --empty-r2`)");
} catch {
  warn("Cloudflare CLI (cf)", "not installed (optional; only needed for `teardown --empty-r2`)");
}

// 6. Optional Playwright Chromium for real-browser smoke
try {
  const pw = await import("playwright");
  const exe = pw.chromium.executablePath();
  if (exe && existsSync(exe)) ok("Playwright Chromium", "ready for `scripts/smoke.mjs`");
  else warn("Playwright Chromium", "browser not downloaded — run `npx playwright install chromium`");
} catch {
  warn("Playwright Chromium", "not installed — run `npm install && npx playwright install chromium`");
}

// 7. Optional deployment config + live health check
let origin = opt("origin")?.replace(/\/$/, "") ?? null;
if (CONFIG) {
  if (!existsSync(CONFIG)) {
    fail("Wrangler config", `not found: ${CONFIG}`);
  } else {
    try {
      const dep = parseWranglerConfig(readFileSync(CONFIG, "utf8"));
      const missing = [
        !dep.db && "d1_databases",
        !dep.bucket && "r2_buckets",
        !dep.kvNamespace && "kv_namespaces",
        dep.mounts.length === 0 && "vars.SITE_MOUNTS",
      ].filter(Boolean);
      if (missing.length) fail("Wrangler config", `${CONFIG} missing: ${missing.join(", ")}`);
      else ok("Wrangler config", `db=${dep.db}, bucket=${dep.bucket}, mounts=${dep.mounts.join(",")}`);
      if (!origin && dep.canonicalOrigin) origin = dep.canonicalOrigin;
    } catch (e) {
      fail("Wrangler config", `unreadable: ${e.message}`);
    }
  }
}

if (origin) {
  try {
    const h = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(8000) });
    if (h.ok) {
      const r = await fetch(`${origin}/v1/registers`, { signal: AbortSignal.timeout(8000) });
      const regs = r.ok ? (await r.json()).registers?.length ?? 0 : -1;
      ok("Live origin", `${origin} healthy (${regs >= 0 ? `${regs} register(s)` : `registers HTTP ${r.status}`})`);
    } else {
      fail("Live origin", `${origin}/healthz returned HTTP ${h.status}`);
    }
  } catch (e) {
    fail("Live origin", `${origin} unreachable: ${e.message}`);
  }
}

console.log(`\ndoctor: ${fails} fail, ${warns} warning(s)`);
process.exit(fails ? 1 : 0);
