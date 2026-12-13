import { describe, expect, it } from "vitest";
import { parseWhoamiAccounts, parseDeployedUrl, detectCloudflareAccount } from "../scripts/lib/cloudflare.mjs";

const WHOAMI_SINGLE = `
 ⛅️ wrangler 4.168.0
┌──────────────────┬──────────────────────────────────┐
│ Account Name     │ Account ID                       │
├──────────────────┼──────────────────────────────────┤
│ Acme Standards   │ 0123456789abcdef0123456789abcdef │
└──────────────────┴──────────────────────────────────┘
`;

const WHOAMI_MULTI = `
┌────────────┬──────────────────────────────────┐
│ Account A  │ 0123456789abcdef0123456789abcdef │
│ Account B  │ fedcba9876543210fedcba9876543210 │
└────────────┴──────────────────────────────────┘
`;

describe("cloudflare CLI helpers", () => {
  it("parses account rows from wrangler whoami output", () => {
    expect(parseWhoamiAccounts(WHOAMI_SINGLE)).toEqual([
      { name: "Acme Standards", id: "0123456789abcdef0123456789abcdef" },
    ]);
    expect(parseWhoamiAccounts(WHOAMI_MULTI)).toHaveLength(2);
  });

  it("extracts deployed worker URLs from wrangler deploy output", () => {
    const out = "Uploaded my-vocab (3.1s)\nDeployed my-vocab triggers\n  https://my-vocab.acme.workers.dev\n";
    expect(parseDeployedUrl(out)).toBe("https://my-vocab.acme.workers.dev");
    expect(parseDeployedUrl("See https://developers.cloudflare.com/workers/")).toBeNull();
  });

  it("auto-selects the account when whoami returns exactly one, and flags ambiguity when multiple exist", () => {
    expect(detectCloudflareAccount({ env: { CLOUDFLARE_ACCOUNT_ID: "abc" } })).toEqual({
      id: "abc", source: "env", accounts: [],
    });
    expect(detectCloudflareAccount({ env: {}, runWhoami: () => WHOAMI_SINGLE })).toMatchObject({
      id: "0123456789abcdef0123456789abcdef", name: "Acme Standards", source: "whoami",
    });
    expect(detectCloudflareAccount({ env: {}, runWhoami: () => WHOAMI_MULTI })).toMatchObject({
      id: null, source: "ambiguous",
    });
    expect(detectCloudflareAccount({ env: {}, runWhoami: () => "Not logged in" })).toMatchObject({
      id: null, source: "unauthenticated",
    });
  });
});
