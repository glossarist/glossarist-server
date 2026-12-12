#!/usr/bin/env node
// Verify a deployment with one command: the API golden suite against the
// origin, then the real-browser smoke against the browser mount. One exit
// code — a deployment is verified when both pass.
//
//   node scripts/verify-deployment.mjs [origin] [--config wrangler.<name>.jsonc]
//        [--mount vocab] [--suite core|full] [--cases a,b]
//
// --config supplies default origin (CANONICAL_ORIGIN) and mount (BROWSER_MOUNT).
// --suite core (default) runs only the deployment-agnostic golden cases;
// --suite full adds the reference deployment's tenant-specific ones.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseWranglerConfig } from "./lib/deployment-config.mjs";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const VALUED = new Set(["mount", "suite", "cases", "origin", "config"]);
const CONFIG_PATH = opt("config") ? resolve(opt("config")) : null;
let dep = {};
if (CONFIG_PATH) {
  if (!existsSync(CONFIG_PATH)) { console.error(`deployment config not found: ${CONFIG_PATH}`); process.exit(2); }
  dep = parseWranglerConfig(readFileSync(CONFIG_PATH, "utf8"));
}
const positionalOrigin = args.find((a, i) => a.startsWith("http") && !(i > 0 && VALUED.has(args[i - 1].slice(2))));
const ORIGIN = (opt("origin") ?? positionalOrigin ?? dep.canonicalOrigin ?? "").replace(/\/$/, "");
const MOUNT = (opt("mount") ?? dep.browserMount ?? "vocab").replace(/^\/+|\/+$/g, "");
const SUITE = opt("suite") ?? "core";
const CASES = opt("cases");
if (!ORIGIN) { console.error("usage: verify-deployment.mjs [origin] [--config wrangler.<name>.jsonc] [--mount <segment>] [--suite core|full] [--cases a,b]"); process.exit(2); }

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const here = { stdio: "inherit", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID } };

const goldenArgs = [resolve(root, "scripts/golden.mjs"), ORIGIN, "--suite", SUITE, "--mount", MOUNT];
if (CASES) goldenArgs.push("--cases", CASES);
const golden = spawnSync("node", goldenArgs, here);
const smoke = spawnSync("node", [resolve(root, "scripts/smoke.mjs"), `${ORIGIN}/${MOUNT}`], here);

console.log(`\nverify ${ORIGIN} (suite ${SUITE}, mount /${MOUNT}): golden ${golden.status === 0 ? "PASS" : "FAIL"}, smoke ${smoke.status === 0 ? "PASS" : "FAIL"}`);
process.exit(golden.status === 0 && smoke.status === 0 ? 0 : 1);
