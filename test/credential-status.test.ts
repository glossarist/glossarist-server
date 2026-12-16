// Verify-time credential status resolution (#48 §5): the issuer's live status
// list is read — W3C Bitstring Status List v1.0 and a plain JSON status list —
// and any unreachable / malformed list stays an honest status-unavailable.
import { afterEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { resolveCredentialStatus } from "../src/credential-status.js";
import type { PocAttestation } from "../src/recognized-entities/poc.js";
import type { Env } from "../src/types.js";

function att(credOver: Record<string, unknown> = {}, attOver: Record<string, unknown> = {}): PocAttestation {
  return {
    credential: {
      "@context": ["https://www.w3.org/ns/credentials/v2"],
      type: ["VerifiableCredential"],
      issuer: "https://issuer.example",
      issuanceDate: "2026-01-01T00:00:00Z",
      credentialSubject: { id: "vim-2012/1.1", name: "x", type: "register-entry" },
      proof: {
        type: "DataIntegrityProof",
        cryptosuite: "eddsa-jcs-2023-poc",
        verificationMethod: "https://issuer.example#key-1",
        proofPurpose: "assertionMethod",
        proofValue: "x",
      },
      ...credOver,
    },
    proofSuite: "eddsa-jcs-2023-poc",
    ...attOver,
  } as unknown as PocAttestation;
}

const envWithoutKv = {} as Env;

afterEach(() => vi.unstubAllGlobals());

describe("resolveCredentialStatus — plain JSON status list", () => {
  it("reads valid / suspended / revoked keyed by credential id", async () => {
    for (const status of ["valid", "suspended", "revoked"] as const) {
      vi.stubGlobal("fetch", (async () => new Response(JSON.stringify({ statuses: { "urn:cred:1": status } }), { status: 200 })) as typeof fetch);
      const result = await resolveCredentialStatus(envWithoutKv, att({ id: "urn:cred:1" }, { statusList: "https://issuer.example/statuses.json" }));
      expect(result).toBe(status);
    }
  });

  it("falls back to credentialSubject.id and the stored record id as keys", async () => {
    vi.stubGlobal("fetch", (async () => new Response(JSON.stringify({ statuses: { "vim-2012/1.1": "suspended" } }), { status: 200 })) as typeof fetch);
    const result = await resolveCredentialStatus(envWithoutKv, att({}, { statusList: "https://issuer.example/statuses.json" }));
    expect(result).toBe("suspended");
  });

  it("an unknown credential in a reachable list stays status-unavailable", async () => {
    vi.stubGlobal("fetch", (async () => new Response(JSON.stringify({ statuses: {} }), { status: 200 })) as typeof fetch);
    const result = await resolveCredentialStatus(envWithoutKv, att({ id: "urn:cred:1" }, { statusList: "https://issuer.example/statuses.json" }));
    expect(result).toBe("status-unavailable");
  });
});

describe("resolveCredentialStatus — W3C Bitstring Status List v1.0", () => {
  function bitstring(purpose: string, setIndex: number | null): string {
    const bits = new Uint8Array(16);
    if (setIndex !== null) bits[setIndex >> 3]! |= 1 << (setIndex % 8);
    const gz = gzipSync(bits);
    return JSON.stringify({ credentialSubject: { statusPurpose: purpose, encodedList: "u" + gz.toString("base64url") } });
  }
  const cs = (url: string, index: number) => ({ credentialStatus: { type: "BitstringStatusListEntry", statusListCredential: url, statusListIndex: String(index), statusPurpose: "revocation" } });

  it("bit 0 → valid; bit 1 with revocation → revoked; with suspension → suspended", async () => {
    const url = "https://issuer.example/status/list.json";
    vi.stubGlobal("fetch", (async () => new Response(bitstring("revocation", 5), { status: 200 })) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, att(cs(url, 4)))).toBe("valid");
    expect(await resolveCredentialStatus(envWithoutKv, att(cs(url, 5)))).toBe("revoked");

    vi.stubGlobal("fetch", (async () => new Response(bitstring("suspension", 5), { status: 200 })) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, att(cs(url, 5)))).toBe("suspended");
  });

  it("an index beyond the bitstring is status-unavailable, not a silent pass", async () => {
    const url = "https://issuer.example/status/list.json";
    vi.stubGlobal("fetch", (async () => new Response(bitstring("revocation", null), { status: 200 })) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, att(cs(url, 999)))).toBe("status-unavailable");
  });

  it("a credentialStatus list URL alone resolves the bitstring when the envelope carries no statusList", async () => {
    const url = "https://issuer.example/status/list.json";
    vi.stubGlobal("fetch", (async () => new Response(bitstring("revocation", 7), { status: 200 })) as typeof fetch);
    const a = att(cs(url, 7));
    expect(a.statusList).toBeUndefined();
    expect(await resolveCredentialStatus(envWithoutKv, a)).toBe("revoked");
  });
});

describe("resolveCredentialStatus — honesty on unreachable or malformed lists", () => {
  it("network failure, non-2xx, non-JSON, and bad gzip all stay status-unavailable", async () => {
    const a = att({ id: "urn:cred:1" }, { statusList: "https://issuer.example/statuses.json" });
    vi.stubGlobal("fetch", (async () => { throw new Error("down"); }) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, a)).toBe("status-unavailable");

    vi.stubGlobal("fetch", (async () => new Response("nope", { status: 404 })) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, a)).toBe("status-unavailable");

    vi.stubGlobal("fetch", (async () => new Response("not json", { status: 200 })) as typeof fetch);
    expect(await resolveCredentialStatus(envWithoutKv, a)).toBe("status-unavailable");

    const badBits = JSON.stringify({ credentialSubject: { statusPurpose: "revocation", encodedList: "u" + Buffer.from("not-gzip").toString("base64url") } });
    vi.stubGlobal("fetch", (async () => new Response(badBits, { status: 200 })) as typeof fetch);
    const withIndex = att({ credentialStatus: { statusListCredential: "https://issuer.example/status/list.json", statusListIndex: "1" } });
    expect(await resolveCredentialStatus(envWithoutKv, withIndex)).toBe("status-unavailable");
  });

  it("a non-https status pointer is refused without fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    const result = await resolveCredentialStatus(envWithoutKv, att({}, { statusList: "http://insecure.example/status.json" }));
    expect(result).toBe("status-unavailable");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("resolveCredentialStatus — KV cache (short TTL)", () => {
  it("caches the fetched list document for 60 seconds and reuses it on the next verify", async () => {
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => { store.set(k, v); },
    };
    const env = { VERSIONS: kv } as unknown as Env;
    let calls = 0;
    vi.stubGlobal("fetch", (async () => {
      calls++;
      return new Response(JSON.stringify({ statuses: { "urn:cred:1": "revoked" } }), { status: 200 });
    }) as typeof fetch);
    const a = att({ id: "urn:cred:1" }, { statusList: "https://issuer.example/statuses.json" });
    expect(await resolveCredentialStatus(env, a)).toBe("revoked");
    expect(await resolveCredentialStatus(env, a)).toBe("revoked");
    expect(calls).toBe(1);
  });
});
