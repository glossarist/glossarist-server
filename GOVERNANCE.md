# Governance — glossarist-server

Who decides what, how changes land, and what counts as done.

## Roles

| Role | Held by | Decides |
|---|---|---|
| Owner | @ronaldtse (OIML/BIML is the register owner) | requirements, releases and version numbers, the canonical identifier base, signing keys and identity, zone and DNS configuration, what is announced |
| Maintainers | added by the owner in CODEOWNERS | day-to-day changes within the owner's decisions |
| Automation | agents and workflows acting for the owner | executes only what the owner asked for; every change goes through a pull request with evidence; never commits to main, never pushes tags unless told |

The repository has one code owner today (`CODEOWNERS`). Add maintainers there;
this table changes with it.

## Changes

1. Every change is a pull request against `main`; `main` is protected.
2. Tests before features: a change that adds behavior adds the test that
   pins it. Model instances over doubles; real SQLite, real crypto, real
   servers in tests.
3. A deploy claim requires evidence: the golden suite on **both origins**
   (production and the remote dev origin), and for site changes a real-browser
   smoke of the pages touched. Record it in `docs/EVIDENCE.md`, mistakes
   included.
4. Versions are the owner's decision. A release is a version-bump pull
   request, then the `v*` tag; the release workflow publishes.
5. No fabricated identities, no AI attribution in commits; the author is the
   account that made the change.

## Data and identity

- The register serves its own facts only. Lineage and coverage are reported
  as they are; an unmodeled relation is empty, never inferred.
- Credentials are issued only about facts the register itself states; a
  third-party attestation is recorded verbatim with its provenance and is
  never vouched for.
- The canonical base for identifiers is `vocab.oimlsmart.org` (ADR 0002).
  Changing it is a data migration and an owner decision.

## Model and shapes

- The normative model is `glossarist/concept-model`; this server vendors the
  generated SHACL shapes and validates the build against them. A model change
  flows concept-model → glossarist-ruby / glossarist-js → datasets → here,
  never the other way round.
- A shape the model does not yet carry is stated as missing, not hand-written
  here (tracked in concept-model).

## Decisions

Architectural decisions are recorded in `docs/adr/` — one file per decision,
with its date and status. A new decision adds a file; it does not rewrite an
old one.

## Operational ownership

Some steps need credentials or dashboard access only the owner holds: zone
and DNS rules, `w3id.org`, signing-key registration for other organizations,
repository secrets, and webhook targets. They are tracked as owner actions
in the issues, never worked around.
