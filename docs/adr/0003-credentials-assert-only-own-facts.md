# ADR 0003 — credentials assert only the register's own facts; attestations are recorded, never vouched for

- Status: accepted (2026-12-04, issue #48)
- Context: a register can sign what it knows (designations, status, sources,
  a content hash, the build) and can receive credentials from others
  (accreditations, endorsements). Vouching for someone else's claim would
  make the register liable for it.
- Decision: the register issues credentials only over facts it states itself.
  Third-party credentials are stored verbatim with their provenance.
  Verification is a read model with honest outcomes — valid, invalid, stale,
  unresolvable; never a silent pass.
- Consequences: trust follows the issuer of each claim; an unreachable
  issuer's key makes the outcome `unresolvable`, which is correct behavior.
