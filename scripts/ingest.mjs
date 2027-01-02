#!/usr/bin/env node
// Ingest a concept-browser build → R2 (aggregates + site, versioned) + D1 (index).
// Usage: node scripts/ingest.mjs --site <dist> [--data <dist/data>] [--ontologies <dir>]
//        [--build-id <id>] [--push] [--mount <segment>] [--config wrangler.<name>.jsonc]
//        [--db <d1-name>] [--no-r2] [--no-switch] [--no-ontologies] [--r2-via <worker base url> [--upload-token <t>]]
//        [--local] [--class <id>] [--enable-class <id>]
// Without --push: dry run (counts only). R2/D1 writes go through wrangler.
import { readFileSync, existsSync, readdirSync, statSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, basename, resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalizeDesignation } from "../src/normalize-designation.ts";
import { naturalSortKey } from "../src/natural-sort.ts";
import { isSupportedArtifactSchemaVersion, SUPPORTED_ARTIFACT_SCHEMA_VERSIONS } from "../src/artifact-contract.ts";
import { parseWranglerConfig, parityGate } from "./lib/deployment-config.mjs";
import { requireAccountId } from "./lib/cloudflare.mjs";
import { extractConceptSources } from "../src/concept-sources.ts";
import { conceptVersionStatusFromStatus, temporalApplicabilityFromConcept } from "../src/iso19135.ts";
import { plainDefinition } from "../src/definition-text.ts";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const NO_ONTOLOGIES = args.includes("--no-ontologies");
// --site is the concept-browser build's dist/; --data defaults to its dist/data
// (the aggregates the build emits next to the site tree).
const SITE = opt("site") ? resolve(opt("site")) : null;
const DATA = resolve(opt("data") ?? (SITE ? join(SITE, "data") : null) ?? "");
if (!existsSync(DATA)) {
  console.error(SITE
    ? `no data dir: ${DATA} — the build's dist/data/ is missing; pass --data explicitly`
    : "--data <client dist/data> (or --site <client dist>) is required");
  process.exit(2);
}

// The deployment manifest rides the wrangler config's vars — the same values
// the worker is deployed with. Flags override; nothing client-specific is
// defaulted here. ALWAYS pass --config <wrangler.<name>.jsonc>: the bare
// default below is this repository's own shared environment, not yours.
function readDeploymentConfig() {
  const explicit = Boolean(opt("config"));
  const path = resolve(opt("config") ?? "wrangler.jsonc");
  if (!existsSync(path)) {
    if (explicit) { console.error(`deployment config not found: ${path}`); process.exit(2); }
    return {};
  }
  if (!explicit) {
    console.warn(`note: no --config passed; defaulting to ${path} (this repository's shared environment) — pass --config wrangler.<your-deployment>.jsonc to target your own deployment`);
  }
  try {
    return parseWranglerConfig(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`deployment config ${path} unreadable: ${e.message}`);
    process.exit(2);
  }
}
const DEP = readDeploymentConfig();
const BUNDLED_ONTOLOGIES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "ontologies");
const ONTOLOGIES = NO_ONTOLOGIES ? null
  : opt("ontologies") ? resolve(opt("ontologies"))
  : existsSync(BUNDLED_ONTOLOGIES) ? BUNDLED_ONTOLOGIES : null;
const BUILD_ID = opt("build-id") ?? `b${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-")}`;
const PUSH = args.includes("--push");
const LOCAL = args.includes("--local"); // staging/local proof mode: D1 --local, no R2/KV writes
const NO_R2 = args.includes("--no-r2"); // D1-only remote ingest: R2 content unchanged, refresh rows only
const R2_VIA = opt("r2-via") ? opt("r2-via").replace(/\/$/, "") : null; // upload R2 objects through a running worker's POST /admin/upload (binding writes, NDJSON batches) instead of one wrangler spawn per object
const NO_SWITCH = args.includes("--no-switch"); // upload R2 content under BUILD_ID but leave the serving switch alone — for populating a new build with every tenant before one final run flips it
const SWITCH = PUSH && !LOCAL && !NO_R2 && !NO_SWITCH;
const ENABLE_CLASS = opt("enable-class"); // enable the items data plane for a class (#46 slice 2 staging)
const ITEM_CLASS = opt("class") ?? "glossary"; // item class to project ingested rows as (#46 slice 3)
const PERSIST_TO = opt("persist-to") ? resolve(opt("persist-to")) : null;
const DB_NAME = opt("db") ?? DEP.db ?? (LOCAL ? "glossarist" : null); // target D1 database (manifest default; staging seeds pass --db glossarist-staging)
if (!DB_NAME && PUSH && !LOCAL) { console.error("no D1 database: pass --db or a --config whose d1_databases names one"); process.exit(2); }
const ACCOUNT = PUSH && !LOCAL ? requireAccountId() : process.env.CLOUDFLARE_ACCOUNT_ID;
const ADMIN_TOKEN = opt("upload-token")
  ?? process.env.ADMIN_TOKEN
  ?? (R2_VIA ? (() => { try { return readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="))?.split("=")[1]?.trim().replace(/^"|"$/g, ""); } catch { return undefined; } })() : undefined);
if (!PUSH) console.log("DRY RUN (pass --push to write)");

/** #215: announce a product webhook event to the deployment (admin-gated); best-effort. */
async function announceProductEvent(base, token, event, payload) {
  try {
    const res = await fetch(`${base}/admin/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ event, payload }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`webhook event ${event} not accepted: HTTP ${res.status}`);
  } catch (e) {
    console.warn(`webhook event ${event} not announced: ${String(e?.message ?? e).slice(0, 140)}`);
  }
}

// The currently served build, read before anything writes: the switch's
// parity gate compares the new build against it (a first deployment has none).
let OLD_BUILD_ID = null;
if (PUSH && !LOCAL && !NO_SWITCH && !NO_R2) {
  try {
    const out = execFileSync("npx", ["wrangler", "d1", "execute", DB_NAME, "--remote", "--json", "--command", "SELECT value FROM meta WHERE key = 'build_id'", ...(opt("config") ? ["-c", opt("config")] : [])], { encoding: "utf8", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    const arr = JSON.parse(out.slice(out.indexOf("[")));
    OLD_BUILD_ID = arr?.[0]?.results?.[0]?.value ?? null;
  } catch { OLD_BUILD_ID = null; }
}
if (ENABLE_CLASS && !/^[a-z][a-z-]*$/.test(ENABLE_CLASS)) { console.error("--enable-class must be a class id"); process.exit(1); }
if (DB_NAME && !/^[a-z][a-z0-9-]*$/.test(DB_NAME)) { console.error("--db must be a D1 database name"); process.exit(1); }
if (!/^[a-z][a-z-]*$/.test(ITEM_CLASS)) { console.error("--class must be a class id"); process.exit(1); }

const wr = (args_, opts = {}) => {
  if (!PUSH) return;
  execFileSync("npx", ["wrangler", ...args_, ...(opt("config") ? ["-c", opt("config")] : [])], { stdio: opts.quiet ? "ignore" : "inherit", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, shell: process.platform === "win32" });
};

const sql = (v) =>
  v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`;

// Item class derived from the concept's own rdf:type (@type in the
// interchange file) — a `--class quantity` run over a tenant holding both
// unit and quantity registers must not misfile units as quantities (the
// two-run flow did exactly that; see items-class projection fix).
const TYPE_TO_CLASS = new Map([
  ["gloss:Unit", "unit"],
  ["qudt:Unit", "unit"],
  ["gloss:QuantityKind", "quantity"],
  ["qudt:QuantityKind", "quantity"],
]);

// --- enumerate registers -------------------------------------------------
const skipFiles = new Set(["_vocab.ttl", "versions.ttl", "routing.json", "site-config.json", "activity"]);
const entries = readdirSync(DATA).filter((n) => {
  const p = join(DATA, n);
  return statSync(p).isDirectory() && existsSync(join(p, "manifest.json"));
});
console.log(`registers found: ${entries.join(", ")}`);

const statements = [];
let lineageRows = 0, conceptRows = 0, designationRows = 0, definitionRows = 0, sourceRows = 0;
const r2Keys = [];

for (const reg of entries) {
  const dir = join(DATA, reg);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (manifest.schemaVersion != null && !isSupportedArtifactSchemaVersion(manifest.schemaVersion)) {
    console.error(`register ${reg}: emitter schemaVersion ${manifest.schemaVersion} is not supported by this reader (supported: ${SUPPORTED_ARTIFACT_SCHEMA_VERSIONS.join(", ")}) — upgrade glossarist-server or rebuild with a matching concept-browser`);
    process.exit(2);
  }
  const languages = JSON.stringify(manifest.languages ?? []);
  const series = (reg.replace(/-\d{4}.*$/, "") || reg);
  const domain = manifest.uriBase ? new URL(manifest.uriBase).host : null;
  statements.push(
    `INSERT OR REPLACE INTO registers(id, title, subtitle, uri_base, languages, concept_count, edition, series, domain) VALUES (${sql(reg)}, ${sql(manifest.title)}, ${sql(manifest.subtitle)}, ${sql(manifest.uriBase)}, ${sql(languages)}, ${manifest.conceptCount ?? 0}, ${sql(manifest.year ?? null)}, ${sql(series)}, ${sql(domain)});`,
  );

  // uuid → item class harvested from the per-concept interchange files
  // (their @type names the glossarist/QUDT class); concepts without a
  // recognizable type fall back to the ingest's --class flag.
  const classByUuid = new Map();
  // uuid → temporal applicability of the concept's status (validFrom from the
  // accepted date, validTo from the retired date) parsed from the interchange
  // JSON-LD dates (src/iso19135.ts).
  const temporalByUuid = new Map();
  const classCounts = {};
  const typeConceptsDir = join(dir, "concepts");
  if (existsSync(typeConceptsDir)) {
    for (const f of readdirSync(typeConceptsDir)) {
      if (!f.endsWith(".json")) continue;
      let c;
      try { c = JSON.parse(readFileSync(join(typeConceptsDir, f), "utf8")); } catch { continue; }
      const id = String(c["gloss:identifier"] ?? f.replace(/\.json$/, ""));
      const types = Array.isArray(c["@type"]) ? c["@type"] : c["@type"] ? [c["@type"]] : [];
      const derived = types.map((t) => TYPE_TO_CLASS.get(t)).find(Boolean);
      if (derived) classByUuid.set(id, derived);
      temporalByUuid.set(id, temporalApplicabilityFromConcept(c));
      // definitions per language: the semantic index embeds term + definition
      // (src/definition-text.ts), and the embed sweep reads this projection.
      const localized = c["gl:localizedConcept"];
      const byLang = Array.isArray(localized)
        ? Object.fromEntries(localized.map((l) => [l["gl:languageCode"], l]))
        : (localized ?? {});
      for (const [lang, entry] of Object.entries(byLang)) {
        const defs = entry?.["gl:definition"];
        const first = Array.isArray(defs) ? defs[0] : defs;
        const content = typeof first === "string" ? first : first?.["gl:content"];
        const text = plainDefinition(content);
        if (!text) continue;
        definitionRows++;
        statements.push(`INSERT OR REPLACE INTO definitions(register, uuid, lang, definition) VALUES (${sql(reg)}, ${sql(id)}, ${sql(lang)}, ${sql(text)});`);
      }
    }
  }

  // concepts + designations from search chunks (canonical summary rows)
  const chunksDir = join(dir, "chunks");
  if (existsSync(chunksDir)) {
    for (const f of readdirSync(chunksDir).filter((f) => f.endsWith(".json"))) {
      const chunk = JSON.parse(readFileSync(join(chunksDir, f), "utf8"));
      for (const c of chunk.concepts ?? []) {
        conceptRows++;
        const itemClass = classByUuid.get(String(c.id)) ?? ITEM_CLASS;
        classCounts[itemClass] = (classCounts[itemClass] ?? 0) + 1;
        statements.push(
          `INSERT OR REPLACE INTO concepts(register, uuid, identifier, status, title_eng, uuid_sort) VALUES (${sql(reg)}, ${sql(c.id)}, ${sql(c.designations?.eng ?? Object.values(c.designations ?? {})[0] ?? null)}, ${sql(c.status ?? "valid")}, ${sql(c.eng ?? null)}, ${sql(naturalSortKey(String(c.id)))});`,
        );
        const temporal = temporalByUuid.get(String(c.id)) ?? {};
        // generic items core (#46): items projected under the concept's own
        // class when its @type declares one, else the ingest's --class flag;
        // valid_from/valid_to carry the concept dates when recorded.
        statements.push(
          `INSERT OR REPLACE INTO items(register, uuid, class, identifier, status, valid_from, valid_to, uuid_sort) VALUES (${sql(reg)}, ${sql(c.id)}, '${itemClass}', ${sql(c.designations?.eng ?? Object.values(c.designations ?? {})[0] ?? null)}, ${sql(c.status ?? "valid")}, ${sql(temporal.validFrom ?? null)}, ${sql(temporal.validTo ?? null)}, ${sql(naturalSortKey(String(c.id)))});`,
        );
        // ISO 19135:2025 concept version status assignment (#277): the
        // four-dimension status derived from the legacy status with the
        // concept's temporal applicability; version 1 is the current
        // assignment (history kept by version).
        const statusDims = conceptVersionStatusFromStatus(c.status ?? "valid");
        if (statusDims) {
          statements.push(
            `INSERT OR REPLACE INTO concept_version_statuses(register, uuid, version, validity, publication, redaction, deletion, valid_from, valid_to, recorded_at) VALUES (${sql(reg)}, ${sql(c.id)}, 1, ${sql(statusDims.validity)}, ${sql(statusDims.publication)}, ${sql(statusDims.redaction)}, ${sql(statusDims.deletion)}, ${sql(temporal.validFrom ?? null)}, ${sql(temporal.validTo ?? null)}, ${sql(new Date().toISOString())});`,
          );
        }
        for (const [lang, d] of Object.entries(c.designations ?? {})) {
          if (!d) continue;
          designationRows++;
          // designation_norm (#113 item 3): diacritic-stripped lowercase shadow,
          // the same normalizer the query side folds the search term with.
          statements.push(
            `INSERT OR REPLACE INTO designations(register, uuid, lang, designation, normative_status, designation_norm) VALUES (${sql(reg)}, ${sql(c.id)}, ${sql(lang)}, ${sql(String(d))}, NULL, ${sql(normalizeDesignation(String(d)))});`,
          );
        }
      }
    }
  }
  if (Object.keys(classCounts).length) {
    console.log(`  ${reg} items: ${Object.entries(classCounts).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  }

  // concept-level sources from browser concept files: the API's `sources`
  // array. Both document shapes are read (src/concept-sources.ts) — the first
  // projection only knew the v1 one, so 6,031 OIML and 1,347 CIE concepts
  // declared authoritative sources the API never showed.
  const conceptsDir = join(dir, "concepts");
  if (existsSync(conceptsDir)) {
    for (const f of readdirSync(conceptsDir)) {
      if (!f.endsWith(".json")) continue;
      let c;
      try { c = JSON.parse(readFileSync(join(conceptsDir, f), "utf8")); } catch { continue; }
      const uuid = c["gl:identifier"] ?? c.identifier ?? f.replace(/\.json$/, "");
      for (const src of extractConceptSources(c)) {
        sourceRows++;
        statements.push(
          `INSERT OR REPLACE INTO concept_sources(register, uuid, urn, clause, kind) VALUES (${sql(reg)}, ${sql(String(uuid))}, ${sql(src.urn)}, ${sql(src.clause)}, ${sql(src.kind)});`,
        );
      }
    }
  }

  // relations from edges.json (defensive shape walk). Cross-register
  // supersedes/equivalent edges ARE the edition lineage: the datasets encode
  // the supersession chains themselves, so they project into the lineage
  // table as modeled rows — nothing derived, nothing staged (owner ruling
  // on #39: "it's all encoded inside the datasets already").
  const edgesPath = join(dir, "edges.json");
  if (existsSync(edgesPath)) {
    let edges;
    try { edges = JSON.parse(readFileSync(edgesPath, "utf8")); } catch { edges = []; }
    const CONCEPT_IRI = /\/dataset\/([a-z0-9-]+)\/concept\/(.+)$/;
    for (const e of Array.isArray(edges) ? edges : (edges.edges ?? [])) {
      const subj = e.source?.id ?? e.source ?? null;
      const obj = e.target?.id ?? e.target ?? null;
      const pred = e.type ?? e.relation ?? null;
      if (!subj || !obj || !pred) continue;
      statements.push(
        `INSERT OR REPLACE INTO relations(register, subject, predicate, object) VALUES (${sql(reg)}, ${sql(String(subj))}, ${sql(String(pred))}, ${sql(String(obj))});`,
      );
      const t = String(pred);
      if (t === "supersedes" || t === "equivalent" || t === "superseded_by") {
        const m1 = CONCEPT_IRI.exec(String(subj));
        const m2 = CONCEPT_IRI.exec(String(obj));
        if (m1 && m2 && m1[1] !== m2[1]) {
          lineageRows++;
          statements.push(
            `INSERT OR REPLACE INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES (${sql(m1[1])}, ${sql(m1[2])}, ${sql(`${m2[1]}:${m2[2]}`)}, ${sql(t)}, 'modeled in dataset');`,
          );
        }
      }
    }
  }

  // bibliography → sources
  const bibPath = join(dir, "bibliography.json");
  if (existsSync(bibPath)) {
    const bib = JSON.parse(readFileSync(bibPath, "utf8"));
    for (const entry of bib.bibliography ?? []) {
      const urn = entry.urn ?? entry.id ?? null;
      if (!urn) continue;
      sourceRows++;
      statements.push(
        `INSERT OR REPLACE INTO sources(register, urn, record) VALUES (${sql(reg)}, ${sql(String(urn))}, ${sql(JSON.stringify(entry))});`,
      );
    }
  }

  // R2 aggregates + manifest + chunks (per-concept files stay on static assets)
  for (const f of [`${reg}.jsonld`, `${reg}.csv`, `${reg}.ttl`, `${reg}.gcr`, "manifest.json", "bibliography.json", "index.json", "index-meta.json", "standards.json", "graph-nodes.json", "edges.json"]) {
    const p = join(dir, f);
    if (existsSync(p)) r2Keys.push([`builds/${BUILD_ID}/${reg}/${f}`, p]);
  }
  if (existsSync(chunksDir)) {
    for (const f of readdirSync(chunksDir)) r2Keys.push([`builds/${BUILD_ID}/${reg}/chunks/${f}`, join(chunksDir, f)]);
  }
}

if (!NO_R2 && !NO_SWITCH) statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('build_id', ${sql(BUILD_ID)});`); // D1-only / no-switch runs did not change what is served — never touch the serving switch

// item-class registry seed (#46): registration never flips the enabled
// flag (UPSERT keeps an existing flag) — the data plane is flag-gated
// until tenants need it.
statements.push(`INSERT INTO item_classes(id, label, enabled) VALUES ('glossary', 'Glossary concept (ISO 10241-1)', 0)
  ON CONFLICT(id) DO UPDATE SET label = excluded.label;`);
statements.push(`INSERT INTO item_classes(id, label, enabled) VALUES ('unit', 'Unit of measurement (QUDT-aligned)', 0)
  ON CONFLICT(id) DO UPDATE SET label = excluded.label;`);
statements.push(`INSERT INTO item_classes(id, label, enabled) VALUES ('quantity', 'Quantity kind (ISQ; qudt:QuantityKind)', 0)
  ON CONFLICT(id) DO UPDATE SET label = excluded.label;`);
statements.push(`INSERT INTO item_classes(id, label, enabled) VALUES ('recognized-entity', 'Recognized entity (role holders and attested organizations, with verifiable attestations)', 0)
  ON CONFLICT(id) DO UPDATE SET label = excluded.label;`);
if (ENABLE_CLASS) {
  statements.push(`UPDATE item_classes SET enabled = 1 WHERE id = '${ENABLE_CLASS}';`);
  console.log(`items data plane: class "${ENABLE_CLASS}" ENABLED (staging/local)`);
}

// SHACL validation gate (#33): validate the aggregates against the GLOSS
// shapes when pyshacl is available (python3 -m pip install pyshacl).
// Best-effort: a missing validator is recorded honestly, not silently passed.
const SHACL_SHAPES = opt("shapes") ? resolve(opt("shapes")) : null;
const SHACL_HARNESS = opt("shacl-harness") ? resolve(opt("shacl-harness")) : null;
let SHACL_RESULT = "not-run";
if (SHACL_SHAPES && SHACL_HARNESS) {
  const { execFileSync: exec2 } = await import("node:child_process");
  let violations = 0, checked = 0, vacuous = 0;
  const checkShacl = (label, shapes, dataFile) => {
    try {
      const out = exec2("python3", [SHACL_HARNESS, shapes, dataFile], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      const report = JSON.parse(out);
      checked++;
      if (report.targeted_nodes === 0) vacuous++;
      if (!report.conforms) violations++;
      return true;
    } catch (e) {
      const out = String(e.stdout || "") + String(e.stderr || "");
      if (/No module named pyshacl/.test(out)) { checked = -1; return false; }
      violations++;
      console.error(`SHACL violations in ${label}:\n${out.slice(0, 2000)}`);
      return true;
    }
  };
  for (const reg of entries) {
    if (checked === -1) break;
    const dataFile = join(DATA, reg, `${reg}.jsonld`);
    if (!existsSync(dataFile)) continue;
    checkShacl(reg, SHACL_SHAPES, dataFile);
  }
  // #108: recognized-entity items (re module) — the build's entities.jsonld,
  // validated through the same harness against the re shapes sitting beside
  // --shapes (re-shacl.ttl, the standalone concept-model slice).
  const entityData = join(DATA, "entities.jsonld");
  const reShapes = join(dirname(SHACL_SHAPES), "re-shacl.ttl");
  if (checked !== -1 && existsSync(entityData) && existsSync(reShapes)) {
    checkShacl("entities (re)", reShapes, entityData);
  }
  const result = checked === -1 ? "validator-unavailable" : violations > 0 ? "fail" : checked === 0 ? "not-run" : vacuous === checked ? "vacuous-pass" : "pass";
  SHACL_RESULT = result;
  if (result === "fail") { console.error("SHACL gate FAILED — aborting ingest"); process.exit(1); }
  statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('shacl_pass', ${sql(result)});`);
  console.log(`shacl gate: ${result} (checked ${Math.max(checked, 0)}, vacuous ${vacuous})`);
}

// ontology artifacts (e.g. --ontologies <dir with gloss.ttl + gloss.jsonld>)
if (ONTOLOGIES) {
  if (!existsSync(ONTOLOGIES)) { console.error(`--ontologies dir not found: ${ONTOLOGIES}`); process.exit(1); }
  for (const f of readdirSync(ONTOLOGIES).filter((n) => n.endsWith(".ttl") || n.endsWith(".jsonld"))) {
    r2Keys.push([`builds/${BUILD_ID}/ontologies/${f}`, join(ONTOLOGIES, f)]);
  }
}

// static site tree (--site <client dist>) — served at /<mount>/*
// (the build's compiled base path) under the current build id (issue #25)
const SITE_MOUNT = opt("mount") ?? DEP.browserMount;
if (SITE && !SITE_MOUNT) { console.error("--site needs a mount: pass --mount or declare SITE_MOUNTS in the wrangler config"); process.exit(2); }
if (SITE && !existsSync(SITE)) { console.error(`--site dir not found: ${SITE}`); process.exit(1); }
if (SITE) {
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, childRel);
      else r2Keys.push([`builds/${BUILD_ID}/site/${SITE_MOUNT}/${childRel}`, p]);
    }
  };
  walk(SITE, "");
  console.log(`site files staged under site/${SITE_MOUNT}/`);
}
statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('generated_at', ${sql(new Date().toISOString())});`);
statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('registers', ${sql(JSON.stringify(entries))});`);
// The deployment's site-config rides the build (public/site-config.json next to
// dist/data). The root front door renders from it — its brand, palette, type,
// footer and dataset-group labels are deployment data, never server source.
// Only the deployment's own run writes it: tenant carries run with
// --no-switch and must not overwrite the front door's configuration.
const siteConfigPath = SITE ? resolve(SITE, "site-config.json") : resolve(dirname(DATA), "site-config.json");
if (!NO_SWITCH && existsSync(siteConfigPath)) {
  try {
    const rawCfg = readFileSync(siteConfigPath, "utf8");
    const parsedCfg = JSON.parse(rawCfg); // validity gate before it reaches D1
    if (SITE && SITE_MOUNT) {
      const cfgBase = String(parsedCfg.basePath ?? parsedCfg.branding?.basePath ?? "").replace(/^\/+|\/+$/g, "");
      if (cfgBase && cfgBase !== SITE_MOUNT) {
        console.warn(`WARNING: site-config.json basePath is "/${cfgBase}/" but --mount is "${SITE_MOUNT}" — browser assets may 404; set base_path: /${SITE_MOUNT}/ in site-config.yml and rebuild.`);
      } else if (!cfgBase && existsSync(join(SITE, "index.html")) && !readFileSync(join(SITE, "index.html"), "utf8").includes(`/${SITE_MOUNT}/`)) {
        console.warn(`WARNING: ${SITE}/index.html does not appear to be built with base_path /${SITE_MOUNT}/ — browser assets may 404; set base_path: /${SITE_MOUNT}/ in site-config.yml (or re-run \`concept-browser init --base-path /${SITE_MOUNT}\`) and rebuild.`);
      }
    }
    statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('site_config', ${sql(rawCfg)});`);
    console.log(`site config: ${siteConfigPath} → meta.site_config`);
  } catch (e) {
    console.error(`site config INVALID, skipping: ${e.message}`);
  }
} else {
  console.log(NO_SWITCH
    ? "site config: not written (--no-switch tenant carry keeps the deployment's configuration)"
    : "site config: none next to the data dir — the front door renders neutral defaults");
}
// lineage coverage: the ratio over EVERYTHING in the database, evaluated at
// write time — a per-run ratio (this run's edges / this run's concepts) went
// stale the moment a second tenant was ingested (vim-only run: 0.08 while cie
// carries 2,614 modeled edges of its own).
statements.push(`INSERT OR REPLACE INTO meta(key, value) VALUES ('lineage_coverage', CAST((SELECT COUNT(*) FROM lineage) AS REAL) / MAX((SELECT COUNT(*) FROM concepts), 1));`);

console.log(`rows: ${conceptRows} concepts, ${designationRows} designations, ${definitionRows} definitions, ${sourceRows} sources, ${lineageRows} lineage edges (modeled in datasets), statements: ${statements.length}`);
console.log(`r2 objects: ${r2Keys.length}`);

if (!PUSH) { console.log("dry run complete"); process.exit(0); }

// --- R2 uploads (concurrent: the site tree is tens of thousands of objects;
// sequential wrangler spawns would take hours) ------------------------------
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
const R2_CONCURRENCY = Number(process.env.R2_CONCURRENCY ?? 12);
// local binary, not npx: concurrent npx invocations race on the npm cache
const WRANGLER_BIN = resolve("node_modules/.bin/wrangler");
const wranglerArgs = (key, path) =>
  existsSync(WRANGLER_BIN)
    ? [WRANGLER_BIN, ["r2", "object", "put", `${DEP.bucket}/${key}`, "--file", path, "--remote", ...(opt("config") ? ["-c", opt("config")] : [])]]
    : ["npx", ["wrangler", "r2", "object", "put", `${DEP.bucket}/${key}`, "--file", path, "--remote", ...(opt("config") ? ["-c", opt("config")] : [])]];
const putOnce = ([bin, args]) => new Promise((res, rej) => {
  execFile(bin, args, { env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, stdio: "ignore", shell: process.platform === "win32" }, (err) => (err ? rej(err) : res()));
});
// --r2-via: the same objects, but through a running worker's binding. One
// `wrangler r2 object put` per object costs ~1.5 s of CPU in a fresh process
// (hours for the 45k-object site tree, days under machine load); a batched
// POST carries hundreds of objects per request. Contents are read per batch,
// so nothing large is held in memory. Batches are index ranges, retried
// individually; uploads are idempotent.
if (!LOCAL && !NO_R2 && R2_VIA) await (async () => {
  const uploadToken = ADMIN_TOKEN;
  if (!uploadToken) { console.error("--r2-via needs --upload-token, ADMIN_TOKEN in the environment, or ADMIN_TOKEN in .dev.vars"); process.exit(1); }
  const BATCH_BYTES = 6 * 1024 * 1024, BATCH_ENTRIES = 500, IN_FLIGHT = 4;
  const batches = [];
  let cur = [], curBytes = 0;
  for (const [key, path] of r2Keys) {
    const approx = statSync(path).size * 1.34 + key.length + 24;
    if (cur.length && (curBytes + approx > BATCH_BYTES || cur.length >= BATCH_ENTRIES)) { batches.push(cur); cur = []; curBytes = 0; }
    cur.push([key, path]); curBytes += approx;
  }
  if (cur.length) batches.push(cur);
  let next = 0, done = 0, bytes = 0;
  const failed = [];
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      for (let attempt = 1; ; attempt++) {
        try {
          const body = batch.map(([key, path]) => JSON.stringify({ key, b64: readFileSync(path).toString("base64") })).join("\n");
          const res = await fetch(`${R2_VIA}/admin/upload`, { method: "POST", headers: { "content-type": "application/x-ndjson", authorization: `Bearer ${uploadToken}` }, body });
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
          const r = await res.json();
          done += r.uploaded; bytes += r.bytes;
          break;
        } catch (e) {
          if (attempt >= 3) { failed.push(`${batch[0][0]}…: ${String(e.message ?? e).slice(0, 160)}`); break; }
          await sleep(2000 * attempt);
        }
      }
      if (done % 5000 < BATCH_ENTRIES) console.log(`r2 uploads (batched): ~${done}/${r2Keys.length}`);
    }
  };
  await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
  if (failed.length) { console.error(`r2 uploads FAILED for ${failed.length} batches — rerun (idempotent): ${failed.slice(0, 3).join(" | ")}`); process.exit(1); }
  console.log(`r2 uploads complete (batched via ${R2_VIA}): ${done} objects, ${bytes} bytes`);
})();
if (!LOCAL && !NO_R2 && !R2_VIA) await (async () => {
  if (!DEP.bucket) { console.error("no r2_buckets entry in the deployment config — pass --config <wrangler.<name>.jsonc>"); process.exit(2); }
  let idx = 0, done = 0;
  const failed = [];
  const worker = async () => {
    while (idx < r2Keys.length) {
      const [key, path] = r2Keys[idx++];
      for (let attempt = 1; ; attempt++) {
        try { await putOnce(wranglerArgs(key, path)); break; }
        catch (e) {
          if (attempt >= 3) { failed.push(key); console.error(`FAILED ${key}: ${String(e.message ?? e).slice(0, 120)}`); break; }
          await sleep(2000 * attempt);
        }
      }
      done++;
      if (done % 500 === 0) console.log(`r2 uploads: ${done}/${r2Keys.length}`);
    }
  };
  await Promise.all(Array.from({ length: R2_CONCURRENCY }, worker));
  if (failed.length) {
    console.error(`r2 uploads FAILED for ${failed.length} objects — rerun the ingest to retry (uploads are idempotent)`);
    process.exit(1);
  }
})();
if (!LOCAL && !NO_R2 && !R2_VIA) console.log(`r2 uploads complete: ${r2Keys.length}`);

// --- write batched SQL + execute ------------------------------------------
const BATCH = 400;
const dirOut = resolve("artifacts/seed");
mkdirSync(dirOut, { recursive: true });
const files = [];
for (let i = 0; i < statements.length; i += BATCH) {
  const f = join(dirOut, `seed-${String(i / BATCH).padStart(4, "0")}.sql`);
  writeFileSync(f, statements.slice(i, i + BATCH).join("\n"));
  files.push(f);
}
console.log(`sql batches: ${files.length}`);
// Each batch runs once; a transient network failure from wrangler is retried
// (the statements are INSERT OR REPLACE, so re-execution is safe). A batch
// that still fails aborts the run before the serving switch is written.
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
for (const [i, f] of files.entries()) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      wr(["d1", "execute", DB_NAME, LOCAL ? "--local" : "--remote", ...(LOCAL && PERSIST_TO ? ["--persist-to", PERSIST_TO] : []), "-y", "--file", f], { quiet: true });
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      console.warn(`d1 batch ${i + 1}/${files.length} failed (attempt ${attempt}/4): ${String(e?.message ?? e).split("\n")[0].slice(0, 140)}${attempt < 4 ? " — retrying" : ""}`);
      if (attempt < 4) await sleepMs(3000 * attempt);
    }
  }
  if (lastErr) throw lastErr;
  if ((i + 1) % 20 === 0) console.log(`d1 batches: ${i + 1}/${files.length}`);
}

if (SWITCH) {
  if (!DEP.kvNamespace) { console.error("refusing to switch: no kv_namespaces entry in the deployment config"); process.exit(1); }
  if (!DEP.bucket) { console.error("refusing to switch: no r2_buckets entry in the deployment config (is this the right --config?)"); process.exit(1); }
  // Parity gate: the new build must carry everything the CURRENTLY SERVED
  // build carries for the declared mounts and the ontologies — the switch
  // 404s exactly what is missing (the 2026-12-11 /ontologies lesson).
  const r2has = (key) => {
    try { execFileSync("npx", ["wrangler", "r2", "object", "get", `${DEP.bucket}/${key}`, "--remote", "--pipe", ...(opt("config") ? ["-c", opt("config")] : [])], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } }); return true; }
    catch { return false; }
  };
  const missing = parityGate({ oldBuildId: OLD_BUILD_ID, newBuildId: BUILD_ID, mounts: DEP.mounts, r2has });
  if (missing.length) {
    console.error(`REFUSING TO SWITCH — the new build is missing (relative to ${OLD_BUILD_ID ?? "the declared mounts"}):\n  ${missing.join("\n  ")}`);
    console.error("The build is uploaded; fix the run (e.g. add --ontologies or carry the missing mount) and re-run — nothing was switched.");
    process.exit(1);
  }
  wr(["kv", "key", "put", "build_id", BUILD_ID, "--namespace-id", DEP.kvNamespace, "--remote"], { quiet: false });
  // #215: the serving switch is the build-publication event. Announce to the
  // deployment's admin events endpoint (the worker owns the webhook outbox).
  const eventBase = R2_VIA || DEP.canonicalOrigin;
  if (ADMIN_TOKEN && eventBase) {
    const publishedAt = new Date().toISOString();
    await announceProductEvent(eventBase, ADMIN_TOKEN, "register.build-published", {
      buildId: BUILD_ID,
      publishedAt,
      registers: entries.map((id) => ({ id })),
      dcat: `${eventBase}/dcat`,
      shaclPass: SHACL_RESULT,
    });
    await announceProductEvent(eventBase, ADMIN_TOKEN, "catalog.updated", {
      buildId: BUILD_ID,
      updatedAt: publishedAt,
      dcat: `${eventBase}/dcat`,
    });
  }
}
rmSync(dirOut, { recursive: true, force: true });
console.log(`INGESTED${LOCAL ? " (local)" : NO_R2 ? " (D1-only)" : NO_SWITCH ? " (no-switch)" : ""} build ${BUILD_ID}: ${entries.length} registers, ${conceptRows} concepts, ${LOCAL || NO_R2 ? 0 : r2Keys.length} R2 objects`);
