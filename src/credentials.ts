// Verifiable credentials bound to register items (#48, design note
// docs/design-recognized-entities-vcs.md).
//
// What the register does with credentials — and what it never does:
//  - ISSUES credentials about ITS OWN FACTS only: what an entry says (its
//    designations, status, sources, a content hash, the build it came from)
//    and which role holders its own published procedure configuration names.
//    It never signs on behalf of a third party (design note §8).
//  - RECORDS third-party attestations presented for an item, verbatim, with
//    where they came from. It never vouches for them (§3).
//  - VERIFIES as a read model: proof (suite registry), temporal validity, and
//    an honest outcome for anything it cannot check — status lists it cannot
//    reach are "status-unavailable", never a silent pass (§5).
//
// Keys: the issuer key lives in the VC_ISSUER_JWK secret (never in code);
// public keys are published at /v1/keys. A deployment without the secret
// issues nothing and says so; verification of third-party attestations and
// reading already-recorded ones keep working.
import { json, problem } from "./http.js";
import { authenticateEditorial, authorizeRole } from "./auth/oidc.js";
import { getWorkflowConfig } from "./workflow.js";
import {
  MLDSA_DEFAULT_PARAM_SET, MLDSA_POC_CRYPTOSUITE, POC_CRYPTOSUITE,
  buildCredential, canonicalJson, importMlDsaPrivateKey, importPrivateKey, mintAttestation,
  signCredential, supportsMlDsa, verifyAttestation,
  type PocAttestation, type PocSignedCredential,
} from "./recognized-entities/poc.js";
import type { Env } from "./types.js";
import { resolveCredentialStatus } from "./credential-status.js";

const ISSUER_ROLE = "registerOwner" as const;
const DEFAULT_VALID_DAYS = 365;

/** The public half of a private JWK: private fields and key_ops dropped (a JWK
 *  exported from a signing key carries key_ops ["sign"], which a verification
 *  import refuses as a usage mismatch; ML-DSA keys export as priv/pub). */
function publicOf(jwk: JsonWebKey): JsonWebKey {
  return Object.fromEntries(Object.entries(jwk).filter(([k]) => !["d", "priv", "key_ops"].includes(k))) as unknown as JsonWebKey;
}

type IssuerKeys = { ed25519?: CryptoKey; mldsa?: CryptoKey; publicJwks: Record<string, JsonWebKey> };

/** The issuer's private keys from the secret: {ed25519: JWK, mldsa: JWK}. */
async function issuerKeys(env: Env): Promise<IssuerKeys | null> {
  if (!env.VC_ISSUER_JWK || !env.VC_ISSUER_ID) return null;
  let material: { ed25519?: JsonWebKey; mldsa?: JsonWebKey };
  try { material = JSON.parse(env.VC_ISSUER_JWK) as { ed25519?: JsonWebKey; mldsa?: JsonWebKey }; } catch { return null; }
  const keys: IssuerKeys = { publicJwks: {} };
  if (material.ed25519) {
    keys.ed25519 = await importPrivateKey(material.ed25519);
    keys.publicJwks["key-1"] = publicOf(material.ed25519);
  }
  if (material.mldsa && (await supportsMlDsa(MLDSA_DEFAULT_PARAM_SET))) {
    keys.mldsa = await importMlDsaPrivateKey(material.mldsa);
    keys.publicJwks["key-2"] = publicOf(material.mldsa);
  }
  return keys.ed25519 || keys.mldsa ? keys : null;
}

/** The published view of one issuer public JWK: an OKP key carries its curve
 *  and point (crv, x); an AKP (ML-DSA) key carries its parameter set (alg)
 *  and raw public key (pub) — the fields the JWK actually has. Private
 *  material never leaves the secret. */
function publishedJwk(kid: string, jwk: JsonWebKey): Record<string, unknown> {
  const base = { kid, kty: jwk.kty, use: "assertionMethod" };
  return jwk.kty === "AKP"
    ? { ...base, alg: jwk.alg, pub: jwk.pub }
    : { ...base, crv: jwk.crv, x: jwk.x };
}

/** GET /v1/keys — the issuer's public verification material. */
export async function keysEndpoint(req: Request, env: Env): Promise<Response> {
  const keys = await issuerKeys(env);
  const issuer = env.VC_ISSUER_ID ?? null;
  return json({
    issuer,
    proofSuites: [POC_CRYPTOSUITE, ...(keys?.mldsa ? [MLDSA_POC_CRYPTOSUITE] : [])],
    verificationMethod: issuer ? `${issuer}/v1/keys` : null,
    note: keys ? "credentials issued by this service verify against these keys; third-party attestations resolve their own verification method" : "no issuer key is configured on this deployment: nothing is issued here and recorded attestations still verify — set VC_ISSUER_ID + VC_ISSUER_JWK (`npx wrangler secret put`) to enable issuance",
    keys: Object.entries(keys?.publicJwks ?? {}).map(([kid, jwk]) => publishedJwk(kid, jwk)),
  }, 200, { "cache-control": "public, max-age=300" });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the register states about one entry — the only facts it will sign. */
export async function entryFacts(env: Env, register: string, uuid: string): Promise<Record<string, unknown> | null> {
  const row = await env.DB.prepare("SELECT uuid, identifier, status, title_eng FROM concepts WHERE register = ? AND uuid = ?").bind(register, uuid).first() as Record<string, unknown> | null;
  if (!row) return null;
  const designations = await env.DB.prepare("SELECT lang, designation FROM designations WHERE register = ? AND uuid = ? ORDER BY lang").bind(register, uuid).all() as { results: { lang: string; designation: string }[] };
  const sources = await env.DB.prepare("SELECT urn, clause, kind FROM concept_sources WHERE register = ? AND uuid = ? ORDER BY urn, clause").bind(register, uuid).all() as { results: { urn: string; clause: string | null; kind: string | null }[] };
  const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
  const designationsByLang = Object.fromEntries(designations.results.map((d) => [d.lang, d.designation]));
  const facts = { register, uuid: String(row.uuid), identifier: row.identifier ?? null, status: row.status ?? "valid", designations: designationsByLang, sources: sources.results };
  return { "@type": "RegisterEntry", ...facts, contentSha256: await sha256Hex(canonicalJson(facts)), buildId: build?.value ?? null };
}

async function storeAttestation(env: Env, register: string, uuid: string, attestation: PocAttestation, source: string): Promise<string> {
  const id = await sha256Hex(canonicalJson(attestation.credential));
  await env.DB.prepare(
    "INSERT OR REPLACE INTO attestations(register, uuid, id, credential, proof_suite, valid_from, valid_to, status_list, source_note, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(register, uuid, id, JSON.stringify(attestation.credential), attestation.proofSuite, attestation.validFrom ?? null, attestation.validTo ?? null, attestation.statusList ?? null, source, new Date().toISOString()).run();
  return id;
}

async function attestationsFor(env: Env, register: string, uuid: string): Promise<(Record<string, unknown> & { credential: PocSignedCredential })[]> {
  const rows = await env.DB.prepare("SELECT id, credential, proof_suite, valid_from, valid_to, status_list, source_note, recorded_at FROM attestations WHERE register = ? AND uuid = ? ORDER BY recorded_at, id").bind(register, uuid).all() as { results: Record<string, unknown>[] };
  return rows.results.map((r) => ({ ...r, credential: JSON.parse(String(r.credential)) as PocSignedCredential }));
}

/** Resolve a credential's verification method to a public key: this service's
 *  own keys, else the method's URL (did:web or https). Unreachable → null. */
async function verificationKey(env: Env, method: string, keys: IssuerKeys | null): Promise<JsonWebKey | null> {
  const issuer = env.VC_ISSUER_ID;
  if (issuer && keys && (method === `${issuer}#key-1` || method === `${issuer}/v1/keys#key-1` || method === `${issuer}/v1/keys`)) return keys.publicJwks["key-1"] ?? null;
  if (issuer && keys && (method === `${issuer}#key-2` || method === `${issuer}/v1/keys#key-2`)) return keys.publicJwks["key-2"] ?? null;
  let url = method;
  if (url.startsWith("did:web:")) url = `https://${url.slice("did:web:".length).replace(/:/g, "/").split("#")[0]}/did.json`;
  url = url.split("#")[0];
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { headers: { accept: "application/did+json, application/json" }, signal: AbortSignal.timeout(4_000) });
    if (!res.ok) return null;
    const doc = (await res.json()) as { verificationMethod?: { id?: string; publicKeyJwk?: JsonWebKey }[] } | JsonWebKey;
    const methods = (doc as { verificationMethod?: unknown }).verificationMethod;
    if (Array.isArray(methods)) {
      const entry = (methods as { id?: string; publicKeyJwk?: JsonWebKey }[]).find((v) => v.id === method || `${url}#${String(v.id ?? "").split("#").pop()}` === method);
      return entry?.publicKeyJwk ?? null;
    }
    const jwk = doc as JsonWebKey;
    return jwk.x || jwk.n ? jwk : null;
  } catch {
    return null;
  }
}

/** One attestation's verification outcome, as a plain verdict. */
async function verifyOne(env: Env, attestation: PocAttestation, keys: IssuerKeys | null, now: string, recordId?: string) {
  const method = attestation.credential.proof?.verificationMethod ?? "";
  const key = await verificationKey(env, method, keys);
  if (!key) {
    const own = env.VC_ISSUER_ID ? method.startsWith(env.VC_ISSUER_ID) : false;
    return { id: "", valid: false, reason: own ? "issuer-key-unavailable: the verification method names this service but no matching key is configured" : `verification-method-unreachable: ${method.slice(0, 120)}` };
  }
  const hasStatusPointer = Boolean(attestation.credential.credentialStatus || attestation.statusList);
  const status = hasStatusPointer ? await resolveCredentialStatus(env, attestation, recordId) : undefined;
  const result = await verifyAttestation(attestation, key, { now, status });
  return { id: "", ...result };
}

function parseRegisterUuid(url: URL): { register: string } {
  return { register: url.pathname.split("/")[3] };
}

/** POST /v1/registers/{id}/credentials/entry — issue this register's own
 *  credential for one entry (admin token or the declared register owner). */
export async function issueEntryCredential(req: Request, env: Env, url: URL): Promise<Response> {
  const { register } = parseRegisterUuid(url);
  const auth = await authenticateEditorial(req, env, "Issuing a credential requires the register owner");
  if (!auth.ok) return auth.response;
  const config = await getWorkflowConfig(env, register);
  const denied = authorizeRole(auth.caller, ISSUER_ROLE, config, `issuing an entry credential for ${register}`);
  if (denied) return denied;
  const keys = await issuerKeys(env);
  if (!keys) return problem(503, "issuer_unconfigured", "No issuer key is configured on this deployment", "set VC_ISSUER_ID and VC_ISSUER_JWK (Ed25519 private JWK; optional ML-DSA) to issue credentials");

  let body: { uuid?: string; suite?: string; validDays?: number };
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON: {uuid, suite?, validDays?}"); }
  const uuid = String(body.uuid ?? "");
  if (!uuid) return problem(400, "uuid_required", "The entry uuid is required");
  const suite = body.suite === MLDSA_POC_CRYPTOSUITE ? MLDSA_POC_CRYPTOSUITE : POC_CRYPTOSUITE;
  const privateKey = suite === MLDSA_POC_CRYPTOSUITE ? keys.mldsa : keys.ed25519;
  if (!privateKey) return problem(409, "suite_unavailable", `The ${suite} suite is not available on this deployment`, suite === MLDSA_POC_CRYPTOSUITE ? "ML-DSA needs a key in VC_ISSUER_JWK.mldsa and native runtime support" : "the Ed25519 key is missing from VC_ISSUER_JWK");
  const subject = await entryFacts(env, register, uuid);
  if (!subject) return problem(404, "unknown_concept", "Unknown concept", `${register}/${uuid}`);

  const now = new Date();
  const validTo = new Date(now.getTime() + (Math.min(Math.max(Number(body.validDays ?? DEFAULT_VALID_DAYS), 1), 3650)) * 86_400_000);
  const kid = suite === MLDSA_POC_CRYPTOSUITE ? "key-2" : "key-1";
  const credential = await signCredential(
    buildCredential({ issuer: env.VC_ISSUER_ID!, entity: { id: `${register}/${uuid}`, name: String(subject.identifier ?? uuid), type: "register-entry", ...subject }, types: ["RegisterEntryCredential"] }),
    privateKey,
    { cryptosuite: suite, verificationMethod: `${env.VC_ISSUER_ID}#key-${kid === "key-1" ? "1" : "2"}` },
  );
  const attestation = mintAttestation(credential, { validFrom: now.toISOString(), validTo: validTo.toISOString() });
  const id = await storeAttestation(env, register, uuid, attestation, `issued by the register service (${auth.caller.actor})`);
  const verification = await verifyOne(env, attestation, keys, now.toISOString());
  return json({ register, uuid, attestationId: id, attestation, verification: { ...verification, id } }, 201);
}

/** POST /v1/registers/{id}/credentials/entity — issue the register's own
 *  credential for a recognized entity: that its published procedure
 *  configuration names the entity for the recorded roles. */
export async function issueEntityCredential(req: Request, env: Env, url: URL): Promise<Response> {
  const { register } = parseRegisterUuid(url);
  const auth = await authenticateEditorial(req, env, "Issuing a credential requires the register owner");
  if (!auth.ok) return auth.response;
  const config = await getWorkflowConfig(env, register);
  const denied = authorizeRole(auth.caller, ISSUER_ROLE, config, `issuing an entity credential for ${register}`);
  if (denied) return denied;
  const keys = await issuerKeys(env);
  if (!keys?.ed25519) return problem(503, "issuer_unconfigured", "No issuer key is configured on this deployment", "set VC_ISSUER_ID and VC_ISSUER_JWK to issue credentials");
  let body: { uuid?: string; suite?: string; validDays?: number };
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON: {uuid, suite?, validDays?}"); }
  const uuid = String(body.uuid ?? "");
  if (!uuid) return problem(400, "uuid_required", "The entity uuid is required");
  const row = await env.DB.prepare("SELECT name, kind, identifier, country FROM entity_names WHERE register = ? AND uuid = ?").bind(register, uuid).first() as { name: string; kind: string; identifier: string | null; country: string | null } | null;
  if (!row) return problem(404, "unknown_entity", "Unknown entity", `${register}/${uuid}`);
  const recognized = entitiesFromWorkflowConfig(register, (config ?? {}) as never).find((e) => e.uuid === uuid);
  const configHash = await sha256Hex(canonicalJson(config ?? {}));
  const now = new Date();
  const validTo = new Date(now.getTime() + (Math.min(Math.max(Number(body.validDays ?? DEFAULT_VALID_DAYS), 1), 3650)) * 86_400_000);
  const suite = body.suite === MLDSA_POC_CRYPTOSUITE && keys.mldsa ? MLDSA_POC_CRYPTOSUITE : POC_CRYPTOSUITE;
  const privateKey = suite === MLDSA_POC_CRYPTOSUITE ? keys.mldsa! : keys.ed25519;
  const subject = { "@type": "RecognizedEntity", register, uuid, name: row.name, type: row.kind, ...(row.identifier ? { identifier: row.identifier } : {}), ...(row.country ? { country: row.country } : {}), ...(recognized ? { recognizedRoles: recognized.roles } : {}), procedureConfigSha256: configHash };
  const credential = await signCredential(buildCredential({ issuer: env.VC_ISSUER_ID!, entity: { id: `${register}/entity/${uuid}`, ...subject }, types: ["RecognizedEntityCredential"] }), privateKey, { cryptosuite: suite, verificationMethod: `${env.VC_ISSUER_ID}#key-${suite === MLDSA_POC_CRYPTOSUITE ? "2" : "1"}` });
  const attestation = mintAttestation(credential, { validFrom: now.toISOString(), validTo: validTo.toISOString() });
  const id = await storeAttestation(env, register, uuid, attestation, `issued by the register service (${auth.caller.actor}) from the register's published procedure configuration`);
  const verification = await verifyOne(env, attestation, keys, now.toISOString());
  return json({ register, uuid, attestationId: id, attestation, verification: { ...verification, id } }, 201);
}

/** POST /v1/registers/{id}/attestations — record a third-party attestation
 *  for an item, verbatim (admin token or the declared register owner). */
export async function recordAttestation(req: Request, env: Env, url: URL): Promise<Response> {
  const { register } = parseRegisterUuid(url);
  const auth = await authenticateEditorial(req, env, "Recording an attestation requires the register owner");
  if (!auth.ok) return auth.response;
  const config = await getWorkflowConfig(env, register);
  const denied = authorizeRole(auth.caller, ISSUER_ROLE, config, `recording an attestation for ${register}`);
  if (denied) return denied;
  let body: { uuid?: string; attestation?: PocAttestation; source?: string };
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON: {uuid, attestation, source}"); }
  const uuid = String(body.uuid ?? "");
  const a = body.attestation;
  if (!uuid || !a || typeof a !== "object" || !a.credential || !a.credential.proof) return problem(400, "invalid_attestation", "attestation must be the envelope {credential (signed), proofSuite, validFrom?, validTo?, statusList?}");
  if (!a.credential.issuer || !a.credential.credentialSubject || !a.credential.issuanceDate) return problem(400, "invalid_attestation", "the credential needs issuer, issuanceDate and credentialSubject");
  const item = await env.DB.prepare("SELECT uuid FROM concepts WHERE register = ? AND uuid = ? UNION SELECT uuid FROM entity_names WHERE register = ? AND uuid = ?").bind(register, uuid, register, uuid).first();
  if (!item) return problem(404, "unknown_item", "No register item with that uuid", `${register}/${uuid}`);
  const source = String(body.source ?? "").trim();
  if (!source) return problem(400, "source_required", "Where the attestation was obtained must be recorded (provenance)");
  const keys = await issuerKeys(env);
  const verification = await verifyOne(env, a, keys, new Date().toISOString());
  const id = await storeAttestation(env, register, uuid, a, source);
  return json({ register, uuid, attestationId: id, verification: { ...verification, id }, note: "recorded verbatim; the register does not vouch for it — trust flows from the issuer" }, 201);
}

/** POST /v1/registers/{id}/verify — the read model: every attestation on an
 *  item, each with an honest verdict. Public. */
export async function verifyItem(req: Request, env: Env, url: URL): Promise<Response> {
  const { register } = parseRegisterUuid(url);
  let body: { uuid?: string; now?: string };
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON: {uuid, now?}"); }
  const uuid = String(body.uuid ?? "");
  if (!uuid) return problem(400, "uuid_required", "The item uuid is required");
  const now = body.now && !Number.isNaN(Date.parse(body.now)) ? new Date(body.now!).toISOString() : new Date().toISOString();
  const attestations = await attestationsFor(env, register, uuid);
  if (attestations.length === 0) return problem(404, "no_attestations", "No attestations are recorded for that item", `${register}/${uuid}`);
  const keys = await issuerKeys(env);
  const results = [];
  for (const row of attestations) {
    const attestation: PocAttestation = { credential: row.credential, proofSuite: String(row.proof_suite), ...(row.valid_from ? { validFrom: String(row.valid_from) } : {}), ...(row.valid_to ? { validTo: String(row.valid_to) } : {}), ...(row.status_list ? { statusList: String(row.status_list) } : {}) };
    const verdict = await verifyOne(env, attestation, keys, now, String(row.id));
    results.push({ id: row.id, type: row.credential.type?.filter((t) => t !== "VerifiableCredential").join(", ") || null, issuer: row.credential.issuer, subject: row.credential.credentialSubject?.id ?? null, proofSuite: row.proof_suite, validFrom: row.valid_from ?? null, validTo: row.valid_to ?? null, source: row.source_note, recordedAt: row.recorded_at, valid: verdict.valid, ...(verdict.reason ? { reason: verdict.reason } : {}) });
  }
  const summary = {
    verified: results.filter((r) => r.valid).length,
    invalid: results.filter((r) => !r.valid && /proof|signature|tamper|canonical/i.test(r.reason ?? "")).length,
    stale: results.filter((r) => !r.valid && /expired|notyet|valid/i.test(r.reason ?? "")).length,
    suspended: results.filter((r) => !r.valid && /credential-suspended/.test(r.reason ?? "")).length,
    revoked: results.filter((r) => !r.valid && /credential-revoked/.test(r.reason ?? "")).length,
    unresolvable: results.filter((r) => !r.valid && !/credential-(suspended|revoked)/.test(r.reason ?? "") && /unreachable|unavailable|status/i.test(r.reason ?? "")).length,
  };
  await env.DB.prepare("INSERT OR REPLACE INTO verification_snapshots(register, uuid, checked_at, summary, results) VALUES (?, ?, ?, ?, ?)").bind(register, uuid, now, JSON.stringify(summary), JSON.stringify(results)).run();
  return json({ register, uuid, checkedAt: now, summary, attestations: results });
}

/** GET /v1/entities — recognized entities (the second item class), by register and free text. */
export async function listEntities(req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.searchParams.get("register");
  const q = url.searchParams.get("q")?.trim();
  const where: string[] = [];
  const binds: string[] = [];
  if (register) { where.push("e.register = ?"); binds.push(register); }
  if (q) { where.push("(e.name LIKE ? OR e.identifier LIKE ?)"); binds.push(`%${q.replace(/[%_]/g, "")}%`, `%${q.replace(/[%_]/g, "")}%`); }
  const rows = await env.DB.prepare(
    `SELECT e.register, e.uuid, e.name, e.kind, e.identifier, e.country, i.status, i.valid_from, i.valid_to,
            (SELECT COUNT(*) FROM attestations a WHERE a.register = e.register AND a.uuid = e.uuid) AS attestations,
            (SELECT a.credential FROM attestations a WHERE a.register = e.register AND a.uuid = e.uuid
               AND json_extract(a.credential, '$.credentialSubject.recognizedRoles') IS NOT NULL
               ORDER BY a.recorded_at DESC LIMIT 1) AS role_credential,
            (SELECT s.summary FROM verification_snapshots s WHERE s.register = e.register AND s.uuid = e.uuid) AS last_verification
       FROM entity_names e LEFT JOIN items i ON i.register = e.register AND i.uuid = e.uuid ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY e.register, e.name LIMIT 200`,
  ).bind(...binds).all() as { results: Record<string, unknown>[] };
  return json({ entities: rows.results.map((r) => {
    const { role_credential, ...rest } = r;
    return { ...rest, roles: rolesFromCredentialJson(role_credential), last_verification: r.last_verification ? JSON.parse(String(r.last_verification)) : null };
  }) });
}

/** The roles a recognition credential names, read from its subject. */
function rolesFromCredentialJson(raw: unknown): string[] | undefined {
  if (!raw) return undefined;
  try {
    const roles = JSON.parse(String(raw))?.credentialSubject?.recognizedRoles;
    return Array.isArray(roles) ? roles.map(String) : undefined;
  } catch {
    return undefined;
  }
}

/** GET /v1/entities/{uuid} — one entity with its attestation summary. */
export async function getEntity(req: Request, env: Env, url: URL): Promise<Response> {
  const uuid = url.pathname.split("/")[3];
  const register = url.searchParams.get("register");
  if (!register) return problem(400, "register_required", "The register query parameter is required");
  const row = await env.DB.prepare("SELECT register, uuid, name, kind, identifier, country FROM entity_names WHERE register = ? AND uuid = ?").bind(register, uuid).first();
  if (!row) return problem(404, "unknown_entity", "Unknown entity", `${register}/${uuid}`);
  const item = await env.DB.prepare("SELECT status, valid_from, valid_to FROM items WHERE register = ? AND uuid = ?").bind(register, uuid).first();
  const attestations = await attestationsFor(env, register, uuid);
  const recognition = [...attestations].reverse().find((a) => Array.isArray((a.credential.credentialSubject as Record<string, unknown> | undefined)?.recognizedRoles));
  const snapshot = await env.DB.prepare("SELECT checked_at, summary FROM verification_snapshots WHERE register = ? AND uuid = ?").bind(register, uuid).first() as { checked_at: string; summary: string } | null;
  return json({
    ...row, roles: recognition ? ((recognition.credential.credentialSubject as Record<string, unknown>).recognizedRoles as string[]).map(String) : undefined,
    status: item?.status ?? null, valid_from: item?.valid_from ?? null, valid_to: item?.valid_to ?? null,
    attestations: attestations.map((a) => ({ id: a.id, issuer: a.credential.issuer, type: a.credential.type?.[1] ?? a.credential.type?.[0], proofSuite: a.proof_suite, validFrom: a.valid_from ?? null, validTo: a.valid_to ?? null, source: a.source_note, recordedAt: a.recorded_at })),
    lastVerification: snapshot ? { checkedAt: snapshot.checked_at, ...JSON.parse(snapshot.summary) } : null,
  });
}

/** Seed recognized entities from the register's own published procedure
 *  configuration: every role holder it names becomes an entity. Script-side
 *  helper (scripts/seed-entities.mjs runs it through the admin route). */
export function entitiesFromWorkflowConfig(register: string, config: { rolesAndResponsibilities?: Record<string, { name?: string; responsibilities?: string }> }): { uuid: string; name: string; kind: string; identifier: string | null; roles: string[]; responsibilities: string[] }[] {
  const out: { uuid: string; name: string; kind: string; identifier: string | null; roles: string[]; responsibilities: string[] }[] = [];
  const byName = new Map<string, { uuid: string; name: string; kind: string; roles: string[]; responsibilities: string[] }>();
  for (const [role, holder] of Object.entries(config.rolesAndResponsibilities ?? {})) {
    const name = String(holder?.name ?? "").trim();
    if (!name) continue;
    const uuid = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    if (!uuid) continue;
    const entry = byName.get(uuid) ?? { uuid, name, kind: /^[a-z]/i.test(name) && name.length < 24 && /member|public|user/i.test(name) ? "role-class" : "organization", roles: [], responsibilities: [] };
    entry.roles.push(role);
    if (holder?.responsibilities) entry.responsibilities.push(String(holder.responsibilities));
    byName.set(uuid, entry);
  }
  for (const e of byName.values()) out.push({ uuid: e.uuid, name: e.name, kind: e.kind, identifier: null, roles: e.roles, responsibilities: e.responsibilities });
  return out;
}
