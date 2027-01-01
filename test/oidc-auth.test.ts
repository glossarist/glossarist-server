// Issue #45, the OAuth role-binding slice: the editorial gates accept the
// ADMIN_TOKEN bearer (backward compat everywhere) or an ES256 OIDC token
// issued by OIDC_ISSUER (the live identity service at id.oimlsmart.org)
// whose `sub` is declared in the register's workflow config for the
// required role (x-glossarist.identities.<role> — FERIN: the config is the
// authorization source of truth; no role-claims mapping is invented).
//
// The token side is exercised end-to-end on REAL WebCrypto: each test
// generates an ES256 P-256 key pair, signs a JWT, and drives the same
// verify path the gates use. The JWKS is injected (primeJwksCache / the
// opts.jwks document) — no network anywhere. The D1 surface is a small
// in-memory store over Maps implementing exactly the statements the
// editorial endpoints run — a real store, not a behavioral mock.
import { describe, expect, it, beforeEach } from "vitest";
import {
  fetchJwks,
  verifyOidcToken,
  subjectAndRoles,
  primeJwksCache,
  resetJwksCache,
  subjectHoldsRole,
} from "../src/auth/oidc.js";
import { workflowEndpoint, validateWorkflowSpec } from "../src/workflow.js";
import { createProposal, transitionProposal } from "../src/proposals.js";
import { sweepEndpoint } from "../src/sweep.js";
import type { Env } from "../src/types.js";
import type { WorkflowSpec } from "../src/workflow.js";

const ISSUER = "https://id.oimlsmart.org";
const KID = "op-2026-11";
const enc = new TextEncoder();

const b64url = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

type KeyAndJwk = { key: CryptoKey; jwk: Record<string, unknown> };

/** A real ES256 key pair; the public half carries the kid as the OP's JWKS does. */
async function makeKey(kid = KID): Promise<KeyAndJwk> {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as Record<string, unknown>;
  return { key: kp.privateKey, jwk: { ...pub, kid, alg: "ES256", use: "sig" } };
}

function signJwt(claims: Record<string, unknown>, key: CryptoKey, kid = KID, headerAlg: unknown = "ES256"): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ alg: headerAlg, typ: "JWT", kid })));
  const payload = b64url(enc.encode(JSON.stringify(claims)));
  const signingInput = `${header}.${payload}`;
  return crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput)).then(
    (sig) => `${signingInput}.${b64url(new Uint8Array(sig))}`,
  );
}

function claimsFor(sub: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return { iss: ISSUER, sub, exp: now + 600, iat: now, ...extra };
}

// ── the fixture register: FERIN spec with declared identities ─────────

const SPEC: WorkflowSpec = {
  rolesAndResponsibilities: { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} },
  "x-glossarist": {
    // The slice-2 engine matches the URL verb against the stage's
    // transitions, records the verb as the new state, and the validator
    // requires every transition target to be a declared stage — so a
    // runnable config names its stages by the verbs. (The design note's
    // draft→submitted→under-review spelling predates the engine; noted as
    // a config-authoring contract gap, not something this slice changes.)
    stateMachine: { stages: [
      { id: "draft", transitions: ["submit", "withdraw"], byRole: "proposer" },
      { id: "submit", transitions: ["accept", "reject", "withdraw"], byRole: "controlBody" },
      { id: "accept", transitions: [] },
      { id: "reject", transitions: [] },
      { id: "withdraw", transitions: [] },
    ] },
    identities: {
      registerOwner: ["owner-sub"],
      controlBody: ["cb-alice", "cb-bob"],
      proposer: ["prop-carol", "cb-bob"],
    },
    minReviewWindowDays: 14,
  },
};

function specWithoutByRole(): WorkflowSpec {
  const clone = JSON.parse(JSON.stringify(SPEC)) as WorkflowSpec;
  for (const stage of clone["x-glossarist"]!.stateMachine!.stages ?? []) delete stage.byRole;
  return clone;
}

type Row = Record<string, unknown>;

/** The in-memory D1: exactly the statements the editorial endpoints run. */
class MemDb {
  registers = new Map<string, Row>();
  config = new Map<string, Row>();
  proposals = new Map<string, Row>();
  events: Row[] = [];
  prepare(sql: string) { return new MemStmt(this, sql); }
}

class MemStmt {
  args: unknown[] = [];
  constructor(private db: MemDb, private sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first(): Promise<Row | null> {
    const a = this.args;
    if (this.sql.startsWith("SELECT id FROM registers")) return this.db.registers.get(String(a[0])) ?? null;
    if (this.sql.startsWith("SELECT spec FROM workflow_config")) return this.db.config.get(String(a[0])) ?? null;
    if (this.sql.includes("MAX(seq)")) {
      const seqs = this.db.events.filter((e) => e.proposal_id === String(a[0])).map((e) => Number(e.seq));
      return { s: seqs.length ? Math.max(...seqs) : null };
    }
    if (this.sql.startsWith("SELECT * FROM proposals")) return this.db.proposals.get(String(a[0])) ?? null;
    throw new Error(`MemDb: unexpected first() statement: ${this.sql}`);
  }
  async all(): Promise<{ results: Row[] }> {
    if (this.sql.includes("FROM workflow_config")) return { results: [...this.db.config.values()] };
    if (this.sql.includes("state = 'under-review'")) return { results: [...this.db.proposals.values()].filter((p) => p.state === "under-review") };
    if (this.sql.includes("ORDER BY seq")) {
      return { results: this.db.events.filter((e) => e.proposal_id === String(this.args[0])).sort((x, y) => Number(x.seq) - Number(y.seq)) };
    }
    throw new Error(`MemDb: unexpected all() statement: ${this.sql}`);
  }
  async run(): Promise<{ success: true }> {
    const a = this.args;
    if (this.sql.includes("INSERT INTO workflow_config")) {
      this.db.config.set(String(a[0]), { register: a[0], spec: a[1], updated_by: a[2], updated_at: a[3] });
    } else if (this.sql.includes("INSERT INTO proposals")) {
      this.db.proposals.set(String(a[0]), { id: a[0], register: a[1], state: "draft", title: a[2], payload: a[3], pr_url: a[4], pr_state: a[5], created_by: a[6], created_at: a[7], updated_at: a[8], published_sha: null });
    } else if (this.sql.includes("INSERT INTO proposal_events")) {
      this.db.events.push({ proposal_id: a[0], seq: a[1], state: a[2], actor: a[3], at: a[4], note: a[5] });
    } else if (this.sql.startsWith("UPDATE proposals")) {
      const p = this.db.proposals.get(String(a[3]));
      if (p) { p.state = a[0]; p.updated_at = a[1]; if (a[2]) p.published_sha = a[2]; }
    } else {
      throw new Error(`MemDb: unexpected run() statement: ${this.sql}`);
    }
    return { success: true };
  }
}

function makeEnv(opts: { admin?: string; issuer?: string; config?: boolean } = {}): { db: MemDb; env: Env } {
  const db = new MemDb();
  db.registers.set("vim-2012", { id: "vim-2012" });
  db.registers.set("ier-2026", { id: "ier-2026" }); // config-less on purpose
  if (opts.config !== false) db.config.set("vim-2012", { register: "vim-2012", spec: JSON.stringify(SPEC), updated_by: "seed", updated_at: "2026-11-01T00:00:00Z" });
  const env = {
    DB: db,
    ...(opts.admin !== undefined ? { ADMIN_TOKEN: opts.admin } : {}),
    ...(opts.issuer !== undefined ? { OIDC_ISSUER: opts.issuer } : {}),
  } as unknown as Env;
  return { db, env };
}

const req = (path: string, init: RequestInit = {}): Request => new Request(`https://vocab.oimlsmart.org${path}`, init);
const bearer = (token: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } });

const CHANGE = { op: "update", uuid: "c1b0f8-1", data: { term: "quantity" } };

async function createDraft(env: Env, token: string): Promise<Response> {
  return createProposal(req("/v1/proposals", bearer(token, { method: "POST", body: JSON.stringify({ register: "vim-2012", title: "align 1.1 wording", changes: [CHANGE] }) })), env);
}

async function putSpec(env: Env, token: string, spec: WorkflowSpec, register = "vim-2012"): Promise<Response> {
  return workflowEndpoint(req(`/v1/registers/${register}/workflow`, bearer(token, { method: "PUT", body: JSON.stringify(spec) })), env, new URL(`https://vocab.oimlsmart.org/v1/registers/${register}/workflow`));
}

// ── verifyOidcToken: real ES256 over WebCrypto ─────────────────────────

describe("verifyOidcToken (ES256 via WebCrypto, JWKS injectable)", () => {
  let signer: KeyAndJwk;
  let stranger: KeyAndJwk;
  let jwks: { keys: unknown[] };

  beforeEach(async () => {
    resetJwksCache();
    signer = await makeKey(KID);
    stranger = await makeKey("other-key");
    jwks = { keys: [signer.jwk] };
  });

  it("verifies a correctly signed token and returns the payload claims", async () => {
    const token = await signJwt(claimsFor("cb-alice", { roles: ["controlBody"], org: "oiml-cs" }), signer.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.payload.sub).toBe("cb-alice");
      expect(v.payload.iss).toBe(ISSUER);
      expect(v.payload.roles).toEqual(["controlBody"]);
    }
  });

  it("rejects an expired token beyond the 60-second leeway", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(claimsFor("cb-alice", { exp: now - 120 }), signer.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/expired/);
  });

  it("accepts a token within the 60-second leeway", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(claimsFor("cb-alice", { exp: now - 30 }), signer.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(true);
  });

  it("rejects a token signed by a key not in the JWKS (wrong signature)", async () => {
    const token = await signJwt(claimsFor("cb-alice"), stranger.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/signature does not verify/);
  });

  it("rejects a wrong issuer claim", async () => {
    const token = await signJwt(claimsFor("cb-alice", { iss: "https://evil.example" }), signer.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/iss .* does not match/);
  });

  it("rejects non-ES256 algs (none, HS256) before touching a key", async () => {
    for (const alg of ["none", "HS256"]) {
      const token = await signJwt(claimsFor("cb-alice"), signer.key, KID, alg);
      const v = await verifyOidcToken(token, ISSUER, { jwks });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.reason).toMatch(/not ES256/);
    }
  });

  it("rejects malformed tokens honestly", async () => {
    const v = await verifyOidcToken("not-a-jwt", ISSUER, { jwks });
    expect(v.ok).toBe(false);
    expect((await verifyOidcToken("a.b", ISSUER, { jwks })).ok).toBe(false);
    expect((await verifyOidcToken("x.y.z", ISSUER, { jwks })).ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/well-formed|base64url/);
  });

  it("rejects a kid absent from the JWKS", async () => {
    const token = await signJwt(claimsFor("cb-alice"), signer.key, "rotated-away");
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/rotated-away/);
  });

  it("rejects a token with no exp claim", async () => {
    const claims = claimsFor("cb-alice");
    delete claims.exp;
    const token = await signJwt(claims, signer.key);
    const v = await verifyOidcToken(token, ISSUER, { jwks });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/exp/);
  });
});

// ── subjectAndRoles: the identity service's claim shape ────────────────

describe("subjectAndRoles (oimlsmart/identity claim shape)", () => {
  it("merges the roles and groups claims, deduplicated and order-stable", () => {
    // roleClaimsForContext emits the SAME array under `roles` and `groups`
    // (the client's claims policy gates which key appears).
    const sr = subjectAndRoles({ sub: "cb-alice", roles: ["controlBody", "proposer"], groups: ["proposer", "executive_secretary"], org: "oiml-cs" });
    expect(sr).toEqual({ sub: "cb-alice", roles: ["controlBody", "proposer", "executive_secretary"], org: "oiml-cs" });
  });

  it("answers honestly on non-string entries, a missing sub, and no role claims", () => {
    expect(subjectAndRoles({ sub: "x", roles: ["controlBody", 42, null], groups: "not-an-array" }).roles).toEqual(["controlBody"]);
    expect(subjectAndRoles({})).toEqual({ sub: null, roles: [], org: null });
    // A machine client_credentials token: verified but subject-less.
    expect(subjectAndRoles({ iss: ISSUER, exp: 1 }).sub).toBeNull();
  });
});

// ── fetchJwks: cache, TTL, honest errors ───────────────────────────────

describe("fetchJwks (5-minute TTL cache, injectable fetch)", () => {
  beforeEach(() => resetJwksCache());

  it("fetches {issuer}/jwks.json once within the TTL", async () => {
    let calls = 0;
    const stub: typeof fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ keys: [{ kty: "EC", crv: "P-256", kid: KID }] }), { status: 200 });
    };
    const first = await fetchJwks(ISSUER, stub);
    const second = await fetchJwks(ISSUER, stub);
    expect(calls).toBe(1);
    expect(second).toBe(first);
    expect((first.keys[0] as Record<string, unknown>).kid).toBe(KID);
  });

  it("serves the cached JWKS within the TTL even when the network fails", async () => {
    primeJwksCache(ISSUER, { keys: [{ kty: "EC", crv: "P-256", kid: KID }] });
    const failing: typeof fetch = async () => { throw new Error("connection refused"); };
    const jwks = await fetchJwks(ISSUER, failing);
    expect((jwks.keys[0] as Record<string, unknown>).kid).toBe(KID);
  });

  it("refetches past the TTL and fails honestly when the fetch errors", async () => {
    primeJwksCache(ISSUER, { keys: [] }, Date.now() - 5 * 60 * 1000 - 1);
    const failing: typeof fetch = async () => { throw new Error("connection refused"); };
    await expect(fetchJwks(ISSUER, failing)).rejects.toThrow(/JWKS fetch failed/);
  });

  it("answers an honest error on a non-OK status and a malformed body", async () => {
    await expect(fetchJwks(ISSUER, async () => new Response("no", { status: 503 }))).rejects.toThrow(/HTTP 503/);
    await expect(fetchJwks(ISSUER, async () => new Response('{"keys": "not-an-array"}', { status: 200 }))).rejects.toThrow(/malformed/);
  });
});

// ── the editorial gates ────────────────────────────────────────────────

describe("gate: workflow PUT", () => {
  let signer: KeyAndJwk;
  beforeEach(async () => {
    resetJwksCache();
    signer = await makeKey();
    primeJwksCache(ISSUER, { keys: [signer.jwk] });
  });
  const tok = (sub: string): Promise<string> => signJwt(claimsFor(sub, { roles: ["registerOwner"] }), signer.key);

  it("admin token configures a register with OIDC disabled (current behavior)", async () => {
    const { env } = makeEnv({ admin: "sekrit" });
    const res = await putSpec(env, "sekrit", SPEC);
    expect(res.status).toBe(200);
  });

  it("admin token still works with OIDC enabled (backward compat)", async () => {
    const { env } = makeEnv({ admin: "sekrit", issuer: ISSUER });
    const res = await putSpec(env, "sekrit", SPEC);
    expect(res.status).toBe(200);
  });

  it("an OIDC subject declared registerOwner installs the spec; the actor is the subject", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const res = await putSpec(env, await tok("owner-sub"), SPEC);
    expect(res.status).toBe(200);
    expect(JSON.parse(String(db.config.get("vim-2012")!.spec))["x-glossarist"].identities.controlBody).toEqual(["cb-alice", "cb-bob"]);
    expect(db.config.get("vim-2012")!.updated_by).toBe("owner-sub");
  });

  it("an OIDC subject not declared registerOwner answers 403 naming the role", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await putSpec(env, await tok("cb-alice"), SPEC);
    expect(res.status).toBe(403);
    const body = await res.json() as { title: string; detail: string };
    expect(body.title).toMatch(/registerOwner/);
    expect(body.detail).toMatch(/cb-alice/);
  });

  it("an OIDC token on a config-less register answers 403 (bootstrap is the admin token)", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await putSpec(env, await tok("owner-sub"), SPEC, "ier-2026");
    expect(res.status).toBe(403);
    const body = await res.json() as { detail: string };
    expect(body.detail).toMatch(/no workflow config/i);
  });

  it("no ADMIN_TOKEN and no OIDC_ISSUER → admin-token-only 401", async () => {
    const { env } = makeEnv({});
    const res = await putSpec(env, "whatever", SPEC);
    expect(res.status).toBe(401);
    const body = await res.json() as { detail: string };
    expect(body.detail).toMatch(/OIDC_ISSUER is not set/);
  });

  it("a garbage bearer with OIDC set answers 401 with the honest verification reason", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await putSpec(env, "garbage.token.here", SPEC);
    expect(res.status).toBe(401);
    const body = await res.json() as { detail: string };
    expect(body.detail).toMatch(/OIDC bearer rejected/);
  });
});

describe("gate: proposal create (proposer)", () => {
  let signer: KeyAndJwk;
  beforeEach(async () => {
    resetJwksCache();
    signer = await makeKey();
    primeJwksCache(ISSUER, { keys: [signer.jwk] });
  });
  const tok = (sub: string): Promise<string> => signJwt(claimsFor(sub, { roles: ["proposer"] }), signer.key);

  it("an OIDC subject declared proposer creates a draft; the actor is recorded", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const res = await createDraft(env, await tok("prop-carol"));
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string; state: string };
    expect(body.state).toBe("draft");
    expect([...db.proposals.values()][0]!.created_by).toBe("prop-carol");
    expect([...db.events.values()][0]!.actor).toBe("prop-carol");
  });

  it("an OIDC subject not in identities.proposer answers 403", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await createDraft(env, await tok("random-sub"));
    expect(res.status).toBe(403);
    const body = await res.json() as { title: string };
    expect(body.title).toMatch(/proposer/);
  });

  it("the admin token still creates with OIDC enabled (fallback)", async () => {
    const { db, env } = makeEnv({ admin: "sekrit", issuer: ISSUER });
    const res = await createDraft(env, "sekrit");
    expect(res.status).toBe(201);
    expect([...db.proposals.values()][0]!.created_by).toBe("controlBody:admin");
  });

  it("OIDC_ISSUER unset → the OIDC token gets the admin-token-only 401", async () => {
    const { env } = makeEnv({ admin: "sekrit" });
    const res = await createDraft(env, await tok("prop-carol"));
    expect(res.status).toBe(401);
  });

  it("workflow_not_configured is kept for a config-less register (409, both credential kinds)", async () => {
    const { env } = makeEnv({ admin: "sekrit", issuer: ISSUER, config: false });
    const adminRes = await createProposal(req("/v1/proposals", bearer("sekrit", { method: "POST", body: JSON.stringify({ register: "ier-2026", title: "x", changes: [CHANGE] }) })), env);
    expect(adminRes.status).toBe(409);
    const oidcRes = await createProposal(req("/v1/proposals", bearer(await tok("prop-carol"), { method: "POST", body: JSON.stringify({ register: "ier-2026", title: "x", changes: [CHANGE] }) })), env);
    expect(oidcRes.status).toBe(409);
    expect((await oidcRes.json() as { title: string }).title).toMatch(/no editorial workflow configured/);
  });
});

describe("gate: transitions (the state's byRole)", () => {
  let signer: KeyAndJwk;
  beforeEach(async () => {
    resetJwksCache();
    signer = await makeKey();
    primeJwksCache(ISSUER, { keys: [signer.jwk] });
  });
  const tok = (sub: string, roles: string[]): Promise<string> => signJwt(claimsFor(sub, { roles }), signer.key);

  it("the declared proposer submits a draft; the event actor is the subject", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const created = await createDraft(env, await tok("prop-carol", ["proposer"]));
    const { id } = await created.json() as { id: string };
    const res = await transitionProposal(req(`/v1/proposals/${id}/submit`, bearer(await tok("prop-carol", ["proposer"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/submit`));
    expect(res.status).toBe(200);
    expect(db.proposals.get(id)!.state).toBe("submit"); // the engine records the transition verb as the state
    expect(db.events.at(-1)!.actor).toBe("prop-carol");
  });

  it("a controlBody member may not submit (proposer's byRole)", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const created = await createDraft(env, await tok("prop-carol", ["proposer"]));
    const { id } = await created.json() as { id: string };
    const res = await transitionProposal(req(`/v1/proposals/${id}/submit`, bearer(await tok("cb-alice", ["controlBody"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/submit`));
    expect(res.status).toBe(403);
    const body = await res.json() as { title: string };
    expect(body.title).toMatch(/proposer/);
  });

  it("a declared controlBody member rejects an under-review proposal", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const created = await createDraft(env, await tok("prop-carol", ["proposer"]));
    const { id } = await created.json() as { id: string };
    db.proposals.get(id)!.state = "submit";
    const res = await transitionProposal(req(`/v1/proposals/${id}/reject`, bearer(await tok("cb-alice", ["controlBody"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/reject`));
    expect(res.status).toBe(200);
    expect(db.proposals.get(id)!.state).toBe("reject");
  });

  it("a non-controlBody subject may not reject", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const created = await createDraft(env, await tok("prop-carol", ["proposer"]));
    const { id } = await created.json() as { id: string };
    db.proposals.get(id)!.state = "submit";
    const res = await transitionProposal(req(`/v1/proposals/${id}/reject`, bearer(await tok("prop-carol", ["proposer"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/reject`));
    expect(res.status).toBe(403);
  });

  it("accept by a controlBody member passes the gate and transitions (200)", async () => {
    const { db, env } = makeEnv({ issuer: ISSUER });
    const created = await createDraft(env, await tok("prop-carol", ["proposer"]));
    const { id } = await created.json() as { id: string };
    db.proposals.get(id)!.state = "submit";
    const res = await transitionProposal(req(`/v1/proposals/${id}/accept`, bearer(await tok("cb-alice", ["controlBody"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/accept`));
    // The gate passed and the transition ran. (Slice-2 gap, unchanged here:
    // the PR-merge arm fires only on a literal "accepted" transition, which
    // the verb routes cannot produce — so accept moves state without
    // merging. Flagged for the bridge slice; not an authorization matter.)
    expect(res.status).toBe(200);
    expect(db.proposals.get(id)!.state).toBe("accept");
    expect(db.events.at(-1)!.actor).toBe("cb-alice");
  });

  it("a stage with no declared byRole denies OIDC callers (admin-token-only)", async () => {
    const { db, env } = makeEnv({ admin: "sekrit", issuer: ISSUER });
    db.config.set("vim-2012", { register: "vim-2012", spec: JSON.stringify(specWithoutByRole()), updated_by: "seed", updated_at: "2026-11-01T00:00:00Z" });
    const created = await createDraft(env, "sekrit");
    const { id } = await created.json() as { id: string };
    const denied = await transitionProposal(req(`/v1/proposals/${id}/submit`, bearer(await tok("prop-carol", ["proposer"]), { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/submit`));
    expect(denied.status).toBe(403);
    expect((await denied.json() as { title: string }).title).toMatch(/no byRole/);
    // the admin token keeps the same transition working
    const allowed = await transitionProposal(req(`/v1/proposals/${id}/submit`, bearer("sekrit", { method: "POST" })), env, new URL(`https://vocab.oimlsmart.org/v1/proposals/${id}/submit`));
    expect(allowed.status).toBe(200);
    expect(db.proposals.get(id)!.state).toBe("submit");
  });

  it("an unverified token answers 401 before any proposal lookup", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await transitionProposal(req("/v1/proposals/nope/submit", bearer("junk", { method: "POST" })), env, new URL("https://vocab.oimlsmart.org/v1/proposals/nope/submit"));
    expect(res.status).toBe(401);
    expect((await res.json() as { detail: string }).detail).toMatch(/OIDC bearer rejected/);
  });
});

describe("gate: sweep (registerOwner across configured registers)", () => {
  let signer: KeyAndJwk;
  beforeEach(async () => {
    resetJwksCache();
    signer = await makeKey();
    primeJwksCache(ISSUER, { keys: [signer.jwk] });
  });
  const tok = (sub: string): Promise<string> => signJwt(claimsFor(sub), signer.key);

  it("the admin token still sweeps with OIDC disabled and enabled", async () => {
    expect((await sweepEndpoint(req("/v1/sweep", bearer("sekrit", { method: "POST" })), makeEnv({ admin: "sekrit" }).env)).status).toBe(200);
    expect((await sweepEndpoint(req("/v1/sweep", bearer("sekrit", { method: "POST" })), makeEnv({ admin: "sekrit", issuer: ISSUER }).env)).status).toBe(200);
  });

  it("an OIDC subject declared registerOwner in a configured register sweeps", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await sweepEndpoint(req("/v1/sweep", bearer(await tok("owner-sub"), { method: "POST" })), env);
    expect(res.status).toBe(200);
    const body = await res.json() as { stale: unknown[] };
    expect(Array.isArray(body.stale)).toBe(true);
  });

  it("an OIDC stranger answers 403", async () => {
    const { env } = makeEnv({ issuer: ISSUER });
    const res = await sweepEndpoint(req("/v1/sweep", bearer(await tok("random-sub"), { method: "POST" })), env);
    expect(res.status).toBe(403);
    expect((await res.json() as { title: string }).title).toMatch(/registerOwner/);
  });

  it("OIDC_ISSUER unset → bearer gets the admin-token-only 401", async () => {
    const { env } = makeEnv({ admin: "sekrit" });
    const res = await sweepEndpoint(req("/v1/sweep", bearer(await tok("owner-sub"), { method: "POST" })), env);
    expect(res.status).toBe(401);
  });
});

// ── subjectHoldsRole: the config-membership predicate itself ───────────

describe("subjectHoldsRole", () => {
  it("matches declared subjects per role and refuses undeclared/absent lists", () => {
    expect(subjectHoldsRole(SPEC, "controlBody", "cb-alice")).toBe(true);
    expect(subjectHoldsRole(SPEC, "registerOwner", "cb-alice")).toBe(false);
    expect(subjectHoldsRole(null, "controlBody", "cb-alice")).toBe(false);
    expect(subjectHoldsRole({}, "controlBody", "cb-alice")).toBe(false);
  });

  it("the fixture SPEC itself passes the validator (identities.controlBody non-empty)", () => {
    expect(validateWorkflowSpec(SPEC).ok).toBe(true);
  });
});
