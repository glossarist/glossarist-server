#!/usr/bin/env node
// Editorial workflow round-trip (#45 DONE criterion): drive a proposal
// through the full lifecycle against a SCRATCH dataset repository —
// draft → submitted → under-review → accepted(=merged) — using the
// LocalGitBridge (scripts/local-bridge.mjs). This proves the proposal
// machinery end-to-end without any cloud token; the production path swaps
// LocalGitBridge for GitHubBridge (GH_TOKEN) and nothing else changes.
// Usage: node scripts/proposal-roundtrip.mjs [scratch-root]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { LocalGitBridge } from "./local-bridge.mjs";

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
const bridge = new LocalGitBridge(SCRATCH);
const proposalId = `prop-${Date.now()}`;
const changes = [{ op: "update", uuid: "1.1", data: { definition: "property of a phenomenon, body, or substance that may be distinguished qualitatively" } }];

log("draft", `proposal ${proposalId} created (1 change against ${REGISTER})`);
const opened = bridge.open({ proposalId, register: REGISTER, title: "Refine the definition of quantity", changes });
log("submitted", `PR open: ${opened.prUrl}`);

log("under-review", "control body picked it up");
const merged = bridge.merge({ proposalId, register: REGISTER });
log("accepted", `PR merged into main — published ${merged.sha.slice(0, 10)}`);

// --- 3. verify the SSOT actually changed ------------------------------------
const publishedPath = join(repo, "proposals", `${proposalId}.json`);
const published = existsSync(publishedPath) ? JSON.parse(readFileSync(publishedPath, "utf8")) : null;
if (!published || !published.title) { console.error("ROUND-TRIP FAILED: published content missing from main"); process.exit(1); }
const logLine = execFileSync("git", ["log", "--oneline", "-2"], { cwd: repo, encoding: "utf8" });
console.log("\nmain history after the round-trip:");
console.log(logLine.split("\n").map((l) => "  " + l).join("\n"));
console.log(`\nROUND-TRIP COMPLETE: draft → submitted → under-review → accepted (published ${merged.sha.slice(0, 10)}); ${events.length} lifecycle events`);

