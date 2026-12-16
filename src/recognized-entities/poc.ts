// Recognized entities + verifiable credentials — PoC (#48, design note §7
// steps 1-2; docs/design-recognized-entities-vcs.md). PROOF CODE ONLY:
// no route, no D1, no deploy. The register never vouches for a credential
// (§3) — it verifies proofs honestly and reports what it did NOT check.
//
// Round trip: mint a minimal W3C VC 2.0-shaped credential over a
// recognized-entity stub with a native WebCrypto Ed25519 key, sign a
// Data-Integrity-style proof over canonicalized credential bytes, then
// re-verify over the same bytes with the public key (true; tampered or
// wrong-key false).
//
// Canonicalization honesty (§4): the real `eddsa-rdfc-2022` suite signs over
// an RDF-canonicaled (URDNA2015) dataset. This PoC signs RFC-8785-flavoured
// canonical JSON bytes (recursively key-sorted, UTF-8) instead, and its
// cryptosuite id is therefore `eddsa-jcs-2023-poc` — deliberately NOT the
// real suite id: per §4 no suite is "supported" until its conformance
// vectors pass in CI, and none run here. Full RDF canonicalization is
// explicitly not this slice.
//
// Credential status (§5) is a verify-time concern against the issuer's live
// status list; PoC attestations carry none, and an attestation that DOES
// carry one refuses a silent pass (honest `status-unavailable`).
//
// ML-DSA (§7 step 3): the registry also carries an `mlds-poc` suite over the
// native WebCrypto ML-DSA primitive (FIPS 204; parameter sets ML-DSA-44/65/87,
// keygen default ML-DSA-65). Same canonical-JSON-bytes convention, pure mode
// with empty context, randomized signatures (no byte-stable proof values,
// unlike Ed25519). Per §4 the suite's conformance comes from NIST ACVP
// sigVer FIPS204 external/pure vectors run green in CI
// (test/fixtures/acvp-ml-dsa-sigver-pure.ts) — the id stays "mlds-poc"
// because no registered ML-DSA Data-Integrity cryptosuite is claimed or
// implemented here.

export type PocEntity = {
  id: string;
  name: string;
  type: string;
};

/** Minimal W3C VC 2.0-shaped credential (credentialStatus omitted by design). */
export type PocVerifiableCredential = {
  "@context": string[];
  type: string[];
  /** Optional credential id (third-party credentials may carry one). */
  id?: string;
  issuer: string;
  issuanceDate: string;
  credentialSubject: PocEntity & Record<string, unknown>;
  /** Absent from PoC-minted credentials; present on third-party input, where
   *  verify must refuse a silent pass (§5) rather than ignore it. */
  credentialStatus?: Record<string, unknown>;
};

export type PocProof = {
  type: "DataIntegrityProof";
  cryptosuite: string;
  verificationMethod: string;
  proofPurpose: "assertionMethod";
  /** base64url. Ed25519 signing is deterministic (RFC 8032); ML-DSA signing is
   *  randomized per FIPS 204, so ML-DSA proof values are NOT byte-stable. */
  proofValue: string;
};

export type PocSignedCredential = PocVerifiableCredential & { proof: PocProof };

/**
 * The §3 attestation envelope: the credential stored as the verifiable
 * document itself (never re-modeled into register fields), the suite id, and
 * envelope-level temporal validity + a recorded-but-never-fetched status
 * pointer (§5).
 */
export type PocAttestation = {
  credential: PocSignedCredential;
  proofSuite: string;
  validFrom?: string;
  validTo?: string;
  statusList?: string;
};

/** §3 read-model result: honest outcomes only — never a silent pass. */
export type VerifyResult = { valid: boolean; reason?: string };

/** §5: verify-time credential-status verdict read from the issuer's status list. */
export type CredentialStatusVerdict = "valid" | "suspended" | "revoked" | "status-unavailable";

/** §4: suite registry is a map; a new suite = one entry (OCP). */
type SuiteHandler = {
  sign(bytes: Uint8Array<ArrayBuffer>, privateKey: CryptoKey): Promise<string>;
  verify(bytes: Uint8Array<ArrayBuffer>, signatureB64Url: string, publicKey: CryptoKey): Promise<boolean>;
  /** §4 gate, stated per suite: what conformance evidence backs this entry.
   *  "No suite is 'supported' until its conformance vectors pass in CI." */
  conformance: string;
};

export const POC_CRYPTOSUITE = "eddsa-jcs-2023-poc";

/** §7 step 3: post-quantum suite over native WebCrypto ML-DSA (pure mode,
 *  empty context). Deliberately NOT a registered ML-DSA Data-Integrity
 *  cryptosuite id — the signed bytes are PoC canonical JSON. */
export const MLDSA_POC_CRYPTOSUITE = "mlds-poc";

/** FIPS 204 parameter sets Node's WebCrypto registers under their own name. */
export const MLDSA_PARAM_SETS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"] as const;
export type MlDsaParamSet = (typeof MLDSA_PARAM_SETS)[number];
export const MLDSA_DEFAULT_PARAM_SET: MlDsaParamSet = "ML-DSA-65";

/** ML-DSA signature lengths in bytes, per FIPS 204 (used to pin param sets). */
export const MLDSA_SIGNATURE_LENGTHS: Record<MlDsaParamSet, number> = {
  "ML-DSA-44": 2420,
  "ML-DSA-65": 3309,
  "ML-DSA-87": 4627,
};

function mldsAlgOf(key: CryptoKey, op: "sign" | "verify"): MlDsaParamSet {
  const name = key.algorithm.name;
  if (typeof name !== "string" || !(MLDSA_PARAM_SETS as readonly string[]).includes(name)) {
    throw new TypeError(`mlds-poc: ${op} requires an ML-DSA key, got algorithm '${String(name)}'`);
  }
  return name as MlDsaParamSet;
}

const suites = new Map<string, SuiteHandler>([
  [
    POC_CRYPTOSUITE,
    {
      conformance:
        "poc-only — no conformance vectors run; per §4 this suite is NOT 'supported'",
      async sign(bytes, privateKey) {
        const sig = await crypto.subtle.sign("Ed25519", privateKey, bytes);
        return toBase64Url(new Uint8Array(sig));
      },
      async verify(bytes, signatureB64Url, publicKey) {
        const signature = fromBase64Url(signatureB64Url); // throws on bad encoding -> honest proof-error
        return crypto.subtle.verify("Ed25519", publicKey, signature, bytes);
      },
    },
  ],
  [
    MLDSA_POC_CRYPTOSUITE,
    {
      conformance:
        "NIST ACVP ML-DSA sigVer FIPS204 external/pure vectors green in CI (test/fixtures/acvp-ml-dsa-sigver-pure.ts, §7 step 3); suite id stays 'mlds-poc' — no registered ML-DSA Data-Integrity cryptosuite is claimed",
      async sign(bytes, privateKey) {
        const alg = mldsAlgOf(privateKey, "sign"); // param set lives in the key, not the suite id
        const sig = await crypto.subtle.sign(alg, privateKey, bytes);
        return toBase64Url(new Uint8Array(sig));
      },
      async verify(bytes, signatureB64Url, publicKey) {
        const alg = mldsAlgOf(publicKey, "verify");
        const signature = fromBase64Url(signatureB64Url);
        return crypto.subtle.verify(alg, publicKey, signature, bytes);
      },
    },
  ],
]);

// --- PoC-level canonical JSON (NOT RDF dataset canonicalization) ---

/** RFC-8785-flavoured canonical JSON: recursive key sort, JSON.stringify leaves, UTF-8. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new TypeError("canonicalJson: undefined is not JSON");
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function canonicalJsonBytes(value: unknown): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(canonicalJson(value));
}

function withoutProof(credential: PocSignedCredential): PocVerifiableCredential {
  const { proof: _proof, ...without } = credential;
  return without;
}

// --- base64url ---

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// --- keys ---

export async function supportsEd25519(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}

export async function generateIssuerKeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
}

export async function importPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, "Ed25519", true, ["verify"]);
}

export async function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, "Ed25519", true, ["sign"]);
}

async function toVerifyKey(verifyKey: CryptoKey | JsonWebKey): Promise<CryptoKey> {
  if (verifyKey.constructor.name === "CryptoKey") return verifyKey as CryptoKey;
  const jwk = verifyKey as JsonWebKey;
  // AKP = ML-DSA key material (any parameter set — import validates the alg).
  if (jwk.kty === "AKP") return importMlDsaPublicKey(jwk);
  return importPublicKey(jwk);
}

// --- ML-DSA keys (AKP JWKs per draft-ietf-cose-dilithium: kty "AKP", alg the
// parameter-set name, `pub`/`priv` base64url raw key bytes). Note: Node's
// WebCrypto does NOT support raw-format export/import for ML-DSA — JWK only. ---

/** Runtime probe (§7 step 3): native WebCrypto ML-DSA for a parameter set. */
export async function supportsMlDsa(paramSet: MlDsaParamSet = MLDSA_DEFAULT_PARAM_SET): Promise<boolean> {
  try {
    await crypto.subtle.generateKey(paramSet, true, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}

export async function generateMlDsaKeyPair(paramSet: MlDsaParamSet = MLDSA_DEFAULT_PARAM_SET): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(paramSet, true, ["sign", "verify"])) as CryptoKeyPair;
}

function mldsAlgFromJwk(jwk: JsonWebKey): MlDsaParamSet {
  if (jwk.kty !== "AKP") {
    throw new TypeError(`ML-DSA JWK must have kty "AKP", got '${String(jwk.kty)}'`);
  }
  const alg = jwk.alg;
  if (typeof alg !== "string" || !(MLDSA_PARAM_SETS as readonly string[]).includes(alg)) {
    throw new TypeError(`ML-DSA JWK must carry alg one of ${MLDSA_PARAM_SETS.join("|")}, got '${String(alg)}'`);
  }
  return alg as MlDsaParamSet;
}

export async function importMlDsaPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, mldsAlgFromJwk(jwk), true, ["verify"]);
}

export async function importMlDsaPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, mldsAlgFromJwk(jwk), true, ["sign"]);
}

// --- mint ---

export function buildCredential(input: {
  issuer: string;
  /** The subject; production subjects carry more fields than the PoC trio. */
  entity: PocEntity & Record<string, unknown>;
  issuanceDate?: string;
  /** Secondary type; the PoC default is the recognized-entity credential. */
  types?: string[];
}): PocVerifiableCredential {
  return {
    "@context": [
      "https://www.w3.org/ns/credentials/v2",
      "https://www.w3.org/ns/credentials/examples/v2",
    ],
    type: ["VerifiableCredential", ...(input.types ?? ["RecognizedEntityCredential"])],
    issuer: input.issuer,
    issuanceDate: input.issuanceDate ?? new Date().toISOString(),
    credentialSubject: input.entity,
  };
}

export async function signCredential(
  credential: PocVerifiableCredential,
  privateKey: CryptoKey,
  opts: { cryptosuite?: string; verificationMethod?: string } = {},
): Promise<PocSignedCredential> {
  const cryptosuite = opts.cryptosuite ?? POC_CRYPTOSUITE;
  const suite = suites.get(cryptosuite);
  if (!suite) throw new Error(`signCredential: unknown cryptosuite '${cryptosuite}'`);
  const proofValue = await suite.sign(canonicalJsonBytes(credential), privateKey);
  return {
    ...credential,
    proof: {
      type: "DataIntegrityProof",
      cryptosuite,
      verificationMethod: opts.verificationMethod ?? `${credential.issuer}#key-1`,
      proofPurpose: "assertionMethod",
      proofValue,
    },
  };
}

export function mintAttestation(
  signed: PocSignedCredential,
  opts: { validFrom?: string; validTo?: string; statusList?: string } = {},
): PocAttestation {
  return {
    credential: signed,
    proofSuite: signed.proof.cryptosuite,
    ...(opts.validFrom !== undefined && { validFrom: opts.validFrom }),
    ...(opts.validTo !== undefined && { validTo: opts.validTo }),
    ...(opts.statusList !== undefined && { statusList: opts.statusList }),
  };
}

/**
 * Convenience for the §7 step-2 demo: one fresh eddsa round trip —
 * keygen -> mint -> sign -> verify. Returns everything seen on the wire.
 */
export async function runRoundTrip(input: {
  issuer: string;
  entity: PocEntity;
  issuanceDate?: string;
}): Promise<{ credential: PocSignedCredential; attestation: PocAttestation; result: VerifyResult }> {
  const keyPair = await generateIssuerKeyPair();
  const credential = await signCredential(buildCredential(input), keyPair.privateKey);
  const attestation = mintAttestation(credential);
  const result = await verifyAttestation(attestation, keyPair.publicKey);
  return { credential, attestation, result };
}

// --- verify (the §3 read-model shape) ---

export async function verifyAttestation(
  attestation: PocAttestation,
  verifyKey: CryptoKey | JsonWebKey,
  opts: { now?: string; status?: CredentialStatusVerdict } = {},
): Promise<VerifyResult> {
  const suiteId = attestation.proofSuite ?? attestation.credential?.proof?.cryptosuite;
  const suite = suiteId === undefined ? undefined : suites.get(suiteId);
  if (!suite) {
    return {
      valid: false,
      reason: `unsupported-proof-suite: '${String(suiteId)}' — known suites: ${[...suites.keys()].join(", ")}`,
    };
  }

  const proof = attestation.credential?.proof;
  if (!proof || typeof proof.proofValue !== "string" || proof.proofValue.length === 0) {
    return { valid: false, reason: "no-proof: credential carries no verifiable proof" };
  }

  let proofOk: boolean;
  try {
    const publicKey = await toVerifyKey(verifyKey);
    proofOk = await suite.verify(canonicalJsonBytes(withoutProof(attestation.credential)), proof.proofValue, publicKey);
  } catch (error) {
    return {
      valid: false,
      reason: `proof-error: ${(error as Error).message} (malformed proof value or unusable key)`,
    };
  }
  if (!proofOk) {
    return {
      valid: false,
      reason:
        "proof-mismatch: signature does not verify over the canonical credential bytes — credential was modified after signing, or signed by a different key",
    };
  }

  // Envelope-level temporal validity (§5). Expired attestations report stale
  // honestly — they are never silently passed nor deleted.
  const nowMs = Date.parse(opts.now ?? new Date().toISOString());
  const fromMs = attestation.validFrom === undefined ? null : Date.parse(attestation.validFrom);
  const toMs = attestation.validTo === undefined ? null : Date.parse(attestation.validTo);
  if (fromMs !== null && !Number.isNaN(fromMs) && nowMs < fromMs) {
    return { valid: false, reason: `attestation-not-yet-valid: validFrom ${attestation.validFrom} is in the future at ${opts.now}` };
  }
  if (toMs !== null && !Number.isNaN(toMs) && nowMs > toMs) {
    return { valid: false, reason: `attestation-stale: validTo ${attestation.validTo} has passed at ${opts.now} (kept in the record, marked stale)` };
  }

  // §5: credential status is read live from the issuer's status list —
  // never a silent pass. The caller resolves the status pointer (fetch +
  // short cache, src/credential-status.ts) and passes its verdict; an
  // unresolved pointer stays honest status-unavailable.
  const hasStatusPointer = Boolean(attestation.credential.credentialStatus || attestation.statusList);
  if (hasStatusPointer) {
    switch (opts.status) {
      case "valid":
        break;
      case "suspended":
        return { valid: false, reason: "credential-suspended: the issuer's status list reports the credential suspended" };
      case "revoked":
        return { valid: false, reason: "credential-revoked: the issuer's status list reports the credential revoked" };
      default:
        return {
          valid: false,
          reason: "status-unavailable: the attestation carries a status list pointer and the issuer's status list could not be fetched or was malformed — revocation status cannot be confirmed",
        };
    }
  }

  return {
    valid: true,
    reason: hasStatusPointer
      ? `proof verified (cryptosuite ${suiteId}); temporal validity ok; credential status checked against the issuer's status list`
      : `proof verified (cryptosuite ${suiteId}); temporal validity ok; credential status NOT checked — this attestation carries no status list`,
  };
}
