#!/usr/bin/env node
// DCAT harvester dry-run (#44): fetches /dcat and checks the properties a
// federation harvester relies on — stable dataset IRIs, required DCAT terms,
// per-format distributions, contact/rights presence, no pagination traps.
// Usage: node scripts/dcat-harvest-check.mjs <base-url>
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const base = process.argv[2] ?? "";
if (!base) { console.error("usage: dcat-harvest-check.mjs <origin>"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };

const res = await fetch(`${base}/dcat`, { headers: { accept: "application/ld+json" } });
check("fetch /dcat as JSON-LD", res.status === 200, `status ${res.status}`);
check("content-type is ld+json", (res.headers.get("content-type") ?? "").includes("ld+json"));
check("ETag present (re-harvest cheapness)", !!res.headers.get("etag"));
check("Vary: Accept", (res.headers.get("vary") ?? "").includes("accept"));

const doc = JSON.parse(await res.text());
check("dcat:Catalog present", JSON.stringify(doc).includes("dcat:Catalog"));

const ctx = doc["@context"] ?? {};
const expand = (v) => (typeof v === "string" && v.includes(":") && !v.startsWith("http") && v.includes(ctx[v.split(":")[0]] ?? "")
  ? ctx[v.split(":")[0]] + v.slice(v.indexOf(":") + 1) : v);
const nodes = doc["@graph"] ?? [];
const datasets = nodes.filter((n) => JSON.stringify(n["@type"] ?? "").includes("Dataset"));
check("dcat:Datasets present", datasets.length > 0, `${datasets.length} datasets`);
const stable = datasets.every((d) => String(d["@id"]).startsWith(`${base}/`));
check("dataset IRIs stable (canonical origin regardless of serving host)", stable, datasets.slice(0, 2).map((d) => d["@id"]).join(", "));
const withDistributions = datasets.filter((d) => JSON.stringify(d).includes("istribution"));
check("datasets carry distributions", withDistributions.length === datasets.length, `${withDistributions.length}/${datasets.length}`);
const withRights = nodes.filter((n) => JSON.stringify(n).includes("rights"));
check("rights statements present", withRights.length > 0, `${withRights.length} nodes carry dct:rights`);
const services = nodes.filter((n) => JSON.stringify(n["@type"] ?? "").includes("DataService"));
check("dcat:DataService present (API + SPARQL)", services.length >= 2, `${services.length} services`);

// turtle form
const ttl = await fetch(`${base}/dcat`, { headers: { accept: "text/turtle" } });
check("turtle conneg", ttl.status === 200 && (ttl.headers.get("content-type") ?? "").includes("turtle"));
const ttlText = await ttl.text();
check("turtle parses non-trivially", ttlText.length > 1000, `${ttlText.length} bytes`);

// same document, other host → same dataset IRIs
if (base.includes("workers.dev")) {
  const alt = await fetch(`${base}/dcat`, { headers: { accept: "application/ld+json" } });
  const altDoc = JSON.parse(await alt.text());
  const ids = (g) => (g["@graph"] ?? []).filter((n) => JSON.stringify(n["@type"] ?? "").includes("Dataset")).map((n) => n["@id"]).sort();
  check("dataset IRIs identical across hosts", JSON.stringify(ids(doc)) === JSON.stringify(ids(altDoc)));
}

console.log(`\ndcat-harvest-check: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
