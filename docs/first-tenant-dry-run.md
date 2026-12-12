# First-tenant dry run (on paper) — multi-tenant runbook walkthrough

Status: PAPER EXERCISE ONLY — no infrastructure provisioned, **no external
contact made or proposed** (contact with any external SDO is owner-gated).
This walks the multi-tenant runbook's checklist end-to-end for the most
likely first external tenant so every step, cost, and open question is
visible before anything real happens.

## The candidate tenant (hypothetical values, illustrative)

| Field | Paper value |
|---|---|
| Tenant id | `iec-iev` (International Electrotechnical Vocabulary) |
| Canonical origin | `https://iev.vocab.example.org` (their choice — GATE) |
| Dataset repo | their org's repo or ours (`glossarist/iev-dataset`) — GATE |
| Registers | ~60 IEV sections (~20k concepts, 3 languages: eng/fr/ru) |
| Workflow | section-level control bodies; FERIN spec stated by them (we never invent roles/identities) |

Why this candidate: the IEV is the largest JSI-relevant vocabulary with an
active editorial process; the stack already speaks its data model (IEV
subset tenant exists internally); hosting it exercises every platform
feature (multi-language search, per-section workflows, exports at scale).

## Checklist walk (runbook §4)

1. **Tenant record** (auto) — `meta` rows: `tenant=iec-iev`,
   `origin=https://iev.vocab.example.org`, GH repo map
   `GH_REPOS={"iec-iev":"org/iev-dataset"}`. Open question: repo under
   their org (their SSOT) or mirrored under ours? Recommendation: theirs;
   we hold a deploy key.
2. **Provision** (auto) — D1 `glossarist-iec-iev` (schema.sql applied), R2
   prefix `t/iec-iev/builds/{build_id}/…`, KV id per tenant, Vectorize
   `glossarist-semantic-iec-iev` (created at first semantic enable),
   DO facet `tenant=iec-iev` on the shared `ReviewQueueDurableObject`.
   Cost note: D1 free tier covers this scale; R2 ~2 GB; vectorize 60k+
   vectors (pricing per the WfP account).
3. **DNS + certificate** (GATE) — `iev.vocab.example.org` CNAME → the
   dispatch namespace; CF cert automatic. Needs their DNS token or a
   delegated zone.
4. **Git SSOT + credentials** (GATE) — repo location decision; per-tenant
   `GH_TOKEN` as a WfP secret binding (never in D1, never in code); the
   proposal bridge activates per tenant exactly like vocab.oimlsmart.org
   will with our own token.
5. **First ingest** (auto) — `scripts/ingest.mjs --data <their dist/data>
   --build-id b1 --push` with tenant env (D1/R2 ids). Their dist/data comes
   from the same concept-browser pipeline (site-config with
   `uri_base: https://iev.vocab.example.org`). Expect ~60 registers,
   ~1.1M D1 rows (concepts+designations+items), 40–60 min R2 upload at
   today's driver throughput.
6. **Workflow config** (GATE) — their registerOwner PUTs the FERIN spec
   per register (`x-glossarist.stateMachine` + `identities.controlBody`
   with THEIR people). We validate the machine profile; we do not author it.
7. **Golden against the new origin** (auto) — golden.mjs
   `https://iev.vocab.example.org` must pass all cases (the suite is
   tenant-agnostic by design: no OIML-specific assertions). Note: the
   `site-cie-index` case is OIML-account-specific — the runbook should
   parametrize origin-specific cases; flag for the golden runner.
8. **Handoff** (GATE) — credentials, runbook URL, escalation contact.

## Metering expectations (runbook §3)

- 20k concepts, read-heavy traffic: negligible D1/R2 cost; the dominant
  variable costs are Workers AI (semantic) and DO time (only if workflows
  are used). Paper estimate at launch traffic (1k lookups/day, 10 SPARQL
  queries/day, semantic off until enabled): <$5/month equivalent compute.
- Meter rows land in `platform_meters` (tenant=iec-iev) via the dispatch
  worker; hourly rollups give the invoice line.

## Open questions for the owner (decisions before any real onboarding)

1. Repo jurisdiction: their org vs mirror under glossarist/*.
2. Dispatch namespace account: the oimlsmart account hosts us today —
   does the PLATFORM run there or on a ribose account? (billing + WfP
   enablement).
3. Custom-domain CNAME mechanics for an external tenant's zone.
4. Tenant-admin auth for step 6 (workflow PUT is ADMIN_TOKEN-gated today;
   the OAuth role binding is the real answer — sequencing decision).
5. The golden runner's origin-specific cases need a `--suite core|full`
   split before onboarding tenant #1.

## Explicitly NOT in this dry run

- Any contact with IEC or any standards body (owner-gated, separately).
- Any WfP namespace creation or account change.
- IEV data licensing questions (IEC copyright — entirely the owner's lane).

---

Superseded for operational purposes by `docs/deploy-new-client.md` (the
provisioner + runbook). This document remains as the dry-run record of the
first tenant onboarding exercise.
