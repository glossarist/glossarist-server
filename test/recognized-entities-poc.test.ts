import { describe, expect, it } from "vitest";
import {
  buildCredential,
  canonicalJsonBytes,
  generateIssuerKeyPair,
  importPrivateKey,
  importPublicKey,
  mintAttestation,
  runRoundTrip,
  signCredential,
  supportsEd25519,
  verifyAttestation,
  type PocVerifiableCredential,
} from "../src/recognized-entities/poc.js";

// #48 PoC (design note §7 steps 1-2): eddsa credential round-trip with
// verification. Runs on native WebCrypto; the runtime probe below decides
// pass vs explicit skip — Node 24 (the vitest runtime here) ships native
// Ed25519, verified locally.
const ed25519Available = await supportsEd25519();

// Seeded determinism fixture: a FIXED Ed25519 key pair imported from JWK so
// minted proof values are byte-stable across runs (RFC 8032 Ed25519 signing
// is deterministic; the bytes signed are canonical JSON, also stable).
const FIXED_PRIVATE_JWK: JsonWebKey = {
  kty: "OKP",
  crv: "Ed25519",
  alg: "Ed25519",
  ext: true,
  key_ops: ["sign"],
  d: "zRxE9zMoq0jzOE5tye3oqrP0oc3bZXhYa_kaJ45sUOA",
  x: "bdBNTURkJjqqjD58x43HQekmLTsuL7SEfT14ZsKSd-o",
};
const FIXED_PUBLIC_JWK: JsonWebKey = {
  kty: "OKP",
  crv: "Ed25519",
  alg: "Ed25519",
  ext: true,
  key_ops: ["verify"],
  x: "bdBNTURkJjqqjD58x43HQekmLTsuL7SEfT14ZsKSd-o",
};

const FIXED_ISSUANCE = "2026-11-30T00:00:00Z";
const ENTITY = {
  id: "urn:uuid:8f3c1e2a-7b44-4d55-9a01-2f6e5c8b9d10",
  name: "National Calibration Service — Example",
  type: "RecognizedEntity",
};

// Byte-stable expected proof over the fixed fixture below (captured from the
// first deterministic run; any canonicalization or payload change breaks this
// loudly, which is the point).
const EXPECTED_PROOF =
  "HeBX4LbJOoJp-c0yyAqcDfsMAULcAxkw7k0ayOKmsXpMZuufVahepOCSDH2O4UnfCWPt6CunuHc1DTE-QvEODQ";

describe("recognized-entities VC PoC (#48, §7 steps 1-2)", () => {
  it.skipIf(!ed25519Available)("runtime probe: native WebCrypto Ed25519 is available", async () => {
    expect(await supportsEd25519()).toBe(true);
  });

  it.skipIf(!ed25519Available)(
    "round-trips a recognized-entity credential: mint -> sign -> verify passes honestly",
    async () => {
      const { credential, attestation, result } = await runRoundTrip({
        issuer: "did:web:example-issuer.example",
        entity: ENTITY,
        issuanceDate: FIXED_ISSUANCE,
      });

      // Minimal W3C VC 2.0 shape; credentialStatus omitted by design.
      expect(credential["@context"]).toContain("https://www.w3.org/ns/credentials/v2");
      expect(credential.type).toEqual(["VerifiableCredential", "RecognizedEntityCredential"]);
      expect(credential.credentialSubject).toEqual(ENTITY);
      expect(credential).not.toHaveProperty("credentialStatus");
      expect(credential.proof.type).toBe("DataIntegrityProof");
      expect(credential.proof.proofPurpose).toBe("assertionMethod");

      expect(attestation.proofSuite).toBe(credential.proof.cryptosuite);
      expect(result.valid).toBe(true);
      // Honest reason states exactly what was and was not checked.
      expect(result.reason).toMatch(/proof verified/);
      expect(result.reason).toMatch(/status NOT checked/);
    },
  );

  it.skipIf(!ed25519Available)("rejects a tampered credentialSubject", async () => {
    const keyPair = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      keyPair.privateKey,
    );

    const tampered = JSON.parse(JSON.stringify(mintAttestation(signed)));
    tampered.credential.credentialSubject.name = "National Calibration Service — ExampleX"; // one-character mutation

    const result = await verifyAttestation(tampered, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-mismatch/);
  });

  it.skipIf(!ed25519Available)("rejects a one-byte flip in the proof value", async () => {
    const keyPair = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      keyPair.privateKey,
    );
    const attestation = mintAttestation(signed);

    const flipped = structuredClone(attestation);
    const first = flipped.credential.proof.proofValue[0];
    flipped.credential.proof.proofValue = (first === "A" ? "B" : "A") + flipped.credential.proof.proofValue.slice(1);

    const result = await verifyAttestation(flipped, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-mismatch/);
  });

  it.skipIf(!ed25519Available)("rejects verification with the wrong key", async () => {
    const signer = await generateIssuerKeyPair();
    const stranger = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      signer.privateKey,
    );

    const result = await verifyAttestation(mintAttestation(signed), stranger.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-mismatch/);
  });

  it.skipIf(!ed25519Available)("reports a proof-error honestly for an unusable key", async () => {
    const signer = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      signer.privateKey,
    );

    // A PRIVATE key cannot verify: honest proof-error, not a silent pass.
    const result = await verifyAttestation(mintAttestation(signed), signer.privateKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-error/);
  });

  it.skipIf(!ed25519Available)("is deterministic: fixed JWK fixture mints a byte-stable proof", async () => {
    const privateKey = await importPrivateKey(FIXED_PRIVATE_JWK);
    const publicKey = await importPublicKey(FIXED_PUBLIC_JWK);

    const mint = () =>
      signCredential(
        buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
        privateKey,
      );
    const first = await mint();
    const second = await mint();
    expect(second.proof.proofValue).toBe(first.proof.proofValue);
    expect(first.proof.proofValue).toBe(EXPECTED_PROOF);

    // The canonical-JSON stand-in makes the signed bytes independent of the
    // object's key insertion order — the proof over a re-ordered VC matches.
    const reordered: PocVerifiableCredential = {
      credentialSubject: ENTITY,
      issuanceDate: FIXED_ISSUANCE,
      issuer: "did:web:example-issuer.example",
      type: ["VerifiableCredential", "RecognizedEntityCredential"],
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://www.w3.org/ns/credentials/examples/v2",
      ],
    };
    expect(canonicalJsonBytes(reordered)).toEqual(canonicalJsonBytes(buildCredential({ issuer: reordered.issuer, entity: ENTITY, issuanceDate: FIXED_ISSUANCE })));
    const reorderedSigned = await signCredential(reordered, privateKey);
    expect(reorderedSigned.proof.proofValue).toBe(EXPECTED_PROOF);

    // And the fixed fixture verifies.
    const result = await verifyAttestation(mintAttestation(first), publicKey);
    expect(result.valid).toBe(true);
  });

  it.skipIf(!ed25519Available)("refuses an unknown proof suite honestly", async () => {
    const keyPair = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      keyPair.privateKey,
    );
    // A stored attestation referencing a suite this verifier does not know
    // (e.g. ML-DSA arriving before the verifier supports it): honest refusal.
    const attestation = structuredClone(mintAttestation(signed));
    const UNSUPPORTED_SUITE = "ml-dsa-44-poc-later-slice";
    attestation.proofSuite = UNSUPPORTED_SUITE;
    attestation.credential.proof.cryptosuite = UNSUPPORTED_SUITE;

    const result = await verifyAttestation(attestation, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/unsupported-proof-suite/);
  });

  it.skipIf(!ed25519Available)("refuses a status-list attestation with honest status-unavailable (never a silent pass)", async () => {
    const keyPair = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      keyPair.privateKey,
    );
    const attestation = mintAttestation(signed, { statusList: "https://issuer.example/status/3" });

    const result = await verifyAttestation(attestation, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/status-unavailable/);
  });

  it.skipIf(!ed25519Available)("reports a past-validity attestation stale honestly (§7 step 2, clock injected)", async () => {
    const keyPair = await generateIssuerKeyPair();
    const signed = await signCredential(
      buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE }),
      keyPair.privateKey,
    );
    const attestation = mintAttestation(signed, {
      validFrom: "2026-01-01T00:00:00Z",
      validTo: "2026-06-01T00:00:00Z",
    });

    // Within the validity window -> valid.
    const inWindow = await verifyAttestation(attestation, keyPair.publicKey, { now: "2026-03-15T12:00:00Z" });
    expect(inWindow.valid).toBe(true);

    // System clock moved past validity (injected now) -> honest stale.
    const stale = await verifyAttestation(attestation, keyPair.publicKey, { now: "2026-12-01T00:00:00Z" });
    expect(stale.valid).toBe(false);
    expect(stale.reason).toMatch(/attestation-stale/);
    expect(stale.reason).toMatch(/kept in the record/);
  });
});
