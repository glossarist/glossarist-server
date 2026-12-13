// `npm run init` — zero-account first-run wizard: everything between "I have
// Node 24" and "my complete vocabulary service is running on my laptop", in
// one command. No Cloudflare login, no account id, no secrets.
//
//   node scripts/init.mjs [target-dir] [--id my-vocab] [--title "My Vocabulary"]
//        [--base-path /vocab] [--port 8787] [--skip-build] [--skip-install]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const VALUED = new Set(["id", "title", "base-path", "port", "dir"]);
const positional = args.find((a, i) => !a.startsWith("--") && !(i > 0 && VALUED.has(args[i - 1].slice(2))));
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const TARGET = resolve(positional ?? "my-vocab");
const ID = opt("id") ?? (positional ? positional.replace(/[^a-zA-Z0-9-_]/g, "-").toLowerCase() : "my-vocab");
const TITLE = opt("title") ?? "My Vocabulary";
const BASE_PATH = opt("base-path") ?? "/vocab";
const PORT = opt("port") ?? "8787";
const CHECK = args.includes("--check");
const SKIP_INSTALL = args.includes("--skip-install");
const SKIP_BUILD = args.includes("--skip-build");

const run = (label, cmd, cmdArgs, cwd) => {
  console.log(`\n— ${label}`);
  console.log(`  $ ${cmd} ${cmdArgs.join(" ")}${cwd ? `  (in ${cwd})` : ""}`);
  const r = spawnSync(cmd, cmdArgs, { cwd: cwd ?? process.cwd(), stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error(`\nstep failed (${label}). Fix the issue above and re-run this wizard — completed steps are detected and skipped.`);
    process.exit(r.status ?? 1);
  }
};

console.log(`Glossarist zero-account quickstart
  project:  ${TARGET}
  site id:  ${ID} — "${TITLE}" served under ${BASE_PATH}
  server:   http://127.0.0.1:${PORT}
`);

// 1. Scaffold the concept-browser project (skipped when the register already exists).
if (existsSync(join(TARGET, "datasets", ID, "register.yaml"))) {
  console.log(`\n— Scaffold: ${TARGET} already contains a project — keeping it`);
} else {
  run("Scaffold the vocabulary project", "npx", ["-y", "@glossarist/concept-browser@latest", "init", "--id", ID, "--title", TITLE, "--base-path", BASE_PATH, TARGET]);
}

// 2. npm install in the project (skipped when node_modules exists).
if (SKIP_INSTALL || existsSync(join(TARGET, "node_modules"))) {
  console.log(`\n— Install: ${SKIP_INSTALL ? "skipped (--skip-install)" : "node_modules already present"}`);
} else {
  run("Install project dependencies", "npm", ["install"], TARGET);
}

// 3. Build the static site + data (skipped when a previous build is present).
if (SKIP_BUILD || existsSync(join(TARGET, "dist", "site-config.json"))) {
  console.log(`\n— Build: ${SKIP_BUILD ? "skipped (--skip-build)" : "dist/ already built (delete dist/ to force a rebuild)"}`);
} else {
  run("Build the static site", "npx", ["concept-browser", "build"], TARGET);
}

// 4. Boot the complete local server (this command runs until Ctrl-C).
const tryArgs = ["run", "try-local", "--", join(TARGET, "dist"), "--port", PORT, ...(CHECK ? ["--check"] : [])];
console.log(`\n— Boot the complete vocabulary service (front door, browser, /docs, REST, SPARQL, MCP)`);
console.log(`  $ npm ${tryArgs.join(" ")}\n`);
const local = spawnSync("npm", tryArgs, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
process.exit(local.status ?? 0);
