// Editorial authorization against the LIVE OIDC Provider (issue #45, the
// OAuth role-binding slice). The identity service is id.oimlsmart.org
// (oimlsmart/identity): ES256-signed ID/access tokens, JWKS at
// {issuer}/jwks.json, role claims shaped by its
// browser/server/auth/op/claims.ts `roleClaimsForContext` — `roles` and
// `groups` carry the same string array (the per-client claims policy gates
// which of the two keys appears), `org` the active org id.
//
// THE AUTHORIZATION RULE (FERIN): the register's workflow specification is
// the source of truth. `x-glossarist.identities.<role>` declares the OIDC
// subjects (the OP's `sub` values) holding each FERIN role. A gate passes
// on the ADMIN_TOKEN (backward compat everywhere) OR on a verified OIDC
// token whose subject is declared for the required role. No
// role-claims-to-FERIN-role mapping is invented here: the config's
// declared subjects ARE the authorization; the token's `roles`/`groups`
// claims are surfaced for callers/audit but never consulted for the gate.
//
// env.OIDC_ISSUER optional: unset → admin-token-only, exactly the
// pre-binding behavior; set → OIDC tokens accepted alongside it.
import { problem } from "../http.js";
import type { Env } from "../types.js";
import type { Role, WorkflowSpec } from "../workflow.js";

/** The actor string recorded on admin-token actions — unchanged from the
 *  pre-binding slices (proposal events, workflow_config.updated_by). */
const ADMIN_ACTOR = "controlBody:admin";

const JWKS_TTL_MS = 5 * 60 * 1000;
const EXP_LEEWAY_SECONDS = 60;

export type Jwks = { keys: unknown[] };

// ── JWKS fetch + cache ────────────────────────────────────────────────

const jwksCache = new Map<string, { jwks: Jwks; fetchedAt: number }>();

/** Prime the cache directly (key rotation drills, tests; no network). */
export function primeJwksCache(issuer: string, jwks: Jwks, fetchedAt = Date.now()): void {
  jwksCache.set(issuer, { jwks, fetchedAt });
}

/** Drop every cached JWKS (tests; a caller can also force a refetch). */
export function resetJwksCache(): void {
  jwksCache.clear();
}

/**
 * GET {issuer}/jwks.json, cached per issuer for 5 minutes. Within the TTL
 * the cache answers without touching the network (a fetch outage therefore
 * never breaks verification while the cache is warm). Past the TTL the
 * fetch must succeed — a failure surfaces as an honest thrown error (the
 * verification gate converts it to {ok:false}).
 */
export async function fetchJwks(issuer: string, fetchImpl: typeof fetch = fetch): Promise<Jwks> {
  const cached = jwksCache.get(issuer);
  if (cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) return cached.jwks;
  let res: Response;
  try {
    res = await fetchImpl(new URL("jwks.json", issuer.endsWith("/") ? issuer : `${issuer}/`).toString());
  } catch (e) {
    throw new Error(`JWKS fetch failed for ${issuer}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`JWKS fetch failed for ${issuer}: HTTP ${res.status}`);
  let jwks: Jwks;
  try {
    jwks = await res.json() as Jwks;
  } catch (e) {
    throw new Error(`JWKS from ${issuer} is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof jwks !== "object" || jwks === null || !Array.isArray(jwks.keys)) {
    throw new Error(`JWKS from ${issuer} is malformed (no keys array)`);
  }
  jwksCache.set(issuer, { jwks, fetchedAt: Date.now() });
  return jwks;
}

// ── token verification ────────────────────────────────────────────────

export type VerifyResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; reason: string };

export type VerifyOptions = {
  /** Inject the JWKS document directly (tests; no network). */
  jwks?: Jwks;
  /** Verification instant (tests; default now). */
  now?: Date;
};

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const normalized = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The ES256 (kty EC, crv P-256) verification keys of the JWKS, kid-scoped
 *  when the token names one. Lenient on `use`/`alg` metadata — the identity
 *  service stamps them but a bare EC P-256 key is unambiguous. */
function selectEs256Keys(jwks: Jwks, kid: string | null): Record<string, unknown>[] {
  const keys = jwks.keys.filter(
    (k): k is Record<string, unknown> =>
      typeof k === "object" && k !== null && (k as Record<string, unknown>).kty === "EC" && (k as Record<string, unknown>).crv === "P-256",
  );
  return kid ? keys.filter((k) => k.kid === kid) : keys;
}

/**
 * Verify an ES256 JWT against the issuer's JWKS and its own claims:
 * signature (WebCrypto, raw P1363 — the identity service's own signing
 * format), `iss` equality, and `exp` with a 60-second leeway. Every
 * failure answers {ok:false, reason}; this function never throws past the
 * gate.
 */
export async function verifyOidcToken(token: string, issuer: string, opts: VerifyOptions = {}): Promise<VerifyResult> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((p) => !p)) return { ok: false, reason: "token is not a well-formed three-part JWT" };

    let header: { alg?: unknown; kid?: unknown };
    try {
      header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]!))) as { alg?: unknown; kid?: unknown };
    } catch {
      return { ok: false, reason: "token header is not valid base64url JSON" };
    }
    if (header.alg !== "ES256") return { ok: false, reason: `token alg ${JSON.stringify(header.alg ?? null)} is not ES256` };
    const kid = typeof header.kid === "string" && header.kid ? header.kid : null;

    const jwks = opts.jwks ?? (await fetchJwks(issuer));
    const candidates = selectEs256Keys(jwks, kid);
    if (candidates.length === 0) {
      return { ok: false, reason: kid ? `no ES256 P-256 signing key "${kid}" in the issuer JWKS` : "issuer JWKS carries no ES256 P-256 signing key" };
    }

    const signedContent = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToBytes(parts[2]!);
    let verified = false;
    for (const jwk of candidates) {
      const key = await crypto.subtle.importKey("jwk", jwk as unknown as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, signedContent)) {
        verified = true;
        break;
      }
    }
    if (!verified) return { ok: false, reason: "signature does not verify against the issuer JWKS" };

    // The payload is read only after the signature verifies.
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]!))) as Record<string, unknown>;
    } catch {
      return { ok: false, reason: "token payload is not valid JSON" };
    }
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      return { ok: false, reason: "token payload is not a claims object" };
    }
    if (payload.iss !== issuer) return { ok: false, reason: `token iss ${JSON.stringify(payload.iss ?? null)} does not match ${issuer}` };
    if (typeof payload.exp !== "number") return { ok: false, reason: "token carries no numeric exp claim" };
    const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000);
    if (nowSec > payload.exp + EXP_LEEWAY_SECONDS) return { ok: false, reason: "token expired" };
    return { ok: true, payload };
  } catch (e) {
    return { ok: false, reason: `token verification failed: ${(e as Error).message}` };
  }
}

// ── the identity claim shape (oimlsmart/identity) ─────────────────────

export type SubjectRoles = { sub: string | null; roles: string[]; org: string | null };

function claimStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Extract the subject and the role claims exactly as the identity service
 * puts them on the wire (browser/server/auth/op/claims.ts
 * `roleClaimsForContext`): `roles` and `groups` carry the role set (the
 * claims policy gates which key appears — an account with no roles omits
 * both), `org` the active org id. The two role keys are merged into one
 * deduplicated list; a subject-less token (the machine classes'
 * client_credentials JWTs) answers sub null and is denied at the gates.
 */
export function subjectAndRoles(payload: Record<string, unknown>): SubjectRoles {
  const roles: string[] = [];
  for (const claim of ["roles", "groups"]) {
    for (const r of claimStringArray(payload[claim])) {
      if (!roles.includes(r)) roles.push(r);
    }
  }
  return {
    sub: typeof payload.sub === "string" && payload.sub ? payload.sub : null,
    roles,
    org: typeof payload.org === "string" && payload.org ? payload.org : null,
  };
}

// ── the editorial gates ───────────────────────────────────────────────

export type EditorialCaller =
  | { via: "admin"; actor: string }
  | { via: "oidc"; actor: string; subject: string; roles: string[]; org: string | null };

export type AuthResult = { ok: true; caller: EditorialCaller } | { ok: false; response: Response };

/**
 * Who is calling? ADMIN_TOKEN match (backward compat, first) or a verified
 * OIDC bearer. env.OIDC_ISSUER unset → admin-token-only (the pre-binding
 * behavior). A 401 problem response carries the honest reason.
 */
export async function authenticateEditorial(req: Request, env: Env, unauthorizedTitle: string): Promise<AuthResult> {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (env.ADMIN_TOKEN && token === env.ADMIN_TOKEN) return { ok: true, caller: { via: "admin", actor: ADMIN_ACTOR } };
  const issuer = env.OIDC_ISSUER;
  if (!issuer) {
    return { ok: false, response: problem(401, "unauthorized", unauthorizedTitle, "admin token required (OIDC_ISSUER is not set — admin-token-only mode)") };
  }
  const expectation = `an admin token, or a bearer token issued by ${issuer} whose subject is declared in the register's workflow config (x-glossarist.identities)`;
  if (!token) return { ok: false, response: problem(401, "unauthorized", unauthorizedTitle, `no credentials presented: ${expectation}`) };
  const verdict = await verifyOidcToken(token, issuer);
  if (!verdict.ok) return { ok: false, response: problem(401, "unauthorized", unauthorizedTitle, `OIDC bearer rejected: ${verdict.reason}`) };
  const who = subjectAndRoles(verdict.payload);
  if (!who.sub) return { ok: false, response: problem(401, "unauthorized", unauthorizedTitle, "the OIDC token carries no sub claim — machine tokens carry no editorial identity") };
  return { ok: true, caller: { via: "oidc", actor: who.sub, subject: who.sub, roles: who.roles, org: who.org } };
}

/** Is `subject` declared for `role` in the spec's x-glossarist.identities? */
export function subjectHoldsRole(spec: WorkflowSpec | null, role: Role, subject: string): boolean {
  const ids = spec?.["x-glossarist"]?.identities?.[role];
  return Array.isArray(ids) && ids.includes(subject);
}

/**
 * The role half of a gate, after authentication and after the workflow
 * config is known. Admin callers pass unconditionally (backward compat).
 * An OIDC caller passes only when the config declares their subject for
 * the required role. Answers the honest 403 problem (naming the required
 * role per the design note), or null when allowed. `context` words WHAT
 * was attempted (each endpoint's own denial detail).
 */
export function authorizeRole(caller: EditorialCaller, role: Role | null, spec: WorkflowSpec | null, context: string): Response | null {
  if (caller.via === "admin") return null;
  const who = `subject ${caller.subject}`;
  if (!spec) {
    return problem(403, "forbidden", `No workflow configuration authorizes this subject for the "${role}" role`,
      `${context} — no workflow config is installed (or none declares ${who}); these gates accept the admin token or a subject declared in x-glossarist.identities`);
  }
  if (!role) {
    return problem(403, "forbidden", "The workflow configuration declares no byRole for this state",
      `${context} — without a declared role only the admin token is authorized`);
  }
  if (!subjectHoldsRole(spec, role, caller.subject)) {
    const declared = spec["x-glossarist"]?.identities?.[role] ?? [];
    return problem(403, "forbidden", `This action requires the "${role}" role`,
      `${context} — ${who} is not declared in x-glossarist.identities.${role} (${declared.length} subject(s) declared)`);
  }
  return null;
}
