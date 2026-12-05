# ADR 0005 — the person-readable showcase lives in concept-browser, behind per-site feature flags

- Status: accepted (2026-12-04)
- Context: the register's capabilities (ask, SPARQL, entities, agents,
  conformance, credential checks) needed human-readable pages without
  changing any other site that uses the same package.
- Decision: the pages are part of concept-browser and render only where the
  site configuration enables them; the default is off. Pages call the
  same-origin API and show failures as failures (budget spent, no entry,
  unreachable service).
- Consequences: other consumers are untouched; a site opts in with one
  configuration block; the pages are tested with real servers and a
  real-browser smoke.
