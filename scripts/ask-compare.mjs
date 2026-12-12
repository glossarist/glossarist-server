#!/usr/bin/env node
// #37 AI Search trial — 20-query comparison harness.
//
// Arm A (semantic, runs today): production /v1/search?semantic=true — the
// shipped bge-m3 + Vectorize stack. Arm B (AI Search): /v1/ask?mode=search
// against the ASK_SEARCH instance — activates when the owner creates the
// instance (dash-created API token; see docs/EVIDENCE.md #37).
//
// Usage:
//   node scripts/ask-compare.mjs --origin https://vocab.oimlsmart.org --arm semantic
//   node scripts/ask-compare.mjs --origin https://vocab.oimlsmart.org --arm ask
// Writes docs/ask-compare/<arm>.json + a markdown fragment per query.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const ORIGIN = (opt("origin") ?? "").replace(/\/$/, "");
if (!ORIGIN) { console.error("--origin <worker url> is required"); process.exit(2); }
const ARM = opt("arm") ?? "semantic";
if (!["semantic", "ask"].includes(ARM)) { console.error("--arm must be semantic or ask"); process.exit(1); }

// 20 questions in the two shapes users actually ask: term lookups ("what is
// X") and concept hunts ("which term covers X"). Gold = the designation (or
// the concept pair) a correct register answer must surface in the top hits.
const QUERIES = [
  { q: "What is the ampere?", gold: "ampere" },
  { q: "Definition of measurement uncertainty", gold: "measurement uncertainty" },
  { q: "What does the VIM call the value of a quantity?", gold: "quantity value" },
  { q: "Which term covers a measuring instrument's ability to show small differences?", gold: "resolution" },
  { q: "What is metrological traceability?", gold: "metrological traceability" },
  { q: "Definition of calibration", gold: "calibration" },
  { q: "What is a quantity kind?", gold: "kind of quantity" },
  { q: "Difference between accuracy and precision", gold: "precision" },
  { q: "What is a primary standard?", gold: "primary standard" },
  { q: "Which concept describes comparison of measurements?", gold: "comparison" },
  { q: "What is the mole?", gold: "mole" },
  { q: "Definition of verification in metrology", gold: "verification" },
  { q: "What term means the smallest detectable change in a measurand?", gold: "discrimination" },
  { q: "What is measurement repeatability?", gold: "measurement repeatability" },
  { q: "Which term covers systematic error correction?", gold: "correction" },
  { q: "What is a reference material?", gold: "reference material" },
  { q: "Definition of the candela", gold: "candela" },
  { q: "What is a derived unit?", gold: "derived unit" },
  { q: "Which concept covers stability of a measuring system?", gold: "measurement stability" },
  { q: "What does measurand mean?", gold: "measurand" },
];

const urlFor = (q) =>
  ARM === "semantic"
    ? `${ORIGIN}/v1/search?semantic=true&limit=5&q=${encodeURIComponent(q)}`
    : `${ORIGIN}/v1/ask?mode=search&limit=5&q=${encodeURIComponent(q)}`;

const hitKey = (h) => `${h.register ?? "?"}:${h.identifier ?? h.uuid ?? "?"}:${h.designation ?? h.source ?? "?"}`;

async function run() {
  const rows = [];
  let errors = 0;
  for (const { q, gold } of QUERIES) {
    try {
      const res = await fetch(urlFor(q), { headers: { accept: "application/json" } });
      const body = await res.json();
      if (!res.ok) { rows.push({ q, gold, status: res.status, error: body.title ?? "request failed" }); errors++; continue; }
      const hits = ARM === "semantic"
        ? (body.hits ?? []).slice(0, 3).map((h) => ({ key: hitKey(h), score: h.score }))
        : (body.citations ?? []).slice(0, 3).map((c) => ({ key: c.source ?? "?", score: c.score }));
      const goldTokens = gold.toLowerCase().split(/\s+/);
      const hit1 = (hits[0]?.key ?? "").toLowerCase();
      rows.push({
        q, gold,
        top: hits,
        gold_in_top3: hits.some((h) => goldTokens.every((t) => h.key.toLowerCase().includes(t))),
        gold_first_hit: goldTokens.every((t) => hit1.includes(t)),
      });
    } catch (e) {
      rows.push({ q, gold, error: String(e.message ?? e).slice(0, 120) });
      errors++;
    }
  }
  const scored = rows.filter((r) => !r.error);
  const summary = {
    arm: ARM,
    origin: ORIGIN,
    queries: QUERIES.length,
    errors,
    gold_first_hit: scored.filter((r) => r.gold_first_hit).length,
    gold_in_top3: scored.filter((r) => r.gold_in_top3).length,
  };
  const dir = resolve("docs/ask-compare");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ARM}.json`), JSON.stringify({ summary, rows }, null, 2) + "\n");
  const md = [
    `# ${ARM} arm — ${ORIGIN}`,
    "",
    `gold_first_hit ${summary.gold_first_hit}/${summary.queries} · gold_in_top3 ${summary.gold_in_top3}/${summary.queries} · errors ${errors}`,
    "",
    ...rows.map((r) => `- ${r.error ? `ERROR ${r.error}` : `gold_first=${r.gold_first_hit} gold_top3=${r.gold_in_top3} — \`${r.q}\` → ${r.top.map((h) => `${h.key} (${h.score})`).join("; ") || "no hits"}`}`),
    "",
  ].join("\n");
  writeFileSync(join(dir, `${ARM}.md`), md);
  console.log(JSON.stringify(summary));
  if (errors > 0) process.exit(2);
}

await run();
