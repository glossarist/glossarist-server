// Paneron proposal-register state machine (paneron/registry-kit,
// paneron/ruby-paneron-register) — the canonical proposal vocabulary shared
// by Paneron-based registers, aligned with the ISO 19135:2025 proposal,
// approval and appeal procedures. A register opts in with the workflow
// config standard: x-glossarist.stateMachine.standard = "paneron".
//
// Source: registry-kit/src/proposals/types.ts (State, ChangeProposalType,
// AmendmentType), src/proposals/TransitionOptions.tsx (TRANSITIONS),
// src/types/item.ts (ITEM_STATUSES), src/types/stakeholder.ts
// (StakeholderRole); ruby-paneron-register lib/paneron/register/
// proposal_states.rb and item_statuses.rb.
//
// This module is the single machine definition for the Paneron standard;
// the FERIN-profile x-glossarist.stateMachine.stages declaration stays for
// registers that declare their own stages.
import type { Role } from "./workflow.js";

export const PANERON_PROPOSAL_STATES = [
  "draft",
  "proposed",
  "pending-control-body-review",
  "returned-for-clarification",
  "accepted",
  "rejected",
  "rejection-appealed-to-owner",
  "withdrawn",
  "accepted-on-appeal",
  "rejection-upheld-on-appeal",
  "appeal-withdrawn",
] as const;
export type PaneronProposalState = (typeof PANERON_PROPOSAL_STATES)[number];

export const PANERON_PROPOSAL_TYPES = ["addition", "clarification", "amendment"] as const;
export type PaneronProposalType = (typeof PANERON_PROPOSAL_TYPES)[number];

export const PANERON_AMENDMENT_TYPES = ["supersession", "retirement", "invalidation"] as const;
export type PaneronAmendmentType = (typeof PANERON_AMENDMENT_TYPES)[number];

export const PANERON_ITEM_STATUSES = ["submitted", "valid", "superseded", "retired", "invalid"] as const;
export type PaneronItemStatus = (typeof PANERON_ITEM_STATUSES)[number];

export const PANERON_STAKEHOLDER_ROLES = ["owner", "control-body", "control-body-reviewer", "manager", "submitter"] as const;
export type PaneronStakeholderRole = (typeof PANERON_STAKEHOLDER_ROLES)[number];

/** Paneron stakeholder role → the glossarist workflow roles that hold it. */
export const PANERON_ROLE_TO_WORKFLOW_ROLES: Record<PaneronStakeholderRole, readonly Role[]> = {
  owner: ["registerOwner"],
  manager: ["registerManager", "systemManager"],
  "control-body": ["controlBody"],
  "control-body-reviewer": ["controlBody"],
  submitter: ["proposer"],
};

export type PaneronTransitionInput =
  | "justification"
  | "registerManagerNotes"
  | "controlBodyDecisionEvent"
  | "appealReason"
  | "registerOwnerNotes";

export type PaneronTransition = {
  from: PaneronProposalState;
  to: PaneronProposalState;
  /** Transition title (registry-kit TransitionConfig.title). */
  title: string;
  /** Stakeholder roles allowed to perform the transition. */
  by: readonly PaneronStakeholderRole[];
  /** Input field carried by the transition. */
  input?: PaneronTransitionInput;
  /** True when the input is mandatory (registry-kit requires the field). */
  inputRequired?: boolean;
};

// The 15 transitions of registry-kit TransitionOptions.tsx TRANSITIONS.
export const PANERON_TRANSITIONS: readonly PaneronTransition[] = [
  { from: "draft", to: "proposed", title: "Propose", by: ["submitter"], input: "justification", inputRequired: true },
  { from: "draft", to: "withdrawn", title: "Withdraw", by: ["submitter"] },
  { from: "proposed", to: "pending-control-body-review", title: "Submit for control body review", by: ["owner", "manager"], input: "registerManagerNotes", inputRequired: true },
  { from: "proposed", to: "returned-for-clarification", title: "Return for clarification", by: ["owner", "manager"], input: "registerManagerNotes", inputRequired: true },
  { from: "proposed", to: "withdrawn", title: "Withdraw", by: ["submitter"] },
  { from: "pending-control-body-review", to: "returned-for-clarification", title: "Return for clarification", by: ["owner", "control-body"], input: "controlBodyDecisionEvent", inputRequired: true },
  { from: "pending-control-body-review", to: "accepted", title: "Accept", by: ["owner", "control-body"], input: "controlBodyDecisionEvent", inputRequired: true },
  { from: "pending-control-body-review", to: "rejected", title: "Reject", by: ["owner", "control-body"], input: "controlBodyDecisionEvent", inputRequired: true },
  { from: "pending-control-body-review", to: "withdrawn", title: "Withdraw", by: ["submitter"] },
  { from: "returned-for-clarification", to: "proposed", title: "Propose", by: ["submitter"], input: "justification", inputRequired: true },
  { from: "returned-for-clarification", to: "withdrawn", title: "Withdraw", by: ["submitter"] },
  { from: "rejected", to: "rejection-appealed-to-owner", title: "Appeal", by: ["submitter"], input: "appealReason", inputRequired: true },
  { from: "rejection-appealed-to-owner", to: "appeal-withdrawn", title: "Withdraw appeal", by: ["submitter"] },
  { from: "rejection-appealed-to-owner", to: "accepted-on-appeal", title: "Accept on appeal", by: ["owner"], input: "registerOwnerNotes", inputRequired: true },
  { from: "rejection-appealed-to-owner", to: "rejection-upheld-on-appeal", title: "Uphold rejection", by: ["owner"], input: "registerOwnerNotes", inputRequired: true },
];

/** The states whose acceptance publishes the proposal (PR merge = publish). */
export const PANERON_PUBLISH_STATES: readonly PaneronProposalState[] = ["accepted", "accepted-on-appeal"];

/** States with no outbound transition (registry-kit isFinalState). */
export const PANERON_STATES_WITH_NO_OUTBOUND: readonly PaneronProposalState[] =
  PANERON_PROPOSAL_STATES.filter((s) => PANERON_TRANSITIONS.filter((t) => t.from === s).length === 0);

export const PANERON_TERMINAL_STATES: readonly PaneronProposalState[] = PANERON_STATES_WITH_NO_OUTBOUND;

export function isPaneronState(value: unknown): value is PaneronProposalState {
  return typeof value === "string" && (PANERON_PROPOSAL_STATES as readonly string[]).includes(value);
}

export function isPaneronProposalType(value: unknown): value is PaneronProposalType {
  return typeof value === "string" && (PANERON_PROPOSAL_TYPES as readonly string[]).includes(value);
}

export function isPaneronAmendmentType(value: unknown): value is PaneronAmendmentType {
  return typeof value === "string" && (PANERON_AMENDMENT_TYPES as readonly string[]).includes(value);
}

export function isPaneronItemStatus(value: unknown): value is PaneronItemStatus {
  return typeof value === "string" && (PANERON_ITEM_STATUSES as readonly string[]).includes(value);
}

/** Transitions legal from +state+. */
export function paneronTransitionsFrom(state: string): PaneronTransition[] {
  return PANERON_TRANSITIONS.filter((t) => t.from === state);
}

/** The transition +from+ → +to+, when the machine defines it. */
export function findPaneronTransition(from: string, to: string): PaneronTransition | undefined {
  return PANERON_TRANSITIONS.find((t) => t.from === from && t.to === to);
}

/** Workflow roles allowed to perform +transition+. */
export function paneronWorkflowRoles(transition: PaneronTransition): Role[] {
  const roles = new Set<Role>();
  for (const r of transition.by) for (const w of PANERON_ROLE_TO_WORKFLOW_ROLES[r]) roles.add(w);
  return [...roles];
}

/** The state machine in the x-glossarist.stateMachine.stages shape. */
export function paneronStages(): { id: PaneronProposalState; transitions: PaneronProposalState[] }[] {
  return PANERON_PROPOSAL_STATES.map((id) => ({
    id,
    transitions: paneronTransitionsFrom(id).map((t) => t.to),
  }));
}
