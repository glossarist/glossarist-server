#!/usr/bin/env node
// #113 item 3 — additive D1 migration: designations.designation_norm + backfill.
//
// The column is additive, so this runs safely BEFORE the code that reads it
// deploys (old worker ignores the column; new worker needs it to exist).
// Idempotent: re-running adds nothing and backfills nothing.
//
//   1. ALTER TABLE designations ADD COLUMN designation_norm TEXT  (skipped when present)
//   2. backfill pass: fetch rows WHERE designation_norm IS NULL, fold each
//      designation with the SHARED normalizer (src/normalize-designation.ts —
//      byte-identical to what the ingest writes and what the query side folds),
//      UPDATE in batches of 500 per wrangler invocation
//   3. verify: count(designation_norm IS NULL) over foldable rows → 0
//
// Usage: CLOUDFLARE_ACCOUNT_ID=... node scripts/migrate-designation-norm.mjs
//        [--db <name>]   (default: production "glossarist" AND staging "glossarist-staging")
//        [--local]       rehearse/repair a local dev database instead of --remote
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { normalizeDesignation } from "../src/normalize-designation.ts";

const args = process.argv.slice(2);
const DBS = args.includes("--db") ? [args[args.indexOf("--db") + 1]] : ["glossarist", "glossarist-staging"];
const LOCAL = args.includes("--local");
const BATCH = 500; // statements per wrangler invocation
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCOUNT && !LOCAL) { console.error("CLOUDFLARE_ACCOUNT_ID required (or pass --local)"); process.exit(1); }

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
  const f = resolve("artifacts/migrate-norm-batch.sql");
  mkdirSync(resolve("artifacts"), { recursive: true });
  writeFileSync(f, statements.join("\n"));
  try { wr(db, ["--file", f]); } finally { rmSync(f, { force: true }); }
}

const q = (v) => `'${String(v).replace(/'/g, "''")}'`;

for (const db of DBS) {
  console.log(`→ ${db}`);

  // 1. additive column (idempotent skip)
  const cols = query(db, "PRAGMA table_info(designations)");
  if (!cols.some((c) => c.name === "designation_norm")) {
    execute(db, ["ALTER TABLE designations ADD COLUMN designation_norm TEXT;"]);
    console.log("  column added: designation_norm TEXT");
  } else {
    console.log("  column already present — skipping ALTER");
  }

  // 2. backfill in batches; each batch updates exactly the rows it read, so
  //    progress is guaranteed and an interrupted run resumes cleanly
  let backfilled = 0, batches = 0;
  for (;;) {
    const rows = query(
      db,
      `SELECT register, uuid, lang, designation FROM designations WHERE designation_norm IS NULL AND designation IS NOT NULL LIMIT ${BATCH}`,
    );
    if (rows.length === 0) break;
    execute(db, rows.map((r) =>
      `UPDATE designations SET designation_norm = ${q(normalizeDesignation(String(r.designation)))} WHERE register = ${q(r.register)} AND uuid = ${q(r.uuid)} AND lang = ${q(r.lang)};`,
    ));
    backfilled += rows.length;
    batches++;
    console.log(`  backfilled ${backfilled} rows (batch ${batches})`);
    if (batches > 10000) throw new Error(`backfill not converging on ${db} — aborting`);
  }

  // 3. verify: every foldable row carries its norm; NULL designations (none are
  //    written by the ingest, but honesty over silence) are counted, not hidden
  const remaining = query(db, "SELECT COUNT(*) AS n FROM designations WHERE designation_norm IS NULL AND designation IS NOT NULL")[0].n;
  const total = query(db, "SELECT COUNT(*) AS n FROM designations")[0].n;
  const nullDesignations = query(db, "SELECT COUNT(*) AS n FROM designations WHERE designation IS NULL")[0].n;
  if (remaining !== 0) { console.error(`  VERIFY FAILED on ${db}: ${remaining} rows still unmigrated`); process.exit(1); }
  console.log(`  verified: ${total} rows total, ${backfilled} backfilled${nullDesignations ? `, ${nullDesignations} NULL-designation rows left (nothing to fold)` : ""}`);
}

console.log(`migration complete: ${DBS.join(", ")}`);
