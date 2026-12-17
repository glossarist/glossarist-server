#!/usr/bin/env node
// Golden e2e runner against a live deployment. Usage:
//   node scripts/golden.mjs [base-url] [--config wrangler.<name>.jsonc]
//        [--mount <segment>] [--suite core|full] [--cases <names,csv>]
// Default (--suite core): only the deployment-agnostic contract cases plus
// dynamic search/MCP checks discovered from the deployment's own registers —
// any glossarist-server deployment passes these out of the box.
// --suite full adds the reference deployment's tenant-specific cases.
// --cases runs a named subset; unknown names are refused.
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseWranglerConfig } from "./lib/deployment-config.mjs";

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const VALUED = new Set(["suite", "cases", "base-url", "mount", "config"]);
const CONFIG_PATH = opt("config") ? resolve(opt("config")) : null;
let dep = {};
if (CONFIG_PATH) {
  if (!existsSync(CONFIG_PATH)) { console.error(`deployment config not found: ${CONFIG_PATH}`); process.exit(2); }
  dep = parseWranglerConfig(readFileSync(CONFIG_PATH, "utf8"));
}
const positionalBase = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && VALUED.has(argv[i - 1].slice(2))));
const base = (opt("base-url") ?? positionalBase ?? dep.canonicalOrigin ?? "http://localhost:8787").replace(/\/$/, "");
const MOUNT = (opt("mount") ?? dep.browserMount ?? "vocab").replace(/^\/+|\/+$/g, "");
const SUITE = opt("suite") ?? "core";
const CASES = opt("cases")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// SHACL response-shape validation (server#38): the vendored concept-model
// shapes (ontologies/gloss-shacl.ttl, re-shacl.ttl) validate a live API
// response body with pyshacl when it is RDF (Turtle). A missing validator
// fails the case loudly — never a silent pass.
function shaclConforms(dataText, shapesPath, dataFormat = "turtle") {
  if (!existsSync(shapesPath)) { console.log(`  missing shapes: ${shapesPath}`); return false; }
  const dir = mkdtempSync(join(tmpdir(), "golden-shacl-"));
  const dataPath = join(dir, "response.rdf");
  writeFileSync(dataPath, dataText);
  const py = [
    "import sys",
    "from rdflib import Graph",
    "from pyshacl import validate",
    "d = Graph().parse(sys.argv[1], format=sys.argv[2])",
    "s = Graph().parse(sys.argv[3], format='turtle')",
    "conforms, _, report = validate(d, shacl_graph=s, inference='rdfs')",
    "print('CONFORMS' if conforms else 'VIOLATIONS')",
    "print(str(report)[:2000])",
  ].join("\n");
  const out = spawnSync("python3", ["-c", py, dataPath, dataFormat, shapesPath], { encoding: "utf8", timeout: 120000 });
  rmSync(dir, { recursive: true, force: true });
  if (out.status !== 0) { console.log(`  shacl validator unavailable: ${String(out.stderr || out.stdout || out.error || "").trim().slice(0, 300)}`); return false; }
  const ok = out.stdout.startsWith("CONFORMS");
  if (!ok) console.log(out.stdout.slice(0, 1500));
  return ok;
}

const spec = JSON.parse(readFileSync(join(ROOT, "test", "golden-cases.json"), "utf8"));
let all = spec.cases;
if (CASES) {
  const names = new Set(CASES);
  const unknown = [...names].filter((n) => !all.some((c) => c.name === n));
  if (unknown.length) { console.error(`unknown case(s): ${unknown.join(", ")}`); process.exit(2); }
  all = all.filter((c) => names.has(c.name));
} else if (SUITE === "core") {
  all = all.filter((c) => c.suite !== "oiml");
} else if (SUITE !== "full") {
  console.error("--suite must be core or full");
  process.exit(2);
}

const sub = (s) => (typeof s === "string" ? s.replace(/\{mount\}/g, MOUNT) : s);
const expanded = all
  .filter((c) => MOUNT || !String(c.path).includes("{mount}"))
  .map((c) => ({
    ...c,
    path: sub(c.path),
    expect: {
      ...c.expect,
      ...(c.expect.contains ? { contains: c.expect.contains.map(sub) } : {}),
    },
  }));

// In core mode (no explicit --cases filter), discover one real designation from
// the live deployment so /v1/search and /mcp search_concepts are exercised
// against the deployment's own vocabulary with zero hardcoded terms.
if (!CASES && SUITE === "core") {
  try {
    const q = encodeURIComponent("PREFIX skos: <http://www.w3.org/2004/02/skos/core#> SELECT ?l WHERE { ?c skos:prefLabel ?l } LIMIT 1");
    const r = await fetch(`${base}/sparql?query=${q}`, { headers: { accept: "application/sparql-results+json" } });
    if (r.ok) {
      const body = await r.json();
      const term = body.results?.bindings?.[0]?.l?.value?.trim();
      if (term) {
        expanded.push(
          {
            name: "search-discovered-term",
            path: `/v1/search?q=${encodeURIComponent(term)}`,
            expect: { status: 200, "hits-min": 1 },
          },
          {
            name: "mcp-search-discovered-term",
            path: "/mcp",
            method: "POST",
            body: { jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "search_concepts", arguments: { q: term } } },
            expect: { status: 200, contains: ['"isError":false'] },
          },
        );
      }
    }
  } catch { /* base-unreachable errors surface in the suite run below */ }
}

const skipped = spec.cases.length - all.length;
let pass = 0, fail = 0;
for (const c of expanded) {
  try {
    const res = await fetch(base + c.path, {
      method: c.method ?? "GET",
      headers: {
        accept: c.accept ?? "application/json",
        ...(c.body ? { "content-type": "application/json" } : {}),
      },
      body: c.body ? JSON.stringify(c.body) : undefined,
    });
    const okStatus = res.status === c.expect.status;
    let okExtra = true;
    // The body can only be read once; buffer it so text and JSON assertions
    // can coexist on the same case.
    let bodyText = null;
    const readText = async () => (bodyText ??= await res.text());
    const readJson = async () => JSON.parse(await readText());
    if (c.expect.contains) {
      const text = await readText();
      okExtra &&= c.expect.contains.every((s) => text.includes(s));
    }
    if (c.expect["content-type"]) okExtra &&= (res.headers.get("content-type") ?? "").includes(c.expect["content-type"]);
    if (okExtra && (c.expect["registers-min"] !== undefined || c.expect["hits-min"] !== undefined || c.expect.hits !== undefined || c.expect["all-register"])) {
      const body = await readJson();
      const n = body.registers?.length ?? body.hits?.length ?? -1;
      if (c.expect["registers-min"] !== undefined) okExtra &&= n >= c.expect["registers-min"];
      if (c.expect["hits-min"] !== undefined) okExtra &&= n >= c.expect["hits-min"];
      if (c.expect["all-register"]) okExtra &&= (body.hits?.length ?? 0) > 0 && body.hits.every((h) => h.register === c.expect["all-register"]);
      if (c.expect.hits !== undefined) okExtra &&= n === c.expect.hits;
    }
    if (c.expect["json-results"]) okExtra &&= (res.headers.get("content-type") ?? "").includes("sparql-results+json");
    if (c.expect.problem) okExtra &&= (res.headers.get("content-type") ?? "").includes("problem+json");
    if (c.expect["server-info"]) {
      const body = await readJson();
      okExtra &&= body.result?.serverInfo?.name === c.expect["server-info"];
    }
    if (c.expect["tools-min"] !== undefined) {
      const body = await readJson();
      okExtra &&= (body.result?.tools?.length ?? 0) >= c.expect["tools-min"];
    }
    if (c.expect["bindings-min"] !== undefined) {
      const body = await readJson();
      okExtra &&= (body.results?.bindings?.length ?? 0) >= c.expect["bindings-min"];
    }
    if (c.expect["verified-min"] !== undefined) {
      const body = await readJson();
      okExtra &&= (body.summary?.verified ?? 0) >= c.expect["verified-min"];
    }
    if (c.expect["etag-304"]) {
      const first = await fetch(base + c.path, { headers: { accept: c.accept ?? "application/json" } });
      const etag = first.headers.get("etag");
      if (!etag) { fail++; console.log(`FAIL ${c.name} (no etag on first response)`); continue; }
      const second = await fetch(base + c.path, { headers: { accept: c.accept ?? "application/json", "if-none-match": etag } });
      okExtra &&= second.status === 304;
    }
    if (c.expect["shacl-conforms"]) {
      const shapesPath = join(ROOT, "ontologies", `${c.expect["shacl-conforms"]}.ttl`);
      okExtra &&= shaclConforms(await readText(), shapesPath, c.expect["shacl-format"] ?? "turtle");
    }
    if (okStatus && okExtra) { pass++; console.log(`PASS ${c.name}`); }
    else { fail++; console.log(`FAIL ${c.name} (status ${res.status})`); }
  } catch (e) {
    fail++; console.log(`FAIL ${c.name}: ${e.message}`);
  }
}
console.log(`golden (${SUITE}${CASES ? ", selected cases" : ""}): ${pass} pass, ${fail} fail${skipped ? `, ${skipped} case(s) outside this suite` : ""}`);
process.exit(fail ? 1 : 0);
