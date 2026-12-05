# ADR 0001 — the Worker serves the site from object storage, one immutable tree per build

- Status: accepted (2026-11-25, issue #25)
- Context: the site, the data files and the API indexes must describe the
  same version; a static host and a database drift the moment one updates
  before the other.
- Decision: each ingest writes `builds/<build-id>/site/...` and the data
  files to object storage, projects the index to D1, and then flips one
  switch (the serving build id). The Worker serves the site for that build;
  earlier builds are kept, so a switch back is one write.
- Consequences: deploys are atomic and reversible; a build is self-contained;
  the GitHub Pages host remains only a mirror whose canonical points here.
