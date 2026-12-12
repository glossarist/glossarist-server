#!/usr/bin/env node
// Upload a locally built site tree to builds/<id>/site/<mount>/ through the
// worker's batched /admin/upload route. Unlike copy-site-mount (an explicit
// key list, which leaves SPA chunks and data files behind), this walks the
// whole directory: assets, data, everything the site needs to run.
//
//   node scripts/upload-site-mount.mjs --dir <dist> --build <id> --mount <segment>
//        --via http://localhost:8787 [--upload-token <t>]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const DIR = opt("dir"), BUILD = opt("build"), MOUNT = opt("mount"), VIA = (opt("via") ?? "").replace(/\/$/, "");
if (!DIR || !BUILD || !MOUNT || !VIA) {
  console.error("usage: node scripts/upload-site-mount.mjs --dir <dist> --build <id> --mount <segment> --via <worker base> [--upload-token <t>]");
  process.exit(2);
}
for (const [label, value] of [["build", BUILD], ["mount", MOUNT]]) {
  if (!/^[a-z0-9-]+$/.test(value)) { console.error(`bad ${label} id: ${value}`); process.exit(2); }
}

let token = opt("upload-token") ?? process.env.ADMIN_TOKEN;
if (!token) {
  try { token = readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="))?.split("=")[1]?.trim().replace(/^"|"$/g, ""); } catch { /* checked below */ }
}
if (!token) { console.error("--upload-token, ADMIN_TOKEN in the environment, or ADMIN_TOKEN in .dev.vars required"); process.exit(2); }

const keys = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path);
    else if (st.isFile()) keys.push([`builds/${BUILD}/site/${MOUNT}/${relative(DIR, path).split("\\").join("/")}`, path]);
  }
})(DIR);
console.log(`${keys.length} objects from ${DIR} → builds/${BUILD}/site/${MOUNT}/`);

const BATCH_BYTES = 6 * 1024 * 1024, BATCH_ENTRIES = 500, IN_FLIGHT = 4;
const batches = [];
let cur = [], curBytes = 0;
for (const [key, path] of keys) {
  const approx = statSync(path).size * 1.34 + key.length + 24;
  if (cur.length && (curBytes + approx > BATCH_BYTES || cur.length >= BATCH_ENTRIES)) { batches.push(cur); cur = []; curBytes = 0; }
  cur.push([key, path]); curBytes += approx;
}
if (cur.length) batches.push(cur);

let next = 0, done = 0, bytes = 0;
const failed = [];
async function worker() {
  while (next < batches.length) {
    const batch = batches[next++];
    for (let attempt = 1; ; attempt++) {
      try {
        const body = batch.map(([key, path]) => JSON.stringify({ key, b64: readFileSync(path).toString("base64") })).join("\n");
        const res = await fetch(`${VIA}/admin/upload`, { method: "POST", headers: { "content-type": "application/x-ndjson", authorization: `Bearer ${token}` }, body });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
        const r = await res.json();
        done += r.uploaded; bytes += r.bytes;
        if (done % 2000 < batch.length) console.log(`uploads: ~${done}/${keys.length}`);
        break;
      } catch (e) {
        if (attempt >= 3) { failed.push(`${batch[0][0]}…: ${String(e?.message ?? e).slice(0, 160)}`); break; }
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
}
await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
console.log(failed.length ? `FAILED ${failed.length}: ${failed.slice(0, 3).join(" | ")}` : `upload complete: ${done} objects, ${Math.round(bytes / 1024 / 1024)} MB`);
process.exit(failed.length ? 1 : 0);
