#!/usr/bin/env node
// One-command local sandbox — ZERO Cloudflare account, ZERO login, ZERO secrets.
// Boots a complete local glossarist-server (front door, browser mount, REST API,
// interactive /docs explorer, SPARQL, MCP, DCAT, PROV, bundled GLOSS ontologies)
// over any built concept-browser `dist/` directory.
//
//   node scripts/try-local.mjs <client-dist> [--mount vocab] [--port 8787] [--check]
//
// Pass --check to run the deployment-agnostic golden suite against the local
// server and exit (great for CI or verifying a fresh dataset before deploying).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const VALUED = new Set(["site", "mount", "port"]);
const positional = args.find((a, i) => !a.startsWith("--") && !(i > 0 && VALUED.has(args[i - 1].slice(2))));
const SITE = resolve(opt("site") ?? positional ?? "");
const PORT = Number(opt("port") ?? 8787);
const CHECK = args.includes("--check");

if (!positional && !opt("site")) {
  console.error("usage: node scripts/try-local.mjs <client-dist> [--mount vocab] [--port 8787] [--check]");
  process.exit(2);
}
if (!existsSync(SITE) || !existsSync(join(SITE, "data"))) {
  console.error(`expected a built concept-browser dist/ containing data/: ${SITE}`);
  process.exit(2);
}

// Derive mount segment from --mount, else site-config.json basePath, else "vocab".
let mount = opt("mount");
if (!mount && existsSync(join(SITE, "site-config.json"))) {
  try {
    const sc = JSON.parse(readFileSync(join(SITE, "site-config.json"), "utf8"));
    const raw = sc.basePath ?? sc.branding?.basePath ?? "";
    const seg = String(raw).replace(/^\/+|\/+$/g, "");
    if (seg && /^[a-z0-9-]+$/.test(seg)) mount = seg;
  } catch { /* fallback below */ }
}
mount = (mount ?? "vocab").replace(/^\/+|\/+$/g, "");
const BUILD_ID = "local-v1";
const WORK_DIR = resolve(ROOT, ".wrangler-local");
const PERSIST = join(WORK_DIR, "persist");
const CFG_PATH = join(WORK_DIR, "wrangler.local.jsonc");
const ORIGIN = `http://127.0.0.1:${PORT}`;
const WRANGLER = existsSync(resolve(ROOT, "node_modules/.bin/wrangler"))
  ? resolve(ROOT, "node_modules/.bin/wrangler")
  : "npx";
const wrArgs = (a) => (WRANGLER === "npx" ? ["wrangler", ...a] : a);

rmSync(PERSIST, { recursive: true, force: true });
mkdirSync(PERSIST, { recursive: true });

const cfg = {
  name: "glossarist-local",
  main: resolve(ROOT, "src/index.ts"),
  compatibility_date: "2026-11-01",
  compatibility_flags: ["webcrypto_modern_algorithms"],
  assets: { directory: resolve(ROOT, "public"), binding: "ASSETS" },
  d1_databases: [{ binding: "DB", database_name: "glossarist-local", database_id: "00000000-0000-0000-0000-000000000000" }],
  r2_buckets: [{ binding: "ARTIFACTS", bucket_name: "glossarist-local-artifacts" }],
  kv_namespaces: [{ binding: "VERSIONS", id: "00000000000000000000000000000000" }],
  durable_objects: { bindings: [{ name: "REVIEW_QUEUE", class_name: "ReviewQueueDurableObject" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["ReviewQueueDurableObject"] }],
  send_email: [{ name: "EMAIL" }],
  vars: { SITE_MOUNTS: mount, BROWSER_MOUNT: mount, CANONICAL_ORIGIN: ORIGIN },
};
writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2) + "\n");

console.log(`— Initializing local D1 + KV (mount /${mount}, port ${PORT})`);
execFileSync(WRANGLER, wrArgs(["d1", "execute", "glossarist-local", "--local", "--persist-to", PERSIST, "-c", CFG_PATH, "-y", "--file", resolve(ROOT, "schema.sql")]), { stdio: "ignore", cwd: ROOT });
execFileSync(process.execPath, [resolve(ROOT, "scripts/ingest.mjs"), "--site", SITE, "--local", "--push", "--config", CFG_PATH, "--persist-to", PERSIST, "--build-id", BUILD_ID], { stdio: "inherit", cwd: ROOT });
execFileSync(WRANGLER, wrArgs(["d1", "execute", "glossarist-local", "--local", "--persist-to", PERSIST, "-c", CFG_PATH, "-y", "--command", `INSERT OR REPLACE INTO meta(key, value) VALUES ('build_id', '${BUILD_ID}');`]), { stdio: "ignore", cwd: ROOT });
execFileSync(WRANGLER, wrArgs(["kv", "key", "put", "build_id", BUILD_ID, "--binding", "VERSIONS", "--local", "--persist-to", PERSIST, "-c", CFG_PATH]), { stdio: "ignore", cwd: ROOT });

// Start local wrangler dev with an ephemeral in-memory admin token so R2 files
// upload in batched HTTP calls (~1s instead of one wrangler spawn per file).
const token = randomBytes(24).toString("hex");
console.log(`— Starting local worker on ${ORIGIN}`);
const dev = spawn(WRANGLER, wrArgs(["dev", "--local", "--persist-to", PERSIST, "--port", String(PORT), "--ip", "127.0.0.1", "--var", `ADMIN_TOKEN:${token}`, "-c", CFG_PATH]), {
  cwd: ROOT,
  stdio: ["ignore", "pipe", "pipe"],
});

const stopDev = () => { try { dev.kill("SIGTERM"); } catch { /* already gone */ } };
process.on("SIGINT", () => { stopDev(); process.exit(0); });
process.on("SIGTERM", () => { stopDev(); process.exit(0); });

let ready = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`${ORIGIN}/healthz`);
    if (r.ok) { ready = true; break; }
  } catch { /* booting */ }
  await sleep(500);
}
if (!ready) {
  stopDev();
  console.error("local wrangler dev did not become ready within 30s");
  process.exit(1);
}

// Collect site files + register aggregates + bundled GLOSS ontologies for R2.
const objects = [];
const walk = (dir, prefix) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, `${prefix}/${e.name}`);
    else if (e.isFile()) objects.push([`${prefix}/${e.name}`, p]);
  }
};
walk(SITE, `builds/${BUILD_ID}/site/${mount}`);

const dataDir = join(SITE, "data");
for (const reg of readdirSync(dataDir)) {
  const rd = join(dataDir, reg);
  if (!statSync(rd).isDirectory() || !existsSync(join(rd, "manifest.json"))) continue;
  for (const f of [`${reg}.jsonld`, `${reg}.csv`, `${reg}.ttl`, "manifest.json", "bibliography.json", "index.json", "index-meta.json", "standards.json", "graph-nodes.json", "edges.json"]) {
    const p = join(rd, f);
    if (existsSync(p)) objects.push([`builds/${BUILD_ID}/${reg}/${f}`, p]);
  }
  if (existsSync(join(rd, "chunks"))) {
    for (const f of readdirSync(join(rd, "chunks"))) objects.push([`builds/${BUILD_ID}/${reg}/chunks/${f}`, join(rd, "chunks", f)]);
  }
}
const ontDir = resolve(ROOT, "ontologies");
if (existsSync(ontDir)) {
  for (const f of readdirSync(ontDir).filter((n) => n.endsWith(".ttl") || n.endsWith(".jsonld"))) {
    objects.push([`builds/${BUILD_ID}/ontologies/${f}`, join(ontDir, f)]);
  }
}

console.log(`— Uploading ${objects.length} objects to local R2`);
const BATCH_BYTES = 4 * 1024 * 1024, BATCH_ENTRIES = 250;
let cur = [], curBytes = 0;
const batches = [];
for (const [key, file] of objects) {
  const approx = statSync(file).size * 1.34 + key.length + 24;
  if (cur.length && (curBytes + approx > BATCH_BYTES || cur.length >= BATCH_ENTRIES)) { batches.push(cur); cur = []; curBytes = 0; }
  cur.push([key, file]); curBytes += approx;
}
if (cur.length) batches.push(cur);

for (const batch of batches) {
  const body = batch.map(([key, file]) => JSON.stringify({ key, b64: readFileSync(file).toString("base64") })).join("\n");
  const res = await fetch(`${ORIGIN}/admin/upload`, {
    method: "POST",
    headers: { "content-type": "application/x-ndjson", authorization: `Bearer ${token}` },
    body,
  });
  if (!res.ok) {
    stopDev();
    console.error(`local R2 upload failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    process.exit(1);
  }
}

console.log(`
Local glossarist-server is ready (zero Cloudflare account required):
  Front door:       ${ORIGIN}/
  Concept browser:  ${ORIGIN}/${mount}/
  API Explorer:     ${ORIGIN}/docs
  REST registers:   ${ORIGIN}/v1/registers
  SPARQL endpoint:  ${ORIGIN}/sparql
  MCP endpoint:     ${ORIGIN}/mcp
  DCAT / PROV:      ${ORIGIN}/dcat · ${ORIGIN}/prov
  Ontologies:       ${ORIGIN}/ontologies
  Conformance:      ${ORIGIN}/conformance
`);

if (CHECK) {
  const g = spawnSync(process.execPath, [resolve(ROOT, "scripts/golden.mjs"), ORIGIN, "--mount", mount, "--suite", "core"], { stdio: "inherit", cwd: ROOT });
  stopDev();
  process.exit(g.status ?? 1);
}

console.log("Press Ctrl-C to stop.");
dev.stdout.on("data", (d) => process.stdout.write(d));
dev.stderr.on("data", (d) => process.stderr.write(d));
dev.on("exit", (code) => process.exit(code ?? 0));
