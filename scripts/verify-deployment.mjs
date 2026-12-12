#!/usr/bin/env node
// Verify a deployment with one command: the API golden suite against the
// origin, then the real-browser smoke against the browser mount. One exit
// code — a deployment is verified when both pass.
//
//   node scripts/verify-deployment.mjs https://vocab.acme.org [--mount vocab]
//
// Exits non-zero and names the failing suite otherwise.
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const ORIGIN = (opt("origin") ?? args.find((a) => a.startsWith("http")) ?? "").replace(/\/$/, "");
const MOUNT = opt("mount") ?? "vocab";
if (!ORIGIN) { console.error("usage: verify-deployment.mjs <origin> [--mount <segment>]"); process.exit(2); }

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const here = { stdio: "inherit", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID } };

const golden = spawnSync("node", [resolve(root, "scripts/golden.mjs"), ORIGIN], here);
const smoke = spawnSync("node", [resolve(root, "scripts/smoke.mjs"), `${ORIGIN}/${MOUNT}`], here);

console.log(`\nverify ${ORIGIN}: golden ${golden.status === 0 ? "PASS" : "FAIL"}, smoke ${smoke.status === 0 ? "PASS" : "FAIL"}`);
process.exit(golden.status === 0 && smoke.status === 0 ? 0 : 1);
