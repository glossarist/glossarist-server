# Design note — Recognized entities + verifiable credentials (#48)

Status: DESIGN ONLY — no build until the owner approves (issue #48 acceptance gate).
Parent: #32; ROADMAP §2.1 P4. Targets the JSI Part 2 agenda (VC, Recognized Entities, UNTP, GS1 lessons).

## 1. Problem

No register engine today binds credentials to register items. Quality-infrastructure trust
registries need exactly that: a registry of QI entities (labs, NBs, calibration services)
whose entries carry verifiable attestations (accreditation scopes, calibrations) that a
machine can verify — post-quantum, because the validity horizon of a QI registry exceeds
the classical-cryptography comfort zone.

## 2. Shape: a second item class through the #46 registry contract

`recognized-entity` becomes the second item class rendered through the generic-items
core (#46). Nothing here touches the glossary item class; the v1 API never breaks.

Registry-contract entry (per #46's per-class tuple):

| Slot | recognized-entity binding |
|---|---|
| schema | JSON Schema: identity (name, identifier, country), entity type, statuses, temporal validity, attestations[] |
| SHACL | entity shape + attestation shape vendored from concept-model, same pipeline as gloss shapes |
| identity/search projection | D1 `items` row + `entity_names` projection table (name, identifier, country) for /v1/search and SPARQL |
| ontology module | `re:` module (recognized-entity) importing core; SKOS-free — foaf/rov-aligned (rov:RegisteredOrganization) |
| browser surfaces | entity list page, entity detail with attestation cards + verification state |
| exports | jsonld + turtle; CSV for registry listings |

## 3. Credentials as attestations

- A **VC attestation is a source type** on the entity item — same mechanism the glossary
  uses for `sources` (concept-model source types), extended with the VC envelope:
  issuer, issuance/expiry, proof suite, status list pointer, and the credential itself
  (stored as the verifiable presentation document, not re-modeled into internal fields).
- The register never *vouches* for the credential — it records and displays it. Trust
  flows from the issuer's own registry/anchor; the item's `sources` provenance states
  where the credential was obtained. This keeps the register engine neutral (UNTP/GS1
  lesson: registries that re-sign third-party claims inherit their liability).
- **Verification is a read-model operation**: `POST /v1/registers/{id}/verify` takes an
  entity uuid, fetches its VC attestations, checks proof + status + temporal validity,
  and returns per-attestation results (honest Problem-Details on unavailable status
  lists). The register is read-only for credentials — revocation belongs to the issuer.

## 4. Proof suites

- Suites: `eddsa-rdfc-2022` (classical, immediate) and the **ML-DSA Data-Integrity suite**
  (post-quantum). Workers' native Web Crypto shipped ML-KEM/ML-DSA in Oct 2026 — key
  generation, import/export, sign/verify are native; no WASM dependency, no user-measured
  latency cliff.
- Key handling: issuers hold keys, never the register. The register stores public
  material only where an attestation carries an embedded verification method; otherwise
  it resolves the issuer's verificationMethod by URL (DID or http) at verify time.
- Suite registry is a map (suite id → {sign, verify} over WebCrypto), OCP: new suite =
  one entry. No suite is "supported" until its conformance vectors pass in CI.

## 5. Credential status + temporal validity

Via the #46 flag model, not a bespoke table:

- item-level `status flags` carry the register-side lifecycle (proposed → recognized →
  suspended → withdrawn) through the FERIN procedure;
- attestation-level temporal validity (`validFrom` / `validTo`) drives what "currently
  attested" means in projections; expired attestations stay in the item, marked stale —
  never deleted (the register is an evidentiary record);
- credential status (suspension/revocation) is read live from the issuer's status list
  at verify time and cached briefly (TTL in KV, honest `status-unavailable` when the
  list is unreachable — never a silent pass).

## 6. MCP surface

One new tool, `resolve_entity`: {query, country?, type?} → matched entities with
attestation summary + last-verified snapshot. Verification runs through the same
`/verify` read-model (the MCP tool resolves, it does not trust).

## 7. PoC outline (owner-approved only)

1. item-class registration: schema + SHACL + projections in staging (no flag flip).
2. Round-trip: mint one eddsa credential (WebCrypto native) → ingest as attestation →
   `/verify` passes; flip system clock past validity → verify reports stale honestly.
3. ML-DSA vector conformance test green in CI → suite marked supported.
4. Cross-check one external anchor (owner-gated external contact).

## 8. Explicit non-goals

- No key custody, no issuer services, no signing on behalf of anyone.
- No DID-method zoo: verification methods resolve as URLs or did:web only, at first.
- No re-modeling of third-party credential payloads into register tables.
