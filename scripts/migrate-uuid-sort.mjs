#!/usr/bin/env node
// #12 item 6 — additive D1 migration: concepts.uuid_sort + items.uuid_sort + backfill.
//
// The columns are additive, so this runs safely BEFORE the code that reads them
// deploys (old worker ignores the column; new worker needs it to exist).
// Idempotent: re-running adds nothing and backfills nothing.
//
//   1. ALTER TABLE {concepts,items} ADD COLUMN uuid_sort TEXT  (skipped when present)
//   2. backfill pass: fetch rows WHERE uuid_sort IS NULL, compute the key with
//      the SHARED natural sort key (src/natural-sort.ts — byte-identical to
//      what the ingest writes and what the listings ORDER BY), UPDATE in
//      batches of 500 per wrangler invocation
//   3. verify: count(uuid_sort IS NULL) → 0
//
// Usage: CLOUDFLARE_ACCOUNT_ID=... node scripts/migrate-uuid-sort.mjs
//        [--db <name>]   (default: production "glossarist" AND staging "glossarist-staging")
//        [--local]       rehearse/repair a local dev database instead of --remote
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { naturalSortKey } from "../src/natural-sort.ts";

const args = process.argv.slice(2);
const DBS = args.includes("--db") ? [args[args.indexOf("--db") + 1]] : ["glossarist", "glossarist-staging"];
const LOCAL = args.includes("--local");
const BATCH = 500; // statements per wrangler invocation
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCOUNT && !LOCAL) { console.error("CLOUDFLARE_ACCOUNT_ID required (or pass --local)"); process.exit(1); }

const TABLES = [
  { table: "concepts", key: ["register", "uuid"] },
  { table: "items", key: ["register", "uuid", "class"] },
];

// local binary, not npx: matches ingest.mjs (concurrent npx invocations race on the npm cache)
const WRANGLER_BIN = resolve("node_modules/.bin/wrangler");
const wr = (db, extra) =>
  execFileSync(WRANGLER_BIN, ["d1", "execute", db, LOCAL ? "--local" : "--remote", "-y", ...extra], {
    encoding: "utf8",
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
    shell: process.platform === "win32",
  });

/** Run a read via --command --json; returns the first statement's results. */
function query(db, sql) {
  const out = wr(db, ["--json", "--command", sql]);
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  const first = parsed[0];
  if (!first?.success) throw new Error(`d1 query failed on ${db}: ${out.slice(0, 500)}`);
  return first.results;
}

/** Run write statements via a temp --file (multiple statements per invocation). */
function execute(db, statements) {
  const f = resolve("artifacts/migrate-uuid-sort-batch.sql");
  mkdirSync(resolve("artifacts"), { recursive: true });
  writeFileSync(f, statements.join("\n"));
  try { wr(db, ["--file", f]); } finally { rmSync(f, { force: true }); }
}

const q = (v) => `'${String(v).replace(/'/g, "''")}'`;

for (const db of DBS) {
  console.log(`→ ${db}`);
  for (const { table, key } of TABLES) {
    // 1. additive column (idempotent skip)
    const cols = query(db, `PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === "uuid_sort")) {
      execute(db, [`ALTER TABLE ${table} ADD COLUMN uuid_sort TEXT;`]);
      console.log(`  ${table}: column added uuid_sort TEXT`);
    } else {
      console.log(`  ${table}: column already present — skipping ALTER`);
    }

    // 2. backfill in batches; each batch updates exactly the rows it read, so
    //    progress is guaranteed and an interrupted run resumes cleanly
    let backfilled = 0, batches = 0;
    for (;;) {
      const rows = query(
        db,
        `SELECT ${key.join(", ")} FROM ${table} WHERE uuid_sort IS NULL AND uuid IS NOT NULL LIMIT ${BATCH}`,
      );
      if (rows.length === 0) break;
      execute(db, rows.map((r) =>
        `UPDATE ${table} SET uuid_sort = ${q(naturalSortKey(String(r.uuid)))} WHERE ${key.map((k) => `${k} = ${q(r[k])}`).join(" AND ")};`,
      ));
      backfilled += rows.length;
      batches++;
      console.log(`  ${table}: backfilled ${backfilled} rows (batch ${batches})`);
      if (batches > 10000) throw new Error(`backfill not converging on ${db}/${table} — aborting`);
    }

    // 3. verify: every row with a uuid carries its sort key
    const remaining = query(db, `SELECT COUNT(*) AS n FROM ${table} WHERE uuid_sort IS NULL AND uuid IS NOT NULL`)[0].n;
    const total = query(db, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;
    if (remaining !== 0) { console.error(`  VERIFY FAILED on ${db}/${table}: ${remaining} rows still unmigrated`); process.exit(1); }
    console.log(`  ${table}: verified ${total} rows total, ${backfilled} backfilled`);
  }
}

console.log(`migration complete: ${DBS.join(", ")}`);
