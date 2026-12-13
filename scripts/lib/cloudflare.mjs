// Pure Cloudflare CLI output parsers + account auto-resolution helper.
// Allows single-account Cloudflare users to run provision/ingest/teardown
// without manually looking up and exporting CLOUDFLARE_ACCOUNT_ID.
import { execFileSync } from "node:child_process";

/** Parse `wrangler whoami` stdout into [{ name, id }]. */
export function parseWhoamiAccounts(text) {
  const accounts = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/[│|]\s*(.+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]/i);
    if (m) accounts.push({ name: m[1].trim(), id: m[2].toLowerCase() });
  }
  return accounts;
}

const IGNORED_DEPLOY_HOSTS = new Set(["developers.cloudflare.com", "dash.cloudflare.com"]);

/** Extract the deployed worker URL from `wrangler deploy` stdout, if present. */
export function parseDeployedUrl(text) {
  const urls = [...String(text ?? "").matchAll(/https:\/\/[a-z0-9.-]+\.(?:workers\.dev|[a-z]{2,})\b/gi)]
    .map((m) => m[0].replace(/\/+$/, ""));
  return urls.find((u) => {
    try { return !IGNORED_DEPLOY_HOSTS.has(new URL(u).hostname.toLowerCase()); }
    catch { return false; }
  }) ?? null;
}

/**
 * Resolve the Cloudflare account ID:
 * 1. CLOUDFLARE_ACCOUNT_ID from env if set.
 * 2. Otherwise query `npx wrangler whoami`: if exactly one account is found,
 *    use it automatically; if multiple or none, return null with diagnostic info.
 */
export function detectCloudflareAccount({ env = process.env, runWhoami } = {}) {
  const fromEnv = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (fromEnv) return { id: fromEnv, source: "env", accounts: [] };
  try {
    const out = runWhoami
      ? runWhoami()
      : execFileSync("npx", ["wrangler", "whoami"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024 });
    const accounts = parseWhoamiAccounts(out);
    if (accounts.length === 1) {
      return { id: accounts[0].id, name: accounts[0].name, source: "whoami", accounts };
    }
    return { id: null, source: accounts.length > 1 ? "ambiguous" : "unauthenticated", accounts };
  } catch {
    return { id: null, source: "unauthenticated", accounts: [] };
  }
}

/**
 * Resolve the account ID or exit with an actionable operator message (never
 * logging the account ID value itself).
 */
export function requireAccountId() {
  const res = detectCloudflareAccount();
  if (res.id) {
    if (res.source === "whoami") console.log(`Cloudflare account: auto-selected "${res.name}" from wrangler whoami`);
    return res.id;
  }
  if (res.source === "ambiguous") {
    console.error(`Multiple Cloudflare accounts are available (${res.accounts.map((a) => a.name).join(", ")}).`);
    console.error("Run `npx wrangler whoami`, pick the target account, and export CLOUDFLARE_ACCOUNT_ID=<id>.");
    process.exit(2);
  }
  console.error("CLOUDFLARE_ACCOUNT_ID not set and wrangler is not logged in. Run `npx wrangler login` first.");
  process.exit(2);
}
