#!/usr/bin/env node
// Remove exact-duplicate projection rows left by pre-key ingests, then the
// unique indexes in schema.sql can be applied. Every table here is a
// machine-generated projection of the datasets (regenerable by the ingest);
// nothing is source data.
//
//   node scripts/dedupe-projections.mjs --db glossarist [--staging-too] [--push]
//
// Without --push: counts only. With --push, per database:
//   1. verify every duplicate group is an exact copy (refuses otherwise);
//   2. DELETE all but the latest row (MAX(rowid)) per key;
//   3. verify post-counts equal the pre-computed distinct counts, else exit 1.
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const PUSH = args.includes("--push");
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const DATABASES = opt("db") ? [opt("db")] : ["glossarist"];
if (args.includes("--staging-too")) DATABASES.push("glossarist-staging");
if (PUSH && !ACCOUNT) { console.error("CLOUDFLARE_ACCOUNT_ID required for --push"); process.exit(1); }
for (const db of DATABASES) if (!/^[a-z][a-z0-9-]*$/.test(db)) { console.error(`bad db name: ${db}`); process.exit(1); }

// [table, GROUP BY key columns, the same key as one NULL-safe expression
//  (SQLite has no multi-argument COUNT(DISTINCT …)), the row's non-key
//  columns as one expression — members of a group must be exact copies]
const TABLES = [
  ["designations", "register, uuid, lang", "register||'|'||uuid||'|'||COALESCE(lang,'')", "COALESCE(designation,'§')||'|'||COALESCE(normative_status,'§')||'|'||COALESCE(designation_norm,'§')"],
  ["relations", "register, subject, predicate, object", "register||'|'||subject||'|'||predicate||'|'||object", "'identical'"],
  ["lineage", "register, from_uuid, to_uuid, kind", "register||'|'||from_uuid||'|'||to_uuid||'|'||COALESCE(kind,'')", "COALESCE(note,'§')"],
  ["concept_sources", "register, uuid, urn, COALESCE(clause,''), COALESCE(kind,'')", "register||'|'||uuid||'|'||urn||'|'||COALESCE(clause,'')||'|'||COALESCE(kind,'')", "'identical'"],
  ["sources", "register, urn", "register||'|'||urn", "COALESCE(record,'§')"],
];

const d1 = (db, sql) => {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", db, "--remote", "--json", "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
  const m = out.match(/\[\s*\{[\s\S]*\}\s*\]/);
  return JSON.parse(m[0])[0].results;
};

for (const db of DATABASES) {
  console.log(`== ${db}${PUSH ? "" : " (dry run)"}`);
  let failed = false;
  for (const [table, key, keyExpr, cols] of TABLES) {
    const [pre] = d1(db, `SELECT COUNT(*) AS total, (SELECT COUNT(*) FROM (SELECT DISTINCT ${keyExpr} FROM ${table})) AS dist FROM ${table}`);
    const [hetero] = d1(db, `SELECT COUNT(*) AS n FROM (SELECT ${key} FROM ${table} GROUP BY ${key} HAVING COUNT(DISTINCT ${cols}) > 1)`);
    console.log(`  ${table}: ${pre.total} rows, ${pre.dist} distinct → ${pre.total - pre.dist} redundant; heterogeneous groups: ${hetero.n}`);
    if (hetero.n !== 0) { console.error(`  REFUSING ${table}: ${hetero.n} groups are not exact copies`); failed = true; }
    if (!PUSH || failed) continue;
    d1(db, `DELETE FROM ${table} WHERE rowid NOT IN (SELECT MAX(rowid) FROM ${table} GROUP BY ${key})`);
    const [post] = d1(db, `SELECT COUNT(*) AS n FROM ${table}`);
    if (post.n !== pre.dist) { console.error(`  ${table}: post-count ${post.n} != expected ${pre.dist}`); failed = true; }
    else console.log(`  ${table}: deduped → ${post.n} rows (verified)`);
  }
  if (failed) process.exit(1);
}
