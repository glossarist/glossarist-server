// Credential status lists (#48 §5 follow-up): verify-time resolution.
//
// At verify time an attestation carrying a status pointer is checked against
// the issuer's live status list — never silently passed. Supported shapes:
//
//   1. W3C Bitstring Status List v1.0 — credential.credentialStatus carries
//      `statusListCredential` (URL) + `statusListIndex`; the fetched document's
//      credentialSubject.encodedList is a GZIP-compressed bitstring (multibase
//      base64url, `u` prefix), bits read LSB-first, 0 = valid, 1 = the
//      statusPurpose (revocation → revoked, suspension → suspended). This is
//      also the shape a `statusList` URL resolves to when the credential
//      carries a credentialStatus index.
//   2. A plain JSON status document served at the `statusList` URL:
//      {"statuses": {"<credential id>": "valid" | "suspended" | "revoked"}}
//      (the key may also be the credential subject id or the stored
//      attestation id). Useful for issuers without a bitstring endpoint.
//
// Unreachable, malformed or out-of-range lists return "status-unavailable" —
// the honesty rule holds. Fetched documents are cached briefly (60 s) in the
// VERSIONS KV namespace as a best-effort courtesy, never a correctness
// requirement.
import type { Env } from "./types.js";
import type { PocAttestation, CredentialStatusVerdict } from "./recognized-entities/poc.js";

const CACHE_TTL_SECONDS = 60;

function cacheKey(url: string): string {
  return `status-list:${url}`;
}

async function fetchListDoc(url: string, env: Env): Promise<Record<string, unknown> | null> {
  const kv = env.VERSIONS;
  if (kv) {
    try {
      const cached = await kv.get(cacheKey(url), "text");
      if (cached) return JSON.parse(cached) as Record<string, unknown>;
    } catch { /* cache read is best-effort */ }
  }
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4_000) });
    if (!res.ok) return null;
    const text = await res.text();
    let doc: unknown;
    try { doc = JSON.parse(text); } catch { return null; }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
    if (kv) {
      try { await kv.put(cacheKey(url), text, { expirationTtl: CACHE_TTL_SECONDS }); } catch { /* cache write is best-effort */ }
    }
    return doc as Record<string, unknown>;
  } catch {
    return null;
  }
}

function base64urlBytes(value: string): Uint8Array | null {
  const multibase = value.startsWith("u") ? value.slice(1) : value;
  const padded = multibase.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (multibase.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function bitstringVerdict(bits: Uint8Array, index: number, purpose: string): CredentialStatusVerdict {
  const byte = index >> 3;
  if (byte >= bits.length) return "status-unavailable";
  const one = (bits[byte]! >> (index % 8)) & 1;
  if (!one) return "valid";
  return purpose.toLowerCase().includes("susp") ? "suspended" : "revoked";
}

/** Resolve the live status verdict for an attestation that carries a status
 *  pointer (credential.credentialStatus and/or envelope statusList). */
export async function resolveCredentialStatus(env: Env, attestation: PocAttestation, recordId?: string): Promise<CredentialStatusVerdict> {
  const cs = (attestation.credential.credentialStatus ?? null) as Record<string, unknown> | null;
  const envelopeList = typeof attestation.statusList === "string" && attestation.statusList ? attestation.statusList : null;
  const csListUrl = typeof cs?.statusListCredential === "string" ? cs.statusListCredential : null;
  const listUrl = csListUrl ?? envelopeList;
  if (!listUrl || !/^https:\/\//i.test(listUrl)) return "status-unavailable";

  const doc = await fetchListDoc(listUrl, env);
  if (!doc) return "status-unavailable";

  const subject = Array.isArray(doc.credentialSubject)
    ? (doc.credentialSubject[0] as Record<string, unknown> | undefined)
    : (doc.credentialSubject as Record<string, unknown> | undefined);

  // W3C Bitstring Status List v1.0
  const encodedList = subject && typeof subject === "object" ? subject.encodedList : undefined;
  if (typeof encodedList === "string") {
    const rawIndex = cs?.statusListIndex;
    const index = typeof rawIndex === "number" ? rawIndex : Number.parseInt(String(rawIndex ?? ""), 10);
    if (!Number.isInteger(index) || index < 0) return "status-unavailable";
    const packed = base64urlBytes(encodedList);
    if (!packed) return "status-unavailable";
    const bits = await gunzip(packed);
    if (!bits) return "status-unavailable";
    const purpose = String(subject?.statusPurpose ?? cs?.statusPurpose ?? "revocation");
    return bitstringVerdict(bits, index, purpose);
  }

  // Plain JSON status list keyed by credential / subject / attestation id.
  const statuses = doc.statuses;
  if (statuses && typeof statuses === "object" && !Array.isArray(statuses)) {
    const cred = attestation.credential as unknown as Record<string, unknown>;
    const ids: string[] = [];
    if (typeof cred.id === "string") ids.push(cred.id);
    const subjectId = (cred.credentialSubject as { id?: unknown } | undefined)?.id;
    if (typeof subjectId === "string") ids.push(subjectId);
    if (recordId) ids.push(recordId);
    for (const id of ids) {
      const entry = (statuses as Record<string, unknown>)[id];
      const value = typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? (entry as Record<string, unknown>).status
          : undefined;
      if (value === "valid" || value === "suspended" || value === "revoked") return value;
    }
  }

  return "status-unavailable";
}
