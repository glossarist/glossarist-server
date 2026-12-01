import { describe, expect, it } from "vitest";
import {
  buildCredential,
  canonicalJsonBytes,
  generateIssuerKeyPair,
  generateMlDsaKeyPair,
  importMlDsaPrivateKey,
  importMlDsaPublicKey,
  importPrivateKey,
  importPublicKey,
  mintAttestation,
  MLDSA_DEFAULT_PARAM_SET,
  MLDSA_PARAM_SETS,
  MLDSA_POC_CRYPTOSUITE,
  MLDSA_SIGNATURE_LENGTHS,
  POC_CRYPTOSUITE,
  runRoundTrip,
  signCredential,
  supportsEd25519,
  supportsMlDsa,
  verifyAttestation,
  type PocVerifiableCredential,
} from "../src/recognized-entities/poc.js";
import {
  ACVP_ML_DSA_SIGVER_PROVENANCE,
  ACVP_ML_DSA_SIGVER_PURE,
} from "./fixtures/acvp-ml-dsa-sigver-pure.js";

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
    // (e.g. a registered ML-DSA Data-Integrity cryptosuite id arriving before
    // its real canonicalizer does — the PoC's mlds suite id differs): honest
    // refusal, never a silent pass.
    const attestation = structuredClone(mintAttestation(signed));
    const UNSUPPORTED_SUITE = "ml-dsa-data-integrity-unregistered-later-slice";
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

// --- ML-DSA PoC suite (#48, §7 step 3; docs/design-recognized-entities-vcs.md) ---

// Runtime probe decides pass vs explicit skip, exactly like the eddsa block:
// Node 24 ships experimental native WebCrypto ML-DSA (verified locally);
// if the runtime loses it, these tests skip honestly rather than fake a pass.
const mldsAvailable = await supportsMlDsa();

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> =>
  hex.length === 0 ? new Uint8Array(0) : Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));

const base64UrlDecodedLength = (text: string): number =>
  atob(text.replace(/-/g, "+").replace(/_/g, "/")).length;

/** AKP JWK (draft-ietf-cose-dilithium) from raw public-key hex (ACVP wire form). */
const akpJwk = (parameterSet: string, pkHex: string): JsonWebKey => ({
  kty: "AKP",
  alg: parameterSet,
  pub: (() => {
    let bin = "";
    for (const b of hexToBytes(pkHex)) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  })(),
  key_ops: ["verify"],
  ext: true,
});

/** Pure ML-DSA with empty context; ACVP vectors with a context use the
 *  {name, context} algorithm form (FIPS 204 domain separation handled natively). */
const mldsVerifyAlg = (name: string, context: Uint8Array<ArrayBuffer>): AlgorithmIdentifier =>
  context.length === 0 ? name : ({ name, context } as AlgorithmIdentifier);

const MLDSCredential = () =>
  buildCredential({ issuer: "did:web:example-issuer.example", entity: ENTITY, issuanceDate: FIXED_ISSUANCE });

const signMlDsa = (privateKey: CryptoKey) => signCredential(MLDSCredential(), privateKey, { cryptosuite: MLDSA_POC_CRYPTOSUITE });

describe("recognized-entities ML-DSA PoC (#48, §7 step 3)", () => {
  it.skipIf(!mldsAvailable)(
    "runtime probe: native WebCrypto ML-DSA is available for all FIPS 204 parameter sets",
    async () => {
      for (const paramSet of MLDSA_PARAM_SETS) {
        expect(await supportsMlDsa(paramSet)).toBe(true);
      }
    },
  );

  it.skipIf(!mldsAvailable)(
    "round-trips an mlds-poc attestation: ML-DSA-65 keygen -> mint -> verify passes honestly",
    async () => {
      const keyPair = await generateMlDsaKeyPair(); // default parameter set
      expect(keyPair.privateKey.algorithm.name).toBe(MLDSA_DEFAULT_PARAM_SET);

      const signed = await signMlDsa(keyPair.privateKey);
      expect(signed.proof.cryptosuite).toBe(MLDSA_POC_CRYPTOSUITE);
      // Param-set pin: FIPS 204 ML-DSA-65 signatures are exactly 3309 bytes.
      expect(base64UrlDecodedLength(signed.proof.proofValue)).toBe(MLDSA_SIGNATURE_LENGTHS["ML-DSA-65"]);

      const attestation = mintAttestation(signed);
      expect(attestation.proofSuite).toBe(MLDSA_POC_CRYPTOSUITE);
      const result = await verifyAttestation(attestation, keyPair.publicKey);
      expect(result.valid).toBe(true);
      expect(result.reason).toMatch(/proof verified/);
      expect(result.reason).toMatch(/mlds-poc/);
      expect(result.reason).toMatch(/status NOT checked/);
    },
  );

  it.skipIf(!mldsAvailable)("rejects a tampered credentialSubject under the mlds suite", async () => {
    const keyPair = await generateMlDsaKeyPair();
    const attestation = mintAttestation(await signMlDsa(keyPair.privateKey));

    const tampered = JSON.parse(JSON.stringify(attestation));
    tampered.credential.credentialSubject.name = "National Calibration Service — ExampleX"; // one-character mutation

    const result = await verifyAttestation(tampered, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-mismatch/);
  });

  it.skipIf(!mldsAvailable)("rejects verification with the wrong ML-DSA key", async () => {
    const signer = await generateMlDsaKeyPair();
    const stranger = await generateMlDsaKeyPair();
    const attestation = mintAttestation(await signMlDsa(signer.privateKey));

    const result = await verifyAttestation(attestation, stranger.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-mismatch/);
  });

  it.skipIf(!mldsAvailable)("reports a proof-error honestly when the verify key is not an ML-DSA key", async () => {
    const signer = await generateMlDsaKeyPair();
    const edKey = await generateIssuerKeyPair(); // Ed25519 public key
    const attestation = mintAttestation(await signMlDsa(signer.privateKey));

    const result = await verifyAttestation(attestation, edKey.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/proof-error/);
    expect(result.reason).toMatch(/requires an ML-DSA key/);
  });

  it.skipIf(!mldsAvailable)(
    "supports every FIPS 204 parameter set through the single mlds-poc registry entry",
    async () => {
      for (const paramSet of MLDSA_PARAM_SETS) {
        const keyPair = await generateMlDsaKeyPair(paramSet);
        const signed = await signMlDsa(keyPair.privateKey);
        expect(base64UrlDecodedLength(signed.proof.proofValue)).toBe(MLDSA_SIGNATURE_LENGTHS[paramSet]);
        const result = await verifyAttestation(mintAttestation(signed), keyPair.publicKey);
        expect(result.valid, `${paramSet} round trip must verify`).toBe(true);
      }
    },
  );

  it.skipIf(!mldsAvailable)("still refuses unknown suites, listing every registered suite", async () => {
    const keyPair = await generateMlDsaKeyPair();
    const attestation = structuredClone(mintAttestation(await signMlDsa(keyPair.privateKey)));
    attestation.proofSuite = "no-such-suite";
    attestation.credential.proof.cryptosuite = "no-such-suite";

    const result = await verifyAttestation(attestation, keyPair.publicKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/unsupported-proof-suite/);
    expect(result.reason).toMatch(POC_CRYPTOSUITE);
    expect(result.reason).toMatch(MLDSA_POC_CRYPTOSUITE);
  });

  it.skipIf(!mldsAvailable)(
    "keys round-trip through AKP JWKs; ML-DSA signatures are randomized — documented gap, not byte-stable like eddsa",
    async () => {
      const keyPair = await generateMlDsaKeyPair();
      const privJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
      const pubJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
      const rePrivate = await importMlDsaPrivateKey(privJwk);
      const rePublic = await importMlDsaPublicKey(pubJwk);

      const first = await signMlDsa(keyPair.privateKey);
      const second = await signMlDsa(rePrivate);

      // FIPS 204 signing is randomized (unlike RFC 8032 Ed25519): two mints
      // over the same canonical bytes never repeat — so there is NO
      // byte-stable expected-proof test for this suite (honest gap).
      expect(second.proof.proofValue).not.toBe(first.proof.proofValue);

      // But every mint verifies against BOTH the original and the
      // re-imported public key (key equivalence survives the JWK round trip),
      // including when the verifier only holds the JWK itself.
      for (const verifyKey of [keyPair.publicKey, rePublic, pubJwk]) {
        expect((await verifyAttestation(mintAttestation(first), verifyKey)).valid).toBe(true);
        expect((await verifyAttestation(mintAttestation(second), verifyKey)).valid).toBe(true);
      }
    },
  );

  it.skipIf(!mldsAvailable)(
    "passes the NIST ACVP ML-DSA sigVer conformance vectors (§4 gate — this is what the suite's conformance claims)",
    async () => {
      // Provenance pinned: unmodified NIST ACVP-Server artifact subset.
      expect(ACVP_ML_DSA_SIGVER_PROVENANCE.revision).toBe("FIPS204");
      expect(ACVP_ML_DSA_SIGVER_PROVENANCE.mode).toBe("sigVer");
      // One expected-pass and one expected-fail vector per parameter set.
      const paramsSeen = new Set(ACVP_ML_DSA_SIGVER_PURE.map((v) => v.parameterSet));
      expect([...paramsSeen].sort()).toEqual([...MLDSA_PARAM_SETS].sort());
      expect(ACVP_ML_DSA_SIGVER_PURE.filter((v) => v.kind === "positive").length).toBe(3);
      expect(ACVP_ML_DSA_SIGVER_PURE.filter((v) => v.kind === "negative").length).toBe(3);

      for (const vector of ACVP_ML_DSA_SIGVER_PURE) {
        const publicKey = await importMlDsaPublicKey(akpJwk(vector.parameterSet, vector.pk));
        const ok = await crypto.subtle.verify(
          mldsVerifyAlg(vector.parameterSet, hexToBytes(vector.context)),
          publicKey,
          hexToBytes(vector.signature),
          hexToBytes(vector.message),
        );
        expect(
          ok,
          `${vector.parameterSet} tcId ${vector.tcId} (${vector.kind}) must ${vector.testPassed ? "verify" : "NOT verify"}`,
        ).toBe(vector.testPassed);
      }
    },
  );

  it.skipIf(!mldsAvailable)(
    "refuses a status-list mlds attestation honestly (envelope path is suite-agnostic)",
    async () => {
      const keyPair = await generateMlDsaKeyPair();
      const attestation = mintAttestation(await signMlDsa(keyPair.privateKey), {
        statusList: "https://issuer.example/status/3",
      });

      const result = await verifyAttestation(attestation, keyPair.publicKey);
      expect(result.valid).toBe(false);
      expect(result.reason).toMatch(/status-unavailable/);
    },
  );
});
