#!/usr/bin/env node
// Latency benchmark receipts (#40): repeatable p50/p95 measurements against
// any glossarist-server deployment.
//
//   node scripts/benchmark.mjs --origin https://vocab.oimlsmart.org \
//     --samples 25 --warmup 3 --json benchmarks/production-2026-12-20.json
//
// Warm-up requests are sent before timing so connection setup and any cold
// isolate hydration are not counted; every sample is a fresh HTTP request.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const ORIGIN = (opt("origin") ?? "").replace(/\/$/, "");
if (!ORIGIN) { console.error("--origin <deployment url> is required"); process.exit(2); }
const SAMPLES = Math.max(3, Number(opt("samples") ?? 25));
const WARMUP = Math.max(0, Number(opt("warmup") ?? 3));
const JSON_OUT = opt("json");

const sparql = `${ORIGIN}/sparql?query=${encodeURIComponent("SELECT ?c WHERE { ?c a <http://www.w3.org/2004/02/skos/core#Concept> } LIMIT 1")}`;
const TARGETS = [
  { name: "GET /healthz", url: `${ORIGIN}/healthz` },
  { name: "GET /v1/registers/vim-2012/concepts?limit=12", url: `${ORIGIN}/v1/registers/vim-2012/concepts?limit=12` },
  { name: "GET /v1/concepts/1.1?register=vim-2012", url: `${ORIGIN}/v1/concepts/1.1?register=vim-2012` },
  { name: "GET /v1/concepts/4.7/relations?register=vim-2012", url: `${ORIGIN}/v1/concepts/4.7/relations?register=vim-2012` },
  { name: "GET /v1/concepts/4.7/lineage?register=vim-2012", url: `${ORIGIN}/v1/concepts/4.7/lineage?register=vim-2012` },
  { name: "GET /v1/search?q=calibration&limit=5", url: `${ORIGIN}/v1/search?q=calibration&limit=5` },
  { name: "GET /dcat", url: `${ORIGIN}/dcat` },
  { name: "GET /sparql (1-row SELECT)", url: sparql },
  {
    name: "POST /mcp initialize",
    url: `${ORIGIN}/mcp`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "benchmark", version: "1" } } }),
    },
  },
];

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
const round = (n) => Math.round(n * 10) / 10;

async function measure(target) {
  for (let i = 0; i < WARMUP; i++) {
    try { await fetch(target.url, target.init); } catch { /* warm-up failures surface in the timed samples */ }
  }
  const times = [];
  let errors = 0;
  let status = null;
  for (let i = 0; i < SAMPLES; i++) {
    const started = performance.now();
    try {
      const res = await fetch(target.url, target.init);
      status = res.status;
      await res.arrayBuffer();
      if (!res.ok) errors++;
    } catch {
      errors++;
    }
    times.push(performance.now() - started);
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    name: target.name,
    samples: SAMPLES,
    errors,
    status,
    min_ms: round(sorted[0]),
    p50_ms: round(pct(sorted, 50)),
    p95_ms: round(pct(sorted, 95)),
    max_ms: round(sorted[sorted.length - 1]),
    mean_ms: round(times.reduce((a, b) => a + b, 0) / times.length),
  };
}

const results = [];
for (const target of TARGETS) results.push(await measure(target));

const receipt = {
  generated_at: new Date().toISOString(),
  origin: ORIGIN,
  samples_per_endpoint: SAMPLES,
  warmup_per_endpoint: WARMUP,
  node: process.version,
  results,
};

console.log(`| Endpoint | n | errors | p50 ms | p95 ms | min ms | max ms |`);
console.log(`|---|---:|---:|---:|---:|---:|---:|`);
for (const r of results) {
  console.log(`| ${r.name} | ${r.samples} | ${r.errors} | ${r.p50_ms} | ${r.p95_ms} | ${r.min_ms} | ${r.max_ms} |`);
}
if (JSON_OUT) {
  mkdirSync(dirname(JSON_OUT), { recursive: true });
  writeFileSync(JSON_OUT, JSON.stringify(receipt, null, 2) + "\n");
  console.log(`wrote ${JSON_OUT}`);
}
