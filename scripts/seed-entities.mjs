#!/usr/bin/env node
// Seed recognized entities (#48, design note §2) from the registers' OWN
// published procedure configurations: every role holder a register's workflow
// config names becomes a `recognized-entity` item. Nothing is invented — the
// name and the roles are read from GET /v1/registers/{id}/workflow.
//
//   node scripts/seed-entities.mjs --via http://localhost:8787 [--register id]...
//                                   [--push] [--enable] [--issue]
// Without --push: lists what would be written. With --push: writes items +
// entity_names into the production D1 (wrangler), enables the class with
// --enable, and with --issue asks the worker (admin token from .dev.vars) to
// issue each entity's recognition credential.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { naturalSortKey } from "../src/natural-sort.ts";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const PUSH = args.includes("--push");
const ENABLE = args.includes("--enable");
const ISSUE = args.includes("--issue");
const VIA = (opt("via") ?? "").replace(/\/$/, "");
if (!VIA) { console.error("--via <worker url> is required"); process.exit(2); }
const ONLY = opt("register") ? opt("register").split(",") : null;
const DB = opt("db") ?? "glossarist";
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (PUSH && !ACCOUNT) { console.error("CLOUDFLARE_ACCOUNT_ID required for --push"); process.exit(1); }

let token;
try { token = readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="))?.split("=")[1]?.trim().replace(/^"|"$/g, ""); } catch { /* none */ }
if (ISSUE && !token && !opt("token")) { console.error("--issue needs the admin token (--token or ADMIN_TOKEN in .dev.vars)"); process.exit(1); }

const api = async (path, init) => {
  const res = await fetch(`${VIA}${path}`, init);
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return res.json();
};

const { registers } = await api("/v1/registers");
const sql = (v) => (v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);
const statements = [];
let entityCount = 0;
const seeded = [];
for (const r of registers) {
  if (ONLY && !ONLY.includes(r.id)) continue;
  let spec;
  try { spec = await api(`/v1/registers/${r.id}/workflow`); } catch { continue; }
  const roles = spec?.workflow?.rolesAndResponsibilities ?? spec?.rolesAndResponsibilities;
  if (!roles || Object.keys(roles).length === 0) continue;
  const byName = new Map();
  for (const [role, holder] of Object.entries(roles)) {
    const name = String(holder?.name ?? "").trim();
    if (!name) continue;
    const uuid = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    if (!uuid) continue;
    const e = byName.get(uuid) ?? { uuid, name, kind: /member|public|user/i.test(name) ? "role-class" : "organization", roles: [] };
    e.roles.push(role);
    byName.set(uuid, e);
  }
  for (const e of byName.values()) {
    entityCount++;
    seeded.push(`${r.id}/${e.uuid} (${e.kind}; roles: ${e.roles.join(", ")})`);
    statements.push(`INSERT OR REPLACE INTO items(register, uuid, class, identifier, status, valid_from, valid_to, uuid_sort) VALUES (${sql(r.id)}, ${sql(e.uuid)}, 'recognized-entity', ${sql(e.name)}, 'recognized', NULL, NULL, ${sql(naturalSortKey(String(e.uuid)))});`);
    statements.push(`INSERT OR REPLACE INTO entity_names(register, uuid, name, kind, identifier, country) VALUES (${sql(r.id)}, ${sql(e.uuid)}, ${sql(e.name)}, ${sql(e.kind)}, NULL, NULL);`);
    e.register = r.id;
  }
}
console.log(`recognized entities from ${ONLY ? ONLY.length : registers.length} register(s): ${entityCount}`);
for (const line of seeded) console.log(`  ${line}`);
if (!PUSH) { console.log("dry run (pass --push to write)"); process.exit(0); }

if (ENABLE) statements.push(`UPDATE item_classes SET enabled = 1 WHERE id = 'recognized-entity';`);
const BATCH = 200;
for (let i = 0; i < statements.length; i += BATCH) {
  execFileSync("npx", ["wrangler", "d1", "execute", DB, "--remote", "-y", "--command", statements.slice(i, i + BATCH).join("\n")], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
}
console.log(`wrote ${statements.length} statements to ${DB}${ENABLE ? " and enabled the class" : ""}`);

if (ISSUE) {
  const t = opt("token") ?? token;
  let ok = 0, failed = 0;
  for (const line of seeded) {
    const [register, rest] = line.split("/");
    const uuid = rest.split(" ")[0];
    try {
      const out = await api(`/v1/registers/${register}/credentials/entity`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t}` }, body: JSON.stringify({ uuid }) });
      if (out.verification?.valid) { ok++; console.log(`  issued + verified: ${register}/${uuid}`); } else { failed++; console.log(`  issued but NOT valid: ${register}/${uuid} — ${out.verification?.reason}`); }
    } catch (e) { failed++; console.log(`  failed: ${register}/${uuid} — ${String(e.message).slice(0, 140)}`); }
  }
  console.log(`credentials: ${ok} issued and verified, ${failed} failed`);
}
