# D1 backup and restore

The register's index lives in one D1 database (`glossarist`; staging proof
database `glossarist-staging`). `scripts/d1-backup.mjs` exports it and
**proves the export is restorable** — a backup nobody restored is a hope.

## What one run does

    CLOUDFLARE_ACCOUNT_ID=<account> node scripts/d1-backup.mjs --drill

1. **Export** — `wrangler d1 export glossarist --remote --output backups/glossarist-<utc>.sql`.
   Production is only ever read. `backups/` is gitignored.
2. **Verify** — the dump is restored into an in-memory SQLite and every table's
   row count is compared with the live database. A mismatch fails the run.
3. **`--drill`** — the same dump is imported into a freshly created temporary
   D1 database (`glossarist-restore-drill-<stamp>`), the key tables are compared
   with production, and the temporary database is deleted again. Nothing shared
   is written to; staging and production are untouched.

Without `--drill` only steps 1–2 run (about a minute).

## Cadence

- **Before every serving switch** (`ingest.mjs … --push` without `--no-switch`).
- Weekly otherwise. The dump is small (15 MB on 2026-12-05) — keep the last
  thirty days, then monthly copies off-machine.

## Restore

Into **staging first**, then read the golden suite against it:

    wrangler d1 execute glossarist-staging --remote --file backups/glossarist-<utc>.sql

Into production only as a deliberate recovery, with the owner's go — it
replaces the index; R2 objects are immutable per build and are not touched:

    wrangler d1 execute glossarist --remote --file backups/glossarist-<utc>.sql
    # then: the golden suite on both origins, and the serving build id in `meta`.

## Record

2026-12-05 — `glossarist-2026-12-05T08-58-01-620Z.sql`, 15.39 MB: 16 tables
restored with 0 mismatches (registers 16, concepts 11,350, designations 15,714,
concept_sources 11,327, items 11,356, entity_names 6, attestations 291,
verification_snapshots 7, meta 5); cloud round trip into a temporary database:
9 key tables equal to production; temporary database deleted.
