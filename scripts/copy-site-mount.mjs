#!/usr/bin/env node
// Copy one site mount's objects from one R2 build to another, through the
// worker's batched upload route (the bucket has no object listing via
// wrangler, so the key set is explicit: a landing's index, its referenced
// assets, and the usual SPA files). Reads with wrangler, writes via the
// binding — nothing is deleted or overwritten in the source build.
// The bucket and account come from the deployment's wrangler config
// (--config, default wrangler.jsonc) — nothing deployment-specific is
// hardcoded here.
//   node scripts/copy-site-mount.mjs --from b2026-11-27-v1 --to b2026-12-03-v2 \
//        --mount cie --keys site/cie/index.html,... --via http://localhost:8787
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseWranglerConfig } from "./lib/deployment-config.mjs";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const FROM = opt("from"), TO = opt("to"), MOUNT = opt("mount"), VIA = opt("via")?.replace(/\/$/, "");
if (!FROM || !TO || !MOUNT || !VIA) { console.error("usage: --from <build> --to <build> --mount <segment> --via <worker base> [--keys a,b,c] [--config wrangler.<name>.jsonc] [--upload-token <t>]"); process.exit(2); }
for (const b of [FROM, TO]) if (!/^[a-z0-9-]+$/.test(b)) { console.error(`bad build id: ${b}`); process.exit(2); }
if (!/^[a-z0-9-]+$/.test(MOUNT)) { console.error(`bad mount: ${MOUNT}`); process.exit(2); }
const CONFIG_PATH = resolve(opt("config") ?? "wrangler.jsonc");
if (!existsSync(CONFIG_PATH)) { console.error(`deployment config not found: ${CONFIG_PATH} — pass --config <wrangler.<name>.jsonc>`); process.exit(2); }
const DEP = parseWranglerConfig(readFileSync(CONFIG_PATH, "utf8"));
if (!DEP.bucket) { console.error(`no r2_buckets entry in ${CONFIG_PATH}`); process.exit(2); }
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCOUNT) { console.error("CLOUDFLARE_ACCOUNT_ID required"); process.exit(2); }

const DEFAULT_KEYS = ["index.html", "404.html", "robots.txt", "site.webmanifest", "favicon.svg", "favicon.ico", "favicon-96x96.png", "apple-touch-icon.png", "apple-touch-icon-512x512.png"];
const keys = (opt("keys") ? opt("keys").split(",") : DEFAULT_KEYS).map((k) => k.replace(/^\/+/, ""));

const tmp = resolve("artifacts/copy-site-mount");
const lines = [];
const copied = [], missing = [];
for (const key of keys) {
  const src = `builds/${FROM}/site/${MOUNT}/${key}`;
  const dst = `builds/${TO}/site/${MOUNT}/${key}`;
  const file = resolve(tmp, key.replace(/\//g, "__"));
  try {
    execFileSync(resolve("node_modules/.bin/wrangler"), ["r2", "object", "get", `${DEP.bucket}/${src}`, "--file", file, "--remote", ...(opt("config") ? ["-c", opt("config")] : [])], { stdio: "ignore", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    const bytes = readFileSync(file);
    if (bytes.length === 0) { missing.push(key); continue; }
    lines.push(JSON.stringify({ key: dst, b64: bytes.toString("base64") }));
    copied.push(`${key} (${bytes.length} B)`);
  } catch {
    missing.push(key);
  }
}
rmSync(tmp, { recursive: true, force: true });
if (lines.length === 0) { console.error("nothing to copy"); process.exit(1); }

let token = opt("upload-token")
  ?? process.env.ADMIN_TOKEN;
if (!token) {
  try { token = readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="))?.split("=")[1]?.trim().replace(/^"|"$/g, ""); } catch { /* checked below */ }
}
if (!token) { console.error("--upload-token, ADMIN_TOKEN in the environment, or ADMIN_TOKEN in .dev.vars required"); process.exit(2); }
const res = await fetch(`${VIA}/admin/upload`, { method: "POST", headers: { "content-type": "application/x-ndjson", authorization: `Bearer ${token}` }, body: lines.join("\n") });
if (!res.ok) { console.error(`upload failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`); process.exit(1); }
console.log(`copied ${copied.length} objects ${FROM} → ${TO} under site/${MOUNT}/: ${copied.join(", ")}`);
if (missing.length) console.log(`not present in source (skipped): ${missing.join(", ")}`);
