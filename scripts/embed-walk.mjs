#!/usr/bin/env node
// Resume the semantic index walk against a running worker (local dev with
// remote bindings, or production with the admin token):
//   wrangler dev --remote            # in one terminal (local .dev.vars token)
//   node scripts/embed-walk.mjs --base http://localhost:8787 --from 15162
// Each call embeds one batch (64 designations) and returns the next cursor;
// the loop stops when the worker reports done. Progress every 50 batches.
// Vectors upsert under deterministic ids (register:uuid:lang), so a rerun
// over an already-embedded range is idempotent.
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = (opt("base") ?? "http://localhost:8787").replace(/\/$/, "");
const FROM = Number(opt("from") ?? 0);
const MAX = Number(opt("max") ?? 2000); // safety stop on batches
let token = opt("token") ?? process.env.ADMIN_TOKEN;
if (!token) {
  try {
    const line = readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="));
    token = line?.split("=")[1]?.trim().replace(/^"|"$/g, "");
  } catch { /* fallthrough */ }
}
if (!token) { console.error("no token: --token, ADMIN_TOKEN in the environment, or ADMIN_TOKEN in .dev.vars"); process.exit(1); }

let cursor = FROM;
for (let i = 0; i < MAX; i++) {
  const res = await fetch(`${BASE}/admin/embed?cursor=${cursor}`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status !== 200) { console.error(`HTTP ${res.status} at cursor ${cursor}: ${await res.text()}`); process.exit(2); }
  const body = await res.json();
  if (body.done) { console.log(`DONE at cursor ${cursor}`); process.exit(0); }
  cursor = body.next;
  if (i % 50 === 49) console.log(`embedded through cursor ${cursor}`);
}
console.log(`safety stop after ${MAX} batches at cursor ${cursor} — rerun with --from ${cursor}`);
