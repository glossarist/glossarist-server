// ISO 19135:2025 governance vocabulary for the register workflow
// specification (metanorma/iso-19135, sources/iso-19135-2025).
//
// Requirement identifiers are the upstream /req/... paths from
// sections/data/*-rc.yaml (ISO 19135:2025 edition). A register workflow
// config may carry an "iso19135" register-specification section:
//
//   iso19135: {
//     edition: "2025",
//     governanceProcesses: { proposal: {...}, approval: {...},
//                            appeal: false | {...}, contentManagement: {...},
//                            establishment?: {...}, decommission?: {...} },
//     timeLimits: { approvalDays: 30, appealDays: 30 },
//     commitments: { access: true, persistence: true, transparency: true },
//     identifierScheme: "...", versioningScheme: "...",
//     proposerCriteria: "...", publicationMethod?: "...",
//   }
//
// validateIso19135Section() checks the governance content and names the
// requirement ID each failure violates; iso19135Conformance() reports the
// satisfied / unsatisfied requirement IDs for GET /v1/registers/{id}/workflow.
// Absence of the iso19135 section leaves a FERIN-profile workflow valid
// (backward compatible) and the conformance report honest: nothing satisfied.

export const ISO19135_EDITION = "2025";

/** The six ISO 19135:2025 roles and the workflow-config role keys they map onto. */
export const ISO19135_ROLES = [
  { role: "registerOwner", isoRole: "register-owner", requirement: "/req/roles/register-owner" },
  { role: "registerManager", isoRole: "register-manager", requirement: "/req/roles/register-manager" },
  { role: "controlBody", isoRole: "control-body", requirement: "/req/roles/control-body" },
  { role: "proposer", isoRole: "proposer", requirement: "/req/roles/proposer" },
  { role: "systemManager", isoRole: "register-system-manager", requirement: "/req/roles/register-system-manager" },
  { role: "user", isoRole: "register-user", requirement: "/req/roles/register-user" },
] as const;

export type Iso19135WorkflowRole = (typeof ISO19135_ROLES)[number]["role"];

export const ISO19135_GOVERNANCE_PROCESSES = ["establishment", "proposal", "approval", "appeal", "contentManagement", "decommission"] as const;
export type Iso19135GovernanceProcess = (typeof ISO19135_GOVERNANCE_PROCESSES)[number];

/** Processes the workflow requires for an operated register (proposal, approval, content management). */
export const ISO19135_REQUIRED_PROCESSES: readonly Iso19135GovernanceProcess[] = ["proposal", "approval", "contentManagement"];

export const ISO19135_COMMITMENTS = ["access", "persistence", "transparency"] as const;
export type Iso19135Commitment = (typeof ISO19135_COMMITMENTS)[number];

export type Iso19135Spec = {
  edition?: string;
  governanceProcesses?: Partial<Record<Iso19135GovernanceProcess, unknown>>;
  timeLimits?: { approvalDays?: number; appealDays?: number };
  commitments?: Partial<Record<Iso19135Commitment, unknown>>;
  identifierScheme?: string;
  versioningScheme?: string;
  proposerCriteria?: string;
  publicationMethod?: string;
};

type SpecShape = {
  rolesAndResponsibilities?: Record<string, unknown>;
  iso19135?: Iso19135Spec;
};

// Requirement IDs used by validation and the conformance view (upstream
// /req/... identifiers, ISO 19135:2025).
export const REQ = {
  roleRegisterOwner: "/req/roles/register-owner",
  roleRegisterManager: "/req/roles/register-manager",
  roleControlBody: "/req/roles/control-body",
  roleProposer: "/req/roles/proposer",
  roleSystemManager: "/req/roles/register-system-manager",
  roleUser: "/req/roles/register-user",
  specDefineGovernance: "/req/register-specification/define-governance",
  specDefineProposalProcess: "/req/register-specification/define-proposal-process",
  specDefineApprovalTimeLimit: "/req/register-specification/define-approval-time-limit",
  specSpecifyAppealAvailability: "/req/register-specification/specify-appeal-availability",
  specDefineAppealProcess: "/req/register-specification/define-appeal-process",
  specDefineAppealTimeLimit: "/req/register-specification/define-appeal-time-limit",
  specIdentifierScheme: "/req/register-specification/identifier-scheme",
  specVersioningScheme: "/req/register-specification/versioning-scheme",
  specDefineProposerCriteria: "/req/register-specification/define-proposer-criteria",
  commitmentAccess: "/req/commitments/access",
  commitmentPersistence: "/req/commitments/persistence",
  commitmentTransparency: "/req/commitments/transparency",
  approvalCompleteByTimeLimit: "/req/approval-process/complete-by-time-limit",
  contentPerformAction: "/req/content-management-process/perform-action",
  proposalSatisfyRequirements: "/req/proposal-process/satisfy-requirements",
} as const;

const NON_EMPTY = (v: unknown): boolean =>
  (typeof v === "string" && v.trim() !== "") || (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean" || (typeof v === "object" && v !== null);

const POSITIVE = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Structural validation of the iso19135 register-specification section.
 *  Appends requirement-ID-bearing error messages to +errors+; returns true
 *  when the section is valid. */
export function validateIso19135Section(iso: unknown, errors: string[]): boolean {
  const start = errors.length;
  if (typeof iso !== "object" || iso === null || Array.isArray(iso)) {
    errors.push(`iso19135 must be an object (${REQ.specDefineGovernance})`);
    return false;
  }
  const s = iso as Iso19135Spec;
  if (s.edition !== undefined && s.edition !== ISO19135_EDITION) {
    errors.push(`iso19135.edition must be "${ISO19135_EDITION}" when present (got ${JSON.stringify(s.edition)})`);
  }
  const procs = s.governanceProcesses;
  if (typeof procs !== "object" || procs === null) {
    errors.push(`iso19135.governanceProcesses must declare the governance processes (${REQ.specDefineGovernance})`);
  } else {
    if (procs.proposal === undefined || procs.proposal === null) {
      errors.push(`iso19135.governanceProcesses.proposal is required for an operated register (${REQ.specDefineProposalProcess})`);
    }
    if (procs.approval === undefined || procs.approval === null) {
      errors.push(`iso19135.governanceProcesses.approval is required for an operated register (${REQ.approvalCompleteByTimeLimit})`);
    }
    if (procs.contentManagement === undefined || procs.contentManagement === null) {
      errors.push(`iso19135.governanceProcesses.contentManagement is required for an operated register (${REQ.contentPerformAction})`);
    }
    if (procs.appeal === undefined || procs.appeal === null) {
      errors.push(`iso19135.governanceProcesses.appeal must state whether an appeal process is implemented (false when not) (${REQ.specSpecifyAppealAvailability})`);
    }
    const appealDeclared = procs.appeal !== undefined && procs.appeal !== null && procs.appeal !== false;
    if (appealDeclared && (!s.timeLimits || !POSITIVE(s.timeLimits.appealDays))) {
      errors.push(`iso19135.timeLimits.appealDays must be a positive number when the appeal process is implemented (${REQ.specDefineAppealTimeLimit})`);
    }
  }
  if (!s.timeLimits || !POSITIVE(s.timeLimits.approvalDays)) {
    errors.push(`iso19135.timeLimits.approvalDays must be a positive number (${REQ.specDefineApprovalTimeLimit})`);
  }
  const com = s.commitments;
  if (typeof com !== "object" || com === null) {
    errors.push(`iso19135.commitments must define the access, persistence and transparency commitments (${REQ.commitmentAccess})`);
  } else {
    if (!com.access) errors.push(`iso19135.commitments.access is required (${REQ.commitmentAccess})`);
    if (!com.persistence) errors.push(`iso19135.commitments.persistence is required (${REQ.commitmentPersistence})`);
    if (!com.transparency) errors.push(`iso19135.commitments.transparency is required (${REQ.commitmentTransparency})`);
  }
  if (!NON_EMPTY(s.identifierScheme) || typeof s.identifierScheme !== "string" || s.identifierScheme.trim() === "") {
    errors.push(`iso19135.identifierScheme must define the register identifier scheme (${REQ.specIdentifierScheme})`);
  }
  if (!NON_EMPTY(s.versioningScheme) || typeof s.versioningScheme !== "string" || s.versioningScheme.trim() === "") {
    errors.push(`iso19135.versioningScheme must define the register versioning scheme (${REQ.specVersioningScheme})`);
  }
  if (typeof s.proposerCriteria !== "string" || s.proposerCriteria.trim() === "") {
    errors.push(`iso19135.proposerCriteria must define the eligibility criteria for proposers (${REQ.specDefineProposerCriteria})`);
  }
  return errors.length === start;
}

export type Iso19135Conformance = {
  edition: string;
  declared: boolean;
  satisfied: string[];
  unsatisfied: string[];
};

/** Conformance view of a workflow spec against the tracked ISO 19135:2025
 *  requirements: which requirement IDs the spec satisfies and which it does
 *  not. A spec without an iso19135 section satisfies none. */
export function iso19135Conformance(spec: SpecShape | null | undefined): Iso19135Conformance {
  const declared = !!spec && spec.iso19135 !== undefined && spec.iso19135 !== null;
  const iso = (spec?.iso19135 ?? {}) as Iso19135Spec;
  const roles = spec?.rolesAndResponsibilities ?? {};
  const procs = (iso.governanceProcesses ?? {}) as Partial<Record<Iso19135GovernanceProcess, unknown>>;
  const limits = iso.timeLimits ?? {};
  const com = (iso.commitments ?? {}) as Partial<Record<Iso19135Commitment, unknown>>;

  const checks: Array<[string, boolean]> = [
    [REQ.roleRegisterOwner, "registerOwner" in roles],
    [REQ.roleRegisterManager, "registerManager" in roles],
    [REQ.roleControlBody, "controlBody" in roles],
    [REQ.roleProposer, "proposer" in roles],
    [REQ.roleSystemManager, "systemManager" in roles],
    [REQ.roleUser, "user" in roles],
    [REQ.specDefineProposalProcess, declared && procs.proposal !== undefined && procs.proposal !== null],
    [REQ.approvalCompleteByTimeLimit, declared && procs.approval !== undefined && procs.approval !== null],
    [REQ.contentPerformAction, declared && procs.contentManagement !== undefined && procs.contentManagement !== null],
    [REQ.specSpecifyAppealAvailability, declared && procs.appeal !== undefined && procs.appeal !== null],
    [REQ.specDefineAppealProcess, declared && procs.appeal !== undefined && procs.appeal !== null && procs.appeal !== false],
    [REQ.specDefineAppealTimeLimit, declared && procs.appeal !== false && procs.appeal !== undefined && procs.appeal !== null && POSITIVE(limits.appealDays)],
    [REQ.specDefineApprovalTimeLimit, declared && POSITIVE(limits.approvalDays)],
    [REQ.commitmentAccess, declared && !!com.access],
    [REQ.commitmentPersistence, declared && !!com.persistence],
    [REQ.commitmentTransparency, declared && !!com.transparency],
    [REQ.specIdentifierScheme, declared && typeof iso.identifierScheme === "string" && iso.identifierScheme.trim() !== ""],
    [REQ.specVersioningScheme, declared && typeof iso.versioningScheme === "string" && iso.versioningScheme.trim() !== ""],
    [REQ.specDefineProposerCriteria, declared && typeof iso.proposerCriteria === "string" && iso.proposerCriteria.trim() !== ""],
  ];
  return {
    edition: ISO19135_EDITION,
    declared,
    satisfied: checks.filter(([, ok]) => ok).map(([id]) => id),
    unsatisfied: checks.filter(([, ok]) => !ok).map(([id]) => id),
  };
}
