#!/usr/bin/env node
// Back up the register's D1 database, and prove the backup is restorable.
//
//   node scripts/d1-backup.mjs [--db glossarist] [--out backups] [--drill]
//
// 1. Export: `wrangler d1 export <db> --remote --output <file>` — the
//    production database is only ever READ.
// 2. Verify: the dump is restored into an in-memory SQLite and every table's
//    row count is compared with the live database (wrangler d1 execute
//    --json). A mismatch fails the run — a backup nobody restored is a hope.
// 3. --drill: the same dump is imported into a freshly created temporary D1
//    database, its counts are compared with production, and the temporary
//    database is deleted again (by its unique name, after the comparison).
//    Nothing shared is written to.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const DB = opt("db") ?? "glossarist";
const OUT = resolve(opt("out") ?? "backups");
const DRILL = args.includes("--drill");
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCOUNT) { console.error("CLOUDFLARE_ACCOUNT_ID required"); process.exit(1); }
if (!/^[a-z0-9-]+$/.test(DB)) { console.error("bad database name"); process.exit(1); }

const WRANGLER = existsSync(resolve("node_modules/.bin/wrangler")) ? resolve("node_modules/.bin/wrangler") : "npx";
const wr = (wranglerArgs, opts = {}) => execFileSync(WRANGLER, WRANGLER === "npx" ? ["wrangler", ...wranglerArgs] : wranglerArgs, {
  stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
  maxBuffer: 256 * 1024 * 1024,
});

const KEY_TABLES = ["registers", "concepts", "designations", "concept_sources", "items", "entity_names", "attestations", "verification_snapshots", "meta"];

// 1. Export
mkdirSync(OUT, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = join(OUT, `${DB}-${stamp}.sql`);
wr(["d1", "export", DB, "--remote", "--output", file], { quiet: true });
const bytes = statSync(file).size;
if (bytes === 0) { console.error("export is empty"); process.exit(1); }
console.log(`exported ${DB} → ${file} (${(bytes / 1024 / 1024).toFixed(2)} MB)`);

// 2. Restore into memory and count every table
const sql = readFileSync(file, "utf8");
const local = new DatabaseSync(":memory:");
local.exec("PRAGMA foreign_keys = OFF");
local.exec(sql);
const tables = local.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
const localCounts = Object.fromEntries(tables.map((t) => [t, local.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));

// Live counts. Only tables that exist live (the dump also carries SQLite
// internal/shadow tables), queried in small chunks; a table D1 refuses to
// count is named and skipped rather than failing the whole comparison.
function liveTableNames(db) {
  const r = wr(["d1", "execute", db, "--remote", "--json", "--command", "SELECT name FROM sqlite_master WHERE type = 'table'"], { quiet: true }).toString();
  return new Set(JSON.parse(r.slice(r.indexOf("["), r.lastIndexOf("]") + 1))[0].results.map((x) => x.name));
}
function countsFor(db, names) {
  const out = {};
  for (let i = 0; i < names.length; i += 6) {
    const chunk = names.slice(i, i + 6);
    const union = chunk.map((t) => `SELECT '${t}' AS tbl, COUNT(*) AS n FROM "${t}"`).join(" UNION ALL ");
    try {
      const r = wr(["d1", "execute", db, "--remote", "--json", "--command", union], { quiet: true }).toString();
      for (const row of JSON.parse(r.slice(r.indexOf("["), r.lastIndexOf("]") + 1))[0].results) out[row.tbl] = row.n;
    } catch {
      for (const t of chunk) {
        try {
          const r = wr(["d1", "execute", db, "--remote", "--json", "--command", `SELECT COUNT(*) AS n FROM "${t}"`], { quiet: true }).toString();
          out[t] = JSON.parse(r.slice(r.indexOf("["), r.lastIndexOf("]") + 1))[0].results[0].n;
        } catch { console.log(`  (skipped ${t}: the live database refuses to count it)`); }
      }
    }
  }
  return out;
}
const liveTables = liveTableNames(DB);
const comparable = tables.filter((t) => liveTables.has(t));
const skipped = tables.length - comparable.length;
const liveCounts = countsFor(DB, comparable);

let bad = 0;
for (const t of comparable) {
  const l = localCounts[t] ?? -1, v = liveCounts[t] ?? -1;
  const ok = l === v;
  if (!ok) bad++;
  if (ok && !KEY_TABLES.includes(t)) continue;
  console.log(`  ${ok ? "ok " : "MISMATCH"} ${t.padEnd(24)} backup ${String(l).padStart(8)}  live ${String(v).padStart(8)}`);
}
console.log(`tables compared: ${comparable.length} (${skipped} not present live), key tables: ${KEY_TABLES.length}, mismatches: ${bad}`);
if (bad) process.exit(1);

// 3. Optional cloud round trip: a temporary database, the dump, a comparison, deletion
if (DRILL) {
  const name = `${DB}-restore-drill-${stamp.slice(0, 16)}`.replace(/[^a-z0-9-]/g, "");
  const created = wr(["d1", "create", name], { quiet: true }).toString();
  console.log(`created temporary database ${name}`);
  try {
    wr(["d1", "execute", name, "--remote", "--file", file], { quiet: true });
    const drillCounts = countsFor(name, comparable.filter((t) => KEY_TABLES.includes(t)));
    let drillBad = 0;
    for (const t of KEY_TABLES) {
      const ok = drillCounts[t] === liveCounts[t];
      if (!ok) { drillBad++; console.log(`  MISMATCH ${t}: drill ${drillCounts[t]} live ${liveCounts[t]}`); }
    }
    console.log(`restore drill: ${drillBad ? "FAILED" : "ok"} (${KEY_TABLES.length} key tables compared with production)${created ? "" : ""}`);
    if (drillBad) process.exitCode = 1;
  } finally {
    wr(["d1", "delete", name, "--skip-confirmation"], { quiet: true });
    console.log(`deleted temporary database ${name}`);
  }
}
