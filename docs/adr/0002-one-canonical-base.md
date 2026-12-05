# ADR 0002 — one canonical base: vocab.oimlsmart.org for the service and the identifiers

- Status: accepted (2026-12-04, issue #35)
- Context: data identifiers said `oimlsmart.github.io/vocab`, branding said
  `www.oimlsmart.org/vocab`, and the service lived at `vocab.oimlsmart.org`
  — three bases for one register.
- Decision: the service origin is the canonical base for entry IRIs, the
  sitemap, `/id/` redirects, DCAT and PROV. Other hosts are mirrors or
  redirect to it.
- Consequences: a dereferenceable identifier resolves on the same origin that
  serves it. Renaming the base later is a data migration (every IRI
  changes), not a configuration tweak.
