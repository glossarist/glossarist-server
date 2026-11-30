#!/usr/bin/env node
// Editorial workflow round-trip (#45 DONE criterion; #47 slice 2b makes
// the PR carry real file writes): drive proposals through the full
// lifecycle against a SCRATCH dataset repository — draft → submitted →
// under-review → accepted(=merged) — using the LocalGitBridge
// (scripts/local-bridge.mjs). The change payloads are the editor's wire
// shapes exactly as the web editor submits them; src/editor/changes.ts
// renders them into the v3 dataset file that the bridge commits:
//   scenario 1 — a gl:-prefixed JSON-LD localization (concept-form.ts's
//                edit path), proving the original slice-2b write;
//   scenario 2 — a WHOLE-CONCEPT-DOC payload (concept-browser#274
//                translate slice: adding fra seeds the full wire concept
//                with the new language placed under gl:localizedConcept),
//                proving wireConceptToConceptDoc renders the full
//                multi-doc file with the eng content unchanged and the
//                fra localization added.
// This proves the proposal machinery end-to-end without any cloud token;
// the production path swaps LocalGitBridge for GitHubBridge (GH_TOKEN)
// and nothing else changes.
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

// --- 2. scenario 1: the localization edit path ------------------------------
// The change payload exactly as the web editor submits it (#47 slice 2a):
// the concept identifier plus the gl:-prefixed JSON-LD localization
// (eng entry of vim-2012's concepts/1.1.json static data).
const ENG_LOCALIZATION = {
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
};
const changes = [{
  op: "update",
  uuid: "1.1",
  data: ENG_LOCALIZATION,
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

// --- 4. scenario 2: the whole-concept-doc path (translate slice #274) -------
// Adding a NEW localization is a concept-level change, so the editor
// carries the WHOLE wire concept with the seeded target language placed
// under gl:localizedConcept (translationPayload's NEW-localization shape):
// concept-level envelope bookkeeping, gl:identifier, gl:status, the
// existing eng localization VERBATIM, and the fra seed.
const baselineDocs = published.split("\n---\n");
const conceptDocChanges = [{
  op: "update",
  uuid: "1.1",
  data: {
    "@context": "https://glossarist.org/ns/context.jsonld",
    "@id": "https://example.org/vocab/scratch/concept/1.1",
    "@type": "gl:Concept",
    "gl:identifier": "1.1",
    "gl:status": "valid",
    "gl:localizedConcept": {
      eng: ENG_LOCALIZATION,
      fra: {
        "@id": "https://example.org/vocab/scratch/concept/1.1/fra",
        "@type": "gl:LocalizedConcept",
        "gl:languageCode": "fra",
        "gl:entryStatus": "valid",
        "gl:designation": [
          { "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "grandeur" },
        ],
        "gl:definition": [
          { "@type": "gl:DetailedDefinition", "gl:content": "attribut d'un phénomène, d'un corps ou d'une substance, que l'on peut exprimer quantitativement par un nombre et une référence" },
        ],
        "gl:dates": [{ "gl:dateType": "accepted", "gl:date": "2012-01-01T00:00:00+00:00" }],
      },
    },
  },
}];
const conceptDocFiles = changesToFiles(conceptDocChanges);
log("draft", `proposal created (1 whole-concept-doc change against ${REGISTER}; ${conceptDocFiles.length} file: ${conceptDocFiles[0].path})`);
const proposalId2 = `prop-${Date.now()}`;
const opened2 = bridge.open({ proposalId: proposalId2, register: REGISTER, title: "Add the fra localization of quantity", changes: conceptDocChanges, files: conceptDocFiles });
log("submitted", `PR open: ${opened2.prUrl}`);
log("under-review", "control body picked it up");
const merged2 = bridge.merge({ proposalId: proposalId2, register: REGISTER });
log("accepted", `PR merged into main — published ${merged2.sha.slice(0, 10)}`);

// --- 5. verify the fra addition kept eng byte-identical ----------------------
const afterConceptDoc = readFileSync(publishedPath, "utf8");
const afterDocs = afterConceptDoc.split("\n---\n");
const conceptDocExpectations = [
  ["head doc localized_concepts map (eng + fra)", /localized_concepts:\n    eng: '1\.1'\n    fra: '1\.1'/],
  ["head doc document-level status (from gl:status)", /\nstatus: valid\n/],
  ["fra localization doc", /language_code: fra/],
  ["fra designation", /designation: grandeur/],
  ["fra definition content", /attribut d''un phénomène, d''un corps ou d''une substance/],
];
const missing2 = conceptDocExpectations.filter(([, re]) => !re.test(afterConceptDoc));
if (missing2.length > 0) {
  console.error("ROUND-TRIP FAILED (concept-doc scenario): published concepts/1.1.yaml is missing:");
  for (const [label] of missing2) console.error("  - " + label);
  process.exit(1);
}
if (afterDocs.length !== 3) {
  console.error(`ROUND-TRIP FAILED (concept-doc scenario): expected 3 docs (head + eng + fra), found ${afterDocs.length}`);
  process.exit(1);
}
// The split leaves the file's trailing newline on the LAST doc, so compare
// the eng doc (an interior doc after the fra addition) newline-trimmed.
const trimDoc = (doc) => doc.replace(/\n$/, "");
if (trimDoc(afterDocs[1]) !== trimDoc(baselineDocs[1])) {
  console.error("ROUND-TRIP FAILED (concept-doc scenario): the eng localization doc changed when adding fra — whole-concept payloads must render existing localizations verbatim");
  process.exit(1);
}

const logLine = execFileSync("git", ["log", "--oneline", "-3"], { cwd: repo, encoding: "utf8" });
console.log("\nmain history after the round-trips:");
console.log(logLine.split("\n").map((l) => "  " + l).join("\n"));
console.log(`\nROUND-TRIP COMPLETE: two proposals, both draft → submitted → under-review → accepted (last published ${merged2.sha.slice(0, 10)}); ${events.length} lifecycle events; scenario 1 carried the v3 localization write, scenario 2 carried the whole-concept-doc write (head + eng + fra; eng doc byte-identical)`);
