# Design — Editorial Workflow (issue #45)

Status: **design note — implementation follows in slices, one PR each.**
Authority: ROADMAP.md §Phase 2; FERIN register-specification schema (`~/src/enosema/ferin.org/src/builder/schema/registerSpecificationSchema.js`); the desktop app's proven 2020 CR lifecycle (36-feature inventory); glossarist-ruby#285 (PR bridge CLI).

## 1. Principles

1. **Git is the SSOT.** The server never writes concept data. Every content change is a *proposal*; a proposal's publication = a merged pull request against the dataset repository. The server indexes whatever the repo publishes (existing ingest flow).
2. **FERIN-conformant procedure, declared as data.** Each register declares its procedure (roles, stages, criteria, timeframes) as a register-specification document validated against the FERIN JSON Schema. The workflow engine reads the declaration — it does not hard-code governance.
3. **Honest audit.** Every state transition is an append-only event with actor + timestamp. No event is ever rewritten or deleted.
4. **Least privilege per role.** The six FERIN roles (registerOwner, registerManager, systemManager, controlBody, proposer, user) map to explicit permission checks; nothing is role-implied.

## 2. Register workflow configuration

Per register, stored in D1 (`workflow_config(register TEXT PRIMARY KEY, spec TEXT, schema_version TEXT, updated_at TEXT)`), written only by the registerOwner (or seeded by the owner's ingest script in v1):

```jsonc
{
  "ferinVersion": "2026",
  "registerOwner":   { "org": "OIML/BIML", "contact": "…" },
  "systemManager":   { "identity": "…oauth subject…" },
  "controlBody":     { "members": ["…identity…"], "approvalRule": "majority" },
  "proposers":       { "open": true, "identityAllowList": [] },
  "stages": [
    { "id": "draft",      "transitions": ["submitted"] },
    { "id": "submitted",  "transitions": ["under-review", "withdrawn"], "byRole": "proposer" },
    { "id": "under-review","transitions": ["accepted", "rejected"], "byRole": "controlBody", "minDurationDays": 14 }
  ],
  "appealProcess": { "timeframeDays": 30 },
  "repositories": { "proposalInput": "…", "deliberation": "…", "published": "…" }
}
```

Validation: the FERIN JSON Schema (lifted verbatim into `schemas/ferin-register-spec.schema.json` in this repo, with terminology-specific extensions under a `x-glossarist` key) is enforced at write time (Ajv or hand-rolled structural check — decision at implementation: Ajv adds a dependency, hand-rolled keeps zero-dep; the schema is machine-checkable either way). A register **without** a workflow config has no proposal surface: `GET /v1/proposals` returns an honest `workflow_not_configured` problem.

## 3. Identity and roles

- Authentication: Workers OAuth Provider (token verification against the id.oimlsmart.org issuer JWKS); unauthenticated callers are `user` role (read-only).
- Identity → role binding lives in the workflow config (`controlBody.members`, `systemManager.identity`), so governance changes are config changes, not code.
- Every role-gated endpoint answers `403 problem` naming the required role when the check fails.

## 4. Proposal lifecycle

A proposal wraps one atomic content change (create/update/retire of concepts in one register):

```
draft ──submit(proposer)──▶ under-review ──accept(controlBody)──▶ accepted(=merged, published)
  ▲                            │  └─reject(controlBody)──▶ rejected
  └────withdraw(proposer)──────┴────▶ withdrawn
```

- **Creation (draft → PR open)**: `POST /v1/proposals` with the concept-change payload → the bridge (glossarist-ruby#285 CLI server-side equivalent, or direct GitHub API with a repo-scoped token in a Worker secret) opens a branch + PR against the dataset repo with the rendered YAML diff. The PR URL is stored on the proposal — **the PR is the deliberation artifact** (review happens in GitHub where the content lives).
- **accept(controlBody)** = merge the PR via the API; the next ingest indexes the change; the proposal's `publishedAt` records the merge SHA.
- **Stages ↔ FERIN repository tiers**: draft=submission prepared, under-review=PR open (deliberation), accepted=PR merged (published).

## 5. Durable Objects + Workflows split

- **ReviewQueue DO** (one per register): holds live proposal state, vote tally, and watcher list; serialized transitions (uniqueness of the per-proposal state machine); serves `GET /v1/proposals?register=…&state=…` reads from D1 (source of truth) with the DO only arbitrating *writes*.
- **Workflows** (later slice): vote-window expiry reminders, stale-proposal sweeps (under-review > N days → notify), appeal-window tracking. Not needed for the MVP round-trip.
- **Email Service** (later slice): reviewer notifications on submit + reminders. Optional per config.

## 6. D1 schema (slice 2)

```sql
CREATE TABLE proposals(id TEXT PRIMARY KEY, register TEXT, state TEXT, title TEXT,
  payload TEXT, pr_url TEXT, pr_state TEXT, created_by TEXT, created_at TEXT,
  published_sha TEXT, updated_at TEXT);
CREATE TABLE proposal_events(proposal_id TEXT, seq INTEGER, state TEXT, actor TEXT,
  at TEXT, note TEXT, PRIMARY KEY(proposal_id, seq));  -- append-only
ALTER TABLE registers ADD COLUMN workflow_configured INTEGER DEFAULT 0; -- or derive from workflow_config presence
```

## 7. API surface (slice 2+, all Problem-Details, role-gated)

```
POST   /v1/proposals                          proposer    → create (opens PR)
GET    /v1/proposals?register=&state=         any         → list
GET    /v1/proposals/{id}                     any         → detail + event log
POST   /v1/proposals/{id}/submit              proposer    → draft → under-review
POST   /v1/proposals/{id}/accept              controlBody → under-review → accepted (merges PR)
POST   /v1/proposals/{id}/reject              controlBody → under-review → rejected
POST   /v1/proposals/{id}/withdraw            proposer    → draft|under-review → withdrawn
GET/PUT /v1/registers/{id}/workflow           owner       → workflow config (PUT validated)
```

Webhooks (`proposal.state-changed`) fire per transition per the AsyncAPI document.

## 8. Implementation slices (one PR each)

1. **S1 — config**: FERIN schema lift + validation, D1 table, GET/PUT workflow config, `workflow_not_configured` honest refusal elsewhere. Tests: schema accept/reject matrix.
2. **S2 — proposal core**: D1 tables, create/list/get/transition API, append-only events, role checks, golden + refusal cases. **Scratch-repo round-trip** with a stub bridge (no GitHub yet — the bridge interface is injected; the test uses a local-file bridge).
3. **S3 — GitHub bridge**: real PR open/merge via the API (token in a Worker secret; repo allow-list per config). Acceptance: a proposal round-trips on a scratch dataset repo end-to-end.
4. **S4 — DO review queue** (vote arbitration) + ruby#285 CLI pairing.
5. **S5 — Workflows sweeps + Email notifications** (config-gated).

## 9. Editor UI (separate issue #47)

The web editor consumes this API; its parity floor is the desktop inventory. The UI is out of scope for #45 slices — the API is.

## 10. Risks / decisions

- GitHub token scope: a fine-grained token limited to the allow-listed dataset repos; rotation documented.
- Who may self-register as proposer: config `proposers.open` (default false until OAuth roles exist).
- The FERIN schema is a trademarked foundation's interpretation — lifted as a *validation artifact*, attributed; not a dependency (per the ROADMAP decision).
- Conflict rule: PR merge conflicts fail the accept transition with an honest problem (`proposal_conflict`) — resolution happens in git, not in the API.

## 11. Paneron proposal-register standard (#276)

A register may instead select the **Paneron proposal-register state machine** (paneron/registry-kit, paneron/ruby-paneron-register) with `x-glossarist.stateMachine.standard = "paneron"` in its workflow config. The machine is defined once in `src/paneron.ts` (a mirror of registry-kit's `TRANSITIONS`, `State`, proposal/amendment types and item statuses):

- 11 proposal states: `draft`, `proposed`, `pending-control-body-review`, `returned-for-clarification`, `accepted`, `rejected`, `rejection-appealed-to-owner`, `withdrawn`, `accepted-on-appeal`, `rejection-upheld-on-appeal`, `appeal-withdrawn`
- 15 transitions with a Paneron stakeholder role (`owner`, `control-body`, `control-body-reviewer`, `manager`, `submitter`) and optional required input (`justification`, `registerManagerNotes`, `controlBodyDecisionEvent`, `appealReason`, `registerOwnerNotes`) — the transition name in `/v1/proposals/{id}/{transition}` is the target state
- proposal types `addition` | `clarification` | `amendment`; amendment types `supersession` (with `supersedingItemIds`), `retirement`, `invalidation`
- item statuses `submitted` | `valid` | `superseded` | `retired` | `invalid`

Paneron stakeholder roles map onto the six workflow roles: owner → registerOwner; manager → registerManager, systemManager; control-body / control-body-reviewer → controlBody; submitter → proposer.

`accepted` and `accepted-on-appeal` publish through the PR bridge (merge = publish). A paneron-standard spec may omit `stages` (the machine is the state machine) or restate the transition graph exactly — a tampered graph is rejected at PUT time. Proposal payloads in this standard store an object `{ changes, proposalType, amendmentType?, supersedingItemIds?, justification?, externalDiscussionURI?, registerVersion?, submittedBy?, notes }` (FERIN-profile proposals keep the bare changes array).

## 12. ISO 19135:2025 governance procedures (#275)

The workflow config may carry an `iso19135` register-specification section validated against ISO 19135:2025 requirement identifiers (`src/iso19135.ts`, requirement IDs from metanorma/iso-19135 `sources/iso-19135-2025/sections/data/*-rc.yaml`):

```json
"iso19135": {
  "edition": "2025",
  "governanceProcesses": { "proposal": {}, "approval": {}, "appeal": false, "contentManagement": {} },
  "timeLimits": { "approvalDays": 30 },
  "commitments": { "access": true, "persistence": true, "transparency": true },
  "identifierScheme": "…", "versioningScheme": "…", "proposerCriteria": "…", "publicationMethod": "…"
}
```

Mandatory at validation: the proposal, approval and content-management processes; an explicit appeal declaration (`false` when not implemented) with `appealDays` when implemented; `approvalDays`; the three commitments (access, persistence, transparency); identifier scheme, versioning scheme and proposer criteria. Every validation error names the violated `/req/...` requirement ID (e.g. `/req/register-specification/define-approval-time-limit`).

The section is optional: a FERIN-profile workflow without it stays valid. `GET`/`PUT /v1/registers/{id}/workflow` return an `iso19135` conformance view (`declared`, `satisfied[]`, `unsatisfied[]`) listing the tracked requirement IDs — honest: a spec without the section satisfies none of the ISO requirements.

Process-to-surface mapping: proposal → proposal API + event log; approval → control-body transitions + publish merge; appeal → Paneron appeal states (`rejected` → `rejection-appealed-to-owner` → `accepted-on-appeal` / `rejection-upheld-on-appeal`; §11) or a FERIN stage declaration; content management → PR-bridge merge (merge = publish); establishment and decommission are declarative only.
