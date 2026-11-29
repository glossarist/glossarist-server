#!/usr/bin/env node
// Editorial workflow round-trip (#45 DONE criterion; #47 slice 2b makes
// the PR carry real file writes): drive a proposal through the full
// lifecycle against a SCRATCH dataset repository — draft → submitted →
// under-review → accepted(=merged) — using the LocalGitBridge
// (scripts/local-bridge.mjs). The change payload is the editor's wire
// shape (a gl:-prefixed JSON-LD localization, exactly what the web
// editor submits); src/editor/changes.ts renders it into the v3
// dataset file that the bridge commits. This proves the proposal
// machinery end-to-end without any cloud token; the production path
// swaps LocalGitBridge for GitHubBridge (GH_TOKEN) and nothing else
// changes.
// Usage: node scripts/proposal-roundtrip.mjs [scratch-root]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LocalGitBridge } from "./local-bridge.mjs";
import { changesToFiles } from "../src/editor/changes.ts";

const SCRATCH = resolve(process.argv[2] ?? "artifacts/proposal-scratch");
const REGISTER = "scratch-register";
const events = [];
const log = (state, note) => { events.push({ state, note }); console.log(`  [${state}] ${note}`); };

// --- 1. scratch dataset repository ----------------------------------------
rmSync(SCRATCH, { recursive: true, force: true });
const repo = join(SCRATCH, REGISTER);
mkdirSync(join(repo, "concepts"), { recursive: true });
const git = (args) => {
  const env = { ...process.env, GIT_AUTHOR_NAME: "scratch", GIT_AUTHOR_EMAIL: "scratch@example.org", GIT_COMMITTER_NAME: "scratch", GIT_COMMITTER_EMAIL: "scratch@example.org" };
  return execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
};
writeFileSync(join(repo, "concepts", "1.1.yaml"), "termid: 1.1\nlang: eng\nterms:\n  - term: quantity\n  - normative_status: preferred\n");
git(["init", "-q", "-b", "main"]);
git(["add", "."]);
git(["commit", "-q", "-m", "scratch dataset: initial concept 1.1"]);
console.log("scratch dataset repository ready:", repo);

// --- 2. the proposal lifecycle ---------------------------------------------
// The change payload exactly as the web editor submits it (#47 slice 2a):
// the concept identifier plus the gl:-prefixed JSON-LD localization
// (eng entry of vim-2012's concepts/1.1.json static data).
const changes = [{
  op: "update",
  uuid: "1.1",
  data: {
    "@id": "https://example.org/vocab/scratch/concept/1.1/eng",
    "@type": "gl:LocalizedConcept",
    "gl:languageCode": "eng",
    "gl:entryStatus": "valid",
    "gl:designation": [
      { "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "quantity" },
    ],
    "gl:definition": [
      { "@type": "gl:DetailedDefinition", "gl:content": "property of a phenomenon, body, or substance, where the property has a magnitude that can be expressed as a number and a reference" },
    ],
    "gl:notes": [
      { "@type": "gl:DetailedDefinition", "gl:content": "A reference can be a {{1.9,measurement unit}}, a {{2.6,measurement procedure}},\na {{5.13,reference material}}, or a combination of such." },
    ],
    "gl:dates": [{ "gl:dateType": "accepted", "gl:date": "2012-01-01T00:00:00+00:00" }],
  },
}];

// Production path (src/proposals.ts): render the changes into dataset
// files at bridge.open time, then hand both to the bridge.
const files = changesToFiles(changes);

log("draft", `proposal created (1 change against ${REGISTER}; ${files.length} file: ${files[0].path})`);
const bridge = new LocalGitBridge(SCRATCH);
const proposalId = `prop-${Date.now()}`;
const opened = bridge.open({ proposalId, register: REGISTER, title: "Refine the definition of quantity", changes, files });
log("submitted", `PR open: ${opened.prUrl}`);

log("under-review", "control body picked it up");
const merged = bridge.merge({ proposalId, register: REGISTER });
log("accepted", `PR merged into main — published ${merged.sha.slice(0, 10)}`);

// --- 3. verify the SSOT actually changed ------------------------------------
const publishedPath = join(repo, "concepts", "1.1.yaml");
const published = existsSync(publishedPath) ? readFileSync(publishedPath, "utf8") : "";
const expectations = [
  ["v3 concept doc (identifier)", /data:\n  identifier: '1\.1'/],
  ["localized_concepts map", /localized_concepts:\n    eng: '1\.1'/],
  ["schema_version", /schema_version: '3'/],
  ["designation", /designation: quantity/],
  ["normative status", /normative_status: preferred/],
  ["definition content", /magnitude that can be expressed as a number and a reference/],
  ["multi-line note block", /\|-\n      A reference can be a \{\{1\.9,measurement unit\}\}/],
  ["entry status", /entry_status: valid/],
  ["accepted date", /- type: accepted\n    date: '2012-01-01T00:00:00\+00:00'/],
];
const missing = expectations.filter(([, re]) => !re.test(published));
if (missing.length > 0) {
  console.error("ROUND-TRIP FAILED: published concepts/1.1.yaml is missing:");
  for (const [label] of missing) console.error("  - " + label);
  process.exit(1);
}
const logLine = execFileSync("git", ["log", "--oneline", "-2"], { cwd: repo, encoding: "utf8" });
console.log("\nmain history after the round-trip:");
console.log(logLine.split("\n").map((l) => "  " + l).join("\n"));
console.log(`\nROUND-TRIP COMPLETE: draft → submitted → under-review → accepted (published ${merged.sha.slice(0, 10)}); ${events.length} lifecycle events; concepts/1.1.yaml carries the v3 localization write`);
