#!/usr/bin/env node
// Live smoke test for the federated search gateway: queries /v1/search/all and
// asserts every configured corpus reports status ok with results.
const origin = (process.argv[2] || "https://vocab.oimlsmart.org").replace(/\/+$/, "");
const q = process.argv[3] || "metrology";
const res = await fetch(`${origin}/v1/search/all?q=${encodeURIComponent(q)}&limit=5`);
if (!res.ok) { console.error(`HTTP ${res.status}`); process.exit(1); }
const body = await res.json();
console.log(JSON.stringify({ query: body.query, corpora: body.corpora, count: body.count }, null, 2));
const bad = (body.corpora ?? []).filter((c) => c.status !== "ok" || c.count < 1);
if (!body.corpora?.length || bad.length) { console.error("search-all smoke failed:", bad); process.exit(1); }
if (!(body.results?.length > 0)) { console.error("no federated results"); process.exit(1); }
console.log(`search-all smoke ok: ${body.corpora.length} corpora, ${body.results.length} results`);
