// Verifiable credentials bound to register items (#48): the route contract on
// REAL SQLite (schema.sql) and REAL WebCrypto keys (Ed25519; ML-DSA when the
// runtime has it). The design note's lines are tested as behavior: the
// register issues only its own facts, records third-party attestations
// verbatim with provenance, and verifies as a read model with honest
// outcomes for tampering, expiry and unreachable verification methods.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import { entitiesFromWorkflowConfig } from "../src/credentials.js";
import { generateIssuerKeyPair, generateMlDsaKeyPair, supportsMlDsa, buildCredential, signCredential, mintAttestation, MLDSA_DEFAULT_PARAM_SET, POC_CRYPTOSUITE } from "../src/recognized-entities/poc.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const run = async (...a: unknown[]) => { const rows = stmt.all(...(a as never[])) as Record<string, unknown>[]; return { results: rows, first: rows[0] ?? null }; };
    return {
      bind: (...a: unknown[]) => ({ all: async () => ({ results: (await run(...a)).results }), first: async () => (await run(...a)).first, run: async () => run(...a) }),
      all: async () => ({ results: stmt.all() as Record<string, unknown>[] }),
      first: async () => (stmt.all() as Record<string, unknown>[])[0] ?? null,
      run: async () => ({ results: [] }),
    };
  }
}

const ISSUER = "https://vocab.example";
let env: Env;
let d1: SqliteD1;
const originalFetch = globalThis.fetch;

async function issuerJwk(): Promise<string> {
  const kp = await generateIssuerKeyPair();
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  const material: Record<string, JsonWebKey> = { ed25519: jwk };
  if (await supportsMlDsa(MLDSA_DEFAULT_PARAM_SET)) {
    const mq = await generateMlDsaKeyPair(MLDSA_DEFAULT_PARAM_SET);
    material.mldsa = (await crypto.subtle.exportKey("jwk", mq.privateKey)) as JsonWebKey;
  }
  return JSON.stringify(material);
}

beforeAll(async () => {
  d1 = new SqliteD1();
  d1.db.exec(`
    INSERT INTO registers(id, title, uri_base) VALUES ('vim-2012', 'VIM 2012', 'https://vocab.example');
    INSERT INTO meta(key, value) VALUES ('build_id', 'b1');
    INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('vim-2012', '1.1', 'quantity', 'valid', 'quantity'), ('vim-2012', '1.2', 'kind of quantity', 'valid', NULL);
    INSERT INTO designations VALUES ('vim-2012', '1.1', 'eng', 'quantity', NULL, 'quantity'), ('vim-2012', '1.1', 'fra', 'grandeur', NULL, 'grandeur');
    INSERT INTO concept_sources VALUES ('vim-2012', '1.1', 'urn:x:1', '1.1', 'authoritative');
    INSERT INTO entity_names VALUES ('vim-2012', 'oiml-biml', 'OIML/BIML', 'organization', NULL, NULL);
    INSERT INTO items(register, uuid, class, identifier, status, valid_from, valid_to) VALUES ('vim-2012', 'oiml-biml', 'recognized-entity', 'OIML/BIML', 'recognized', NULL, NULL);
    INSERT INTO workflow_config(register, spec) VALUES ('vim-2012', '{"rolesAndResponsibilities":{"registerOwner":{"name":"OIML/BIML","responsibilities":"owns the register"}}}');
  `);
  env = { DB: d1 as unknown as Env["DB"], ADMIN_TOKEN: "admin", VC_ISSUER_ID: ISSUER, VC_ISSUER_JWK: await issuerJwk() } as unknown as Env;
});
afterAll(() => { globalThis.fetch = originalFetch; });

const call = async (method: string, path: string, body?: unknown, token = "admin", e: Env = env) =>
  dispatch(new Request(`https://local${path}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), e, new URL(`https://local${path}`));

describe("credentials — keys", () => {
  it("publishes the public keys without private material", async () => {
    const res = await call("GET", "/v1/keys", undefined, "");
    expect(res.status).toBe(200);
    const body = await res.json() as { issuer: string; keys: { kid: string; kty: string; x?: string; alg?: string; pub?: string }[]; proofSuites: string[] };
    expect(body.issuer).toBe(ISSUER);
    expect(body.keys.map((k) => k.kid)).toEqual(["key-1", ...(body.proofSuites.length > 1 ? ["key-2"] : [])]);
    expect(JSON.stringify(body)).not.toContain('"d"');
    // An AKP (ML-DSA) key publishes its parameter set and raw public key —
    // the fields an external verifier needs (key-2 was a bare kty before).
    if (body.proofSuites.length > 1) {
      const mldsa = body.keys.find((k) => k.kid === "key-2");
      expect(mldsa?.kty).toBe("AKP");
      expect(mldsa?.alg).toBe(MLDSA_DEFAULT_PARAM_SET);
      expect(mldsa?.pub).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(mldsa?.pub).not.toContain("priv");
      expect(JSON.stringify(body)).not.toContain('"priv"');
    }
  });

  it("says so when no issuer key is configured", async () => {
    const res = await call("GET", "/v1/keys", undefined, "", {} as Env);
    expect((await res.json() as { note: string }).note).toMatch(/no issuer key/);
  });
});

describe("credentials — issue, verify, tamper, expire", () => {
  it("issues the register's own credential for an entry and it verifies", async () => {
    const res = await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "1.1" });
    expect(res.status).toBe(201);
    const body = await res.json() as { attestationId: string; attestation: { credential: { type: string[]; credentialSubject: Record<string, unknown>; proof: { verificationMethod: string; cryptosuite: string } } }; verification: { valid: boolean } };
    expect(body.attestation.credential.type).toEqual(["VerifiableCredential", "RegisterEntryCredential"]);
    expect(body.attestation.credential.credentialSubject.designations).toEqual({ eng: "quantity", fra: "grandeur" });
    expect(body.attestation.credential.credentialSubject.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.attestation.credential.credentialSubject.sources).toEqual([{ urn: "urn:x:1", clause: "1.1", kind: "authoritative" }]);
    expect(body.attestation.credential.proof.verificationMethod).toBe(`${ISSUER}#key-1`);
    expect(body.verification.valid).toBe(true);
  });

  it("the read model reports every attestation and stores a verification snapshot", async () => {
    const res = await call("POST", "/v1/registers/vim-2012/verify", { uuid: "1.1" }, "");
    expect(res.status).toBe(200);
    const body = await res.json() as { summary: { verified: number }; attestations: { valid: boolean; issuer: string; source: string }[] };
    expect(body.summary.verified).toBeGreaterThanOrEqual(1);
    expect(body.attestations[0].issuer).toBe(ISSUER);
    expect(body.attestations.every((a) => a.valid)).toBe(true);
    expect((d1.db.prepare("SELECT COUNT(*) AS n FROM verification_snapshots").get() as { n: number }).n).toBe(1);
  });

  it("a tampered credential fails verification (proof over canonical JSON)", async () => {
    const row = d1.db.prepare("SELECT credential FROM attestations LIMIT 1").get() as { credential: string };
    const forged = JSON.parse(row.credential) as { credentialSubject: { designations: Record<string, string> } };
    forged.credentialSubject.designations.eng = "totally different term";
    d1.db.exec(`UPDATE attestations SET credential = '${JSON.stringify(forged).replace(/'/g, "''")}'`);
    const res = await call("POST", "/v1/registers/vim-2012/verify", { uuid: "1.1" }, "");
    const body = await res.json() as { summary: { verified: number; invalid: number } };
    expect(body.summary.verified).toBe(0);
    expect(body.summary.invalid).toBeGreaterThanOrEqual(1);
  });

  it("an expired attestation is reported stale, not valid and not invalid", async () => {
    await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "1.2", validDays: 1 });
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const res = await call("POST", "/v1/registers/vim-2012/verify", { uuid: "1.2", now: later }, "");
    const body = await res.json() as { summary: { verified: number; stale: number }; attestations: { valid: boolean; reason?: string }[] };
    expect(body.summary.verified).toBe(0);
    expect(body.summary.stale).toBeGreaterThanOrEqual(1);
    expect(body.attestations[0].valid).toBe(false);
  });

  it("issues with the post-quantum suite when the runtime supports it", async () => {
    if (!(await supportsMlDsa(MLDSA_DEFAULT_PARAM_SET))) return;
    const res = await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "1.2", suite: "mlds-poc" });
    expect(res.status).toBe(201);
    const body = await res.json() as { attestation: { credential: { proof: { cryptosuite: string; verificationMethod: string } } }; verification: { valid: boolean } };
    expect(body.attestation.credential.proof.cryptosuite).toBe("mlds-poc");
    expect(body.attestation.credential.proof.verificationMethod).toBe(`${ISSUER}#key-2`);
    expect(body.verification.valid).toBe(true);
  });

  it("gates are honest: 401 without credentials, 503 without an issuer key, 404 for an unknown entry", async () => {
    expect((await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "1.1" }, "")).status).toBe(401);
    const noKey = { ...env, VC_ISSUER_JWK: undefined } as Env;
    expect((await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "1.1" }, "admin", noKey)).status).toBe(503);
    expect((await call("POST", "/v1/registers/vim-2012/credentials/entry", { uuid: "nope" })).status).toBe(404);
    expect((await call("POST", "/v1/registers/vim-2012/verify", { uuid: "nope" }, "")).status).toBe(404);
  });
});

describe("credentials — recognized entities", () => {
  it("derives entities from the register's published procedure configuration", () => {
    const entities = entitiesFromWorkflowConfig("vim-2012", { rolesAndResponsibilities: { registerOwner: { name: "OIML/BIML", responsibilities: "owns" }, controlBody: { name: "JCGM WG 2 control body" }, user: { name: "public" } } });
    expect(entities.map((e) => e.uuid)).toEqual(["oiml-biml", "jcgm-wg-2-control-body", "public"]);
    expect(entities[0].roles).toEqual(["registerOwner"]);
    expect(entities[2].kind).toBe("role-class");
  });

  it("issues a recognition credential naming the roles the configuration assigns", async () => {
    const res = await call("POST", "/v1/registers/vim-2012/credentials/entity", { uuid: "oiml-biml" });
    expect(res.status).toBe(201);
    const body = await res.json() as { attestation: { credential: { credentialSubject: { recognizedRoles: string[]; procedureConfigSha256: string; type: string } } }; verification: { valid: boolean } };
    expect(body.attestation.credential.credentialSubject.recognizedRoles).toEqual(["registerOwner"]);
    expect(body.attestation.credential.credentialSubject.type).toBe("organization");
    expect(body.verification.valid).toBe(true);
  });

  it("lists entities with their attestation count and last verification", async () => {
    await call("POST", "/v1/registers/vim-2012/verify", { uuid: "oiml-biml" }, "");
    const res = await call("GET", "/v1/entities?register=vim-2012", undefined, "");
    const body = await res.json() as { entities: { uuid: string; name: string; roles?: string[]; attestations: number; last_verification: { verified: number } | null }[] };
    expect(body.entities[0].uuid).toBe("oiml-biml");
    expect(body.entities[0].attestations).toBeGreaterThanOrEqual(1);
    expect(body.entities[0].roles).toEqual(["registerOwner"]);
    expect(body.entities[0].last_verification?.verified).toBeGreaterThanOrEqual(1);
    const one = await (await call("GET", "/v1/entities/oiml-biml?register=vim-2012", undefined, "")).json() as { name: string; roles?: string[]; attestations: unknown[]; lastVerification: { verified: number } };
    expect(one.name).toBe("OIML/BIML");
    expect(one.roles).toEqual(["registerOwner"]);
    expect(one.attestations.length).toBeGreaterThanOrEqual(1);
    expect(one.lastVerification.verified).toBeGreaterThanOrEqual(1);
  });
});

describe("credentials — third-party attestations (recorded, never vouched for)", () => {
  it("records a third-party attestation and verifies it through the issuer's did:web document", async () => {
    const issuer = "did:web:lab.example";
    const kp = await generateIssuerKeyPair();
    const publicJwk = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey;
    const method = `${issuer}#key-1`;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "https://lab.example/did.json") return new Response(JSON.stringify({ verificationMethod: [{ id: method, publicKeyJwk: publicJwk }] }), { headers: { "content-type": "application/did+json" } });
      return originalFetch(url as never);
    }) as typeof fetch;
    const credential = await signCredential(buildCredential({ issuer, entity: { id: "vim-2012/1.1", name: "quantity", type: "register-entry" } }), kp.privateKey, { verificationMethod: method });
    const attestation = mintAttestation(credential, { validFrom: "2026-01-01T00:00:00Z", validTo: "2030-01-01T00:00:00Z" });
    const res = await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "1.1", attestation, source: "received from the lab's accreditation portal, 2026-12-03" });
    expect(res.status).toBe(201);
    const body = await res.json() as { verification: { valid: boolean }; note: string };
    expect(body.verification.valid).toBe(true);
    expect(body.note).toMatch(/does not vouch/);
  });

  it("requires provenance, and refuses an attestation without a signed credential", async () => {
    expect((await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "1.1", attestation: { credential: { issuer: "x" } } })).status).toBe(400);
    expect((await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "1.1", attestation: { credential: { issuer: "x", proof: {} } }, source: "" })).status).toBe(400);
  });

  it("an unreachable verification method is reported unresolvable — never a silent pass", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 404 })) as typeof fetch;
    const kp = await generateIssuerKeyPair();
    const credential = await signCredential(buildCredential({ issuer: "https://gone.example", entity: { id: "vim-2012/1.1", name: "quantity", type: "register-entry" } }), kp.privateKey, { verificationMethod: "https://gone.example/keys#k" });
    await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "1.1", attestation: mintAttestation(credential), source: "test" });
    const res = await call("POST", "/v1/registers/vim-2012/verify", { uuid: "1.1" }, "");
    const body = await res.json() as { summary: { unresolvable: number }; attestations: { reason?: string }[] };
    expect(body.summary.unresolvable).toBeGreaterThanOrEqual(1);
    expect(body.attestations.some((a) => /unreachable/.test(a.reason ?? ""))).toBe(true);
  });
});

describe("credentials — live credential status lists at verify (#48 §5)", () => {
  const STATUS_ISSUER = "did:web:status-issuer.example";
  const METHOD = `${STATUS_ISSUER}#key-1`;
  const LIST_URL = "https://status.example/list.json";

  async function seedItem(uuid: string): Promise<void> {
    d1.db.exec(`INSERT OR REPLACE INTO concepts(register, uuid, identifier, status, title_eng) VALUES ('vim-2012', '${uuid}', 'status term', 'valid', NULL)`);
  }

  async function signedAttestation(id: string): Promise<{ attestation: ReturnType<typeof mintAttestation>; publicJwk: JsonWebKey }> {
    const kp = await generateIssuerKeyPair();
    const publicJwk = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey;
    const credential = await signCredential(
      { ...buildCredential({ issuer: STATUS_ISSUER, entity: { id: "vim-2012/status", name: "status term", type: "register-entry" } }), id },
      kp.privateKey,
      { verificationMethod: METHOD },
    );
    return {
      attestation: mintAttestation(credential, { validFrom: "2026-01-01T00:00:00Z", validTo: "2030-01-01T00:00:00Z", statusList: LIST_URL }),
      publicJwk,
    };
  }

  function stubFetch(publicJwk: JsonWebKey, statuses: Record<string, string> | null): void {
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "https://status-issuer.example/did.json") {
        return new Response(JSON.stringify({ verificationMethod: [{ id: METHOD, publicKeyJwk: publicJwk }] }), { headers: { "content-type": "application/did+json" } });
      }
      if (u === LIST_URL) {
        if (statuses === null) return new Response("down", { status: 503 });
        return new Response(JSON.stringify({ statuses }), { headers: { "content-type": "application/json" } });
      }
      return originalFetch(url as never);
    }) as typeof fetch;
  }

  it("a revoked credential in the issuer's live status list is reported revoked — not a silent pass", async () => {
    await seedItem("9.1");
    const { attestation, publicJwk } = await signedAttestation("urn:cred:revoked-1");
    stubFetch(publicJwk, { "urn:cred:revoked-1": "revoked" });
    const recorded = await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "9.1", attestation, source: "test" });
    expect(recorded.status).toBe(201);
    const body = await (await call("POST", "/v1/registers/vim-2012/verify", { uuid: "9.1" }, "")).json() as { summary: { revoked: number; verified: number }; attestations: { valid: boolean; reason?: string }[] };
    expect(body.attestations.some((a) => !a.valid && /credential-revoked/.test(a.reason ?? ""))).toBe(true);
    expect(body.summary.revoked).toBeGreaterThanOrEqual(1);
    expect(body.summary.verified).toBe(0);
  });

  it("a suspended credential is reported suspended", async () => {
    await seedItem("9.2");
    const { attestation, publicJwk } = await signedAttestation("urn:cred:suspended-1");
    stubFetch(publicJwk, { "urn:cred:suspended-1": "suspended" });
    await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "9.2", attestation, source: "test" });
    const body = await (await call("POST", "/v1/registers/vim-2012/verify", { uuid: "9.2" }, "")).json() as { summary: { suspended: number }; attestations: { valid: boolean; reason?: string }[] };
    expect(body.attestations.some((a) => /credential-suspended/.test(a.reason ?? ""))).toBe(true);
    expect(body.summary.suspended).toBeGreaterThanOrEqual(1);
  });

  it("a valid status-list entry verifies and says the status was checked", async () => {
    await seedItem("9.3");
    const { attestation, publicJwk } = await signedAttestation("urn:cred:valid-1");
    stubFetch(publicJwk, { "urn:cred:valid-1": "valid" });
    const recorded = await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "9.3", attestation, source: "test" });
    expect(recorded.status).toBe(201);
    const body = await (await call("POST", "/v1/registers/vim-2012/verify", { uuid: "9.3" }, "")).json() as { summary: { verified: number }; attestations: { valid: boolean; reason?: string }[] };
    expect(body.summary.verified).toBeGreaterThanOrEqual(1);
    expect(body.attestations.some((a) => a.valid && /status list/.test(a.reason ?? ""))).toBe(true);
  });

  it("an unreachable status list stays status-unavailable (unresolvable), never valid", async () => {
    await seedItem("9.4");
    const { attestation, publicJwk } = await signedAttestation("urn:cred:down-1");
    stubFetch(publicJwk, null);
    await call("POST", "/v1/registers/vim-2012/attestations", { uuid: "9.4", attestation, source: "test" });
    const body = await (await call("POST", "/v1/registers/vim-2012/verify", { uuid: "9.4" }, "")).json() as { summary: { unresolvable: number; verified: number }; attestations: { valid: boolean; reason?: string }[] };
    expect(body.summary.verified).toBe(0);
    expect(body.summary.unresolvable).toBeGreaterThanOrEqual(1);
    expect(body.attestations.some((a) => /status-unavailable/.test(a.reason ?? ""))).toBe(true);
  });
});
