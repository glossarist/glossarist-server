// Paneron proposal-register state machine (#276): the canonical Paneron
// states/transitions/proposal types/item statuses (paneron/registry-kit,
// paneron/ruby-paneron-register), the "paneron" workflow-config standard and
// the /v1/proposals lifecycle driven by that machine.
import { describe, expect, it, beforeEach, vi } from "vitest";
import { createProposal, transitionProposal, getProposal } from "../src/proposals.js";
import { validateWorkflowSpec, workflowEndpoint, isPaneronStandard } from "../src/workflow.js";
import type { WorkflowSpec } from "../src/workflow.js";
import {
  PANERON_AMENDMENT_TYPES,
  PANERON_ITEM_STATUSES,
  PANERON_PROPOSAL_STATES,
  PANERON_PROPOSAL_TYPES,
  PANERON_PUBLISH_STATES,
  PANERON_STATES_WITH_NO_OUTBOUND,
  PANERON_TERMINAL_STATES,
  PANERON_TRANSITIONS,
  findPaneronTransition,
  isPaneronItemStatus,
  paneronStages,
  paneronTransitionsFrom,
  paneronWorkflowRoles,
} from "../src/paneron.js";
import type { Env } from "../src/types.js";

vi.mock("../src/bridge.js", () => ({
  selectBridge: () => ({
    open: async () => ({ prUrl: "https://github.com/x/y/pull/7", prState: "open" }),
    merge: async () => ({ sha: "b491a84a3344555666777888999aaaabbbbcccc0" }),
  }),
}));

const TOKEN = "admin-tok";
type Row = Record<string, unknown>;

class MemDb {
  registers = new Map<string, Row>();
  config = new Map<string, Row>();
  proposals = new Map<string, Row>();
  events: Row[] = [];
  prepare(sql: string) { return new MemStmt(this, sql); }
}

class MemStmt {
  args: unknown[] = [];
  constructor(private db: MemDb, private sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first(): Promise<Row | null> {
    const a = this.args;
    if (this.sql.startsWith("SELECT id FROM registers")) return this.db.registers.get(String(a[0])) ?? null;
    if (this.sql.startsWith("SELECT spec FROM workflow_config")) return this.db.config.get(String(a[0])) ?? null;
    if (this.sql.includes("MAX(seq)")) {
      const seqs = this.db.events.filter((e) => e.proposal_id === String(a[0])).map((e) => Number(e.seq));
      return { s: seqs.length ? Math.max(...seqs) : null };
    }
    if (this.sql.startsWith("SELECT * FROM proposals")) return this.db.proposals.get(String(a[0])) ?? null;
    throw new Error(`MemDb: unexpected first(): ${this.sql}`);
  }
  async all(): Promise<{ results: Row[] }> {
    if (this.sql.includes("ORDER BY seq")) {
      return { results: this.db.events.filter((e) => e.proposal_id === String(this.args[0])).sort((x, y) => Number(x.seq) - Number(y.seq)) };
    }
    return { results: [] };
  }
  async run(): Promise<{ success: true }> {
    const a = this.args;
    if (this.sql.includes("INSERT INTO workflow_config")) {
      this.db.config.set(String(a[0]), { register: a[0], spec: a[1], updated_by: a[2], updated_at: a[3] });
    } else if (this.sql.includes("INSERT INTO proposals")) {
      this.db.proposals.set(String(a[0]), {
        id: a[0], register: a[1], state: "draft", title: a[2], payload: a[3], pr_url: a[4], pr_state: a[5],
        created_by: a[6], created_at: a[7], updated_at: a[8], published_sha: null,
      });
    } else if (this.sql.includes("INSERT INTO proposal_events")) {
      this.db.events.push({ proposal_id: a[0], seq: a[1], state: a[2], actor: a[3], at: a[4], note: a[5] });
    } else if (this.sql.startsWith("UPDATE proposals") && this.sql.includes("payload = ?")) {
      const p = this.db.proposals.get(String(a[4]));
      if (p) { p.state = a[0]; p.updated_at = a[1]; p.payload = a[2]; if (a[3]) p.published_sha = a[3]; }
    } else if (this.sql.startsWith("UPDATE proposals")) {
      const p = this.db.proposals.get(String(a[3]));
      if (p) { p.state = a[0]; p.updated_at = a[1]; if (a[2]) p.published_sha = a[2]; }
    } else {
      throw new Error(`MemDb: unexpected run(): ${this.sql}`);
    }
    return { success: true };
  }
}

function makeEnv(db: MemDb): Env {
  return {
    DB: db as unknown as Env["DB"],
    ADMIN_TOKEN: TOKEN,
    GH_TOKEN: "test-token",
    GH_REPOS: JSON.stringify({ "vim-2012": "x/y" }),
  } as unknown as Env;
}

const PANERON_SPEC: WorkflowSpec = {
  rolesAndResponsibilities: { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} },
  "x-glossarist": {
    stateMachine: { standard: "paneron" },
    identities: { registerOwner: ["owner-sub"], registerManager: ["mgr-sub"], controlBody: ["cb-alice"], proposer: ["prop-carol"] },
  },
};

function jsonReq(body: unknown, token?: string): Request {
  return new Request("https://x/", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function seeded(): Promise<{ env: Env; db: MemDb }> {
  const db = new MemDb();
  db.registers.set("vim-2012", { id: "vim-2012" });
  const env = makeEnv(db);
  const wf = await workflowEndpoint(
    new Request("https://x/v1/registers/vim-2012/workflow", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(PANERON_SPEC),
    }),
    env,
    new URL("https://x/v1/registers/vim-2012/workflow"),
  );
  if (wf.status !== 200) throw new Error(`workflow PUT failed: ${wf.status} ${await wf.clone().text()}`);
  return { env, db };
}

async function newProposal(env: Env, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await createProposal(jsonReq({ register: "vim-2012", title: "t", changes: [{ op: "update" }], ...extra }, TOKEN), env);
  if (res.status !== 201) throw new Error(`create failed: ${res.status} ${await res.clone().text()}`);
  return (await res.json() as { id: string }).id;
}

function post(env: Env, id: string, transition: string, body: unknown = {}): Promise<Response> {
  return transitionProposal(jsonReq(body, TOKEN), env, new URL(`https://x/v1/proposals/${id}/${transition}`));
}

describe("Paneron machine data (registry-kit mirror)", () => {
  it("has the 11 proposal states, 15 transitions, proposal/amendment types and item statuses", () => {
    expect(PANERON_PROPOSAL_STATES).toHaveLength(11);
    expect(PANERON_PROPOSAL_STATES).toEqual([
      "draft", "proposed", "pending-control-body-review", "returned-for-clarification",
      "accepted", "rejected", "rejection-appealed-to-owner", "withdrawn",
      "accepted-on-appeal", "rejection-upheld-on-appeal", "appeal-withdrawn",
    ]);
    expect(PANERON_TRANSITIONS).toHaveLength(15);
    expect(PANERON_PROPOSAL_TYPES).toEqual(["addition", "clarification", "amendment"]);
    expect(PANERON_AMENDMENT_TYPES).toEqual(["supersession", "retirement", "invalidation"]);
    expect(PANERON_ITEM_STATUSES).toEqual(["submitted", "valid", "superseded", "retired", "invalid"]);
    expect(isPaneronItemStatus("valid")).toBe(true);
    expect(isPaneronItemStatus("current")).toBe(false);
  });

  it("keeps every transition endpoint inside the state set and derives stages consistently", () => {
    const states = new Set<string>(PANERON_PROPOSAL_STATES);
    for (const t of PANERON_TRANSITIONS) {
      expect(states.has(t.from)).toBe(true);
      expect(states.has(t.to)).toBe(true);
    }
    const stages = paneronStages();
    expect(stages).toHaveLength(PANERON_PROPOSAL_STATES.length);
    for (const s of stages) {
      for (const target of s.transitions) expect(states.has(target)).toBe(true);
    }
    expect([...PANERON_TERMINAL_STATES].sort()).toEqual([...PANERON_STATES_WITH_NO_OUTBOUND].sort());
    expect(PANERON_PUBLISH_STATES).toEqual(["accepted", "accepted-on-appeal"]);
  });

  it("encodes the transition roles and inputs", () => {
    expect(findPaneronTransition("draft", "proposed")).toMatchObject({ by: ["submitter"], input: "justification", inputRequired: true });
    expect(findPaneronTransition("pending-control-body-review", "accepted")).toMatchObject({ by: ["owner", "control-body"], input: "controlBodyDecisionEvent" });
    expect(findPaneronTransition("rejected", "rejection-appealed-to-owner")).toMatchObject({ by: ["submitter"], input: "appealReason", inputRequired: true });
    expect(findPaneronTransition("rejection-appealed-to-owner", "accepted-on-appeal")).toMatchObject({ by: ["owner"], input: "registerOwnerNotes", inputRequired: true });
    expect(findPaneronTransition("proposed", "accepted")).toBeUndefined();
    expect(paneronTransitionsFrom("accepted")).toEqual([]);
  });

  it("maps Paneron stakeholder roles onto the workflow roles", () => {
    expect(paneronWorkflowRoles(findPaneronTransition("draft", "proposed")!)).toEqual(["proposer"]);
    expect(paneronWorkflowRoles(findPaneronTransition("proposed", "pending-control-body-review")!)).toEqual(["registerOwner", "registerManager", "systemManager"]);
    expect(paneronWorkflowRoles(findPaneronTransition("pending-control-body-review", "accepted")!)).toEqual(["registerOwner", "controlBody"]);
  });
});

describe("workflow spec: paneron standard", () => {
  it("accepts a paneron spec without stages and recognises it", () => {
    const check = validateWorkflowSpec(PANERON_SPEC);
    expect(check.ok).toBe(true);
    expect(isPaneronStandard(PANERON_SPEC)).toBe(true);
  });

  it("accepts a paneron spec that restates the transition graph exactly", () => {
    const check = validateWorkflowSpec({
      ...PANERON_SPEC,
      "x-glossarist": { ...PANERON_SPEC["x-glossarist"], stateMachine: { standard: "paneron", stages: paneronStages() } },
    });
    expect(check.ok).toBe(true);
  });

  it("rejects tampered paneron stages and unknown standards", () => {
    const tampered = validateWorkflowSpec({
      ...PANERON_SPEC,
      "x-glossarist": { ...PANERON_SPEC["x-glossarist"], stateMachine: { standard: "paneron", stages: [{ id: "draft", transitions: ["accepted"] }] } },
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.errors.join(" ")).toMatch(/paneron standard/);
    const unknown = validateWorkflowSpec({
      ...PANERON_SPEC,
      "x-glossarist": { ...PANERON_SPEC["x-glossarist"], stateMachine: { standard: "klingon" } },
    });
    expect(unknown.ok).toBe(false);
  });
});

describe("Paneron-standard proposal lifecycle", () => {
  let env: Env;
  let db: MemDb;
  beforeEach(async () => { ({ env, db } = await seeded()); });

  it("walks draft → proposed → pending-control-body-review → rejected → appeal → accepted-on-appeal", async () => {
    const id = await newProposal(env);

    // draft → proposed needs a justification
    const noJust = await post(env, id, "proposed", {});
    expect(noJust.status).toBe(422);
    expect((await noJust.json() as { type: string }).type).toMatch(/input_required$/);
    expect((await post(env, id, "proposed", { justification: "align wording" })).status).toBe(200);

    // proposed → pending-control-body-review needs register manager notes
    expect((await post(env, id, "pending-control-body-review", {})).status).toBe(422);
    expect((await post(env, id, "pending-control-body-review", { registerManagerNotes: "eligible" })).status).toBe(200);

    // control body rejects
    expect((await post(env, id, "rejected", { controlBodyDecisionEvent: "CB 2027-01 decision 12" })).status).toBe(200);

    // rejected → appeal (appealReason required)
    expect((await post(env, id, "rejection-appealed-to-owner", {})).status).toBe(422);
    expect((await post(env, id, "rejection-appealed-to-owner", { appealReason: "new evidence" })).status).toBe(200);

    // register owner accepts on appeal — publishes via the bridge
    expect((await post(env, id, "accepted-on-appeal", {})).status).toBe(422);
    const accepted = await post(env, id, "accepted-on-appeal", { registerOwnerNotes: "appeal upheld" });
    expect(accepted.status).toBe(200);
    expect((await accepted.json() as { state: string }).state).toBe("accepted-on-appeal");
    expect(db.proposals.get(id)?.published_sha).toBe("b491a84a3344555666777888999aaaabbbbcccc0");

    const detail = await getProposal(jsonReq({}), env, new URL(`https://x/v1/proposals/${id}`));
    const body = await detail.json() as Record<string, unknown>;
    expect(body.state).toBe("accepted-on-appeal");
    expect(body.notes).toMatchObject({
      registerManagerNotes: "eligible",
      controlBodyDecisionEvent: "CB 2027-01 decision 12",
      appealReason: "new evidence",
      registerOwnerNotes: "appeal upheld",
    });
    const events = body.events as Array<{ state: string; note?: string }>;
    expect(events.map((e) => e.state)).toEqual([
      "draft", "proposed", "pending-control-body-review", "rejected", "rejection-appealed-to-owner", "accepted-on-appeal",
    ]);
  });

  it("reports proposal type, Paneron fields and available transitions", async () => {
    const id = await newProposal(env, { type: "amendment", amendmentType: "supersession", supersedingItemIds: ["item-2"] });
    const detail = await getProposal(jsonReq({}), env, new URL(`https://x/v1/proposals/${id}`));
    const body = await detail.json() as Record<string, unknown>;
    expect(body.proposal_type).toBe("amendment");
    expect(body.amendment_type).toBe("supersession");
    expect(body.superseding_item_ids).toEqual(["item-2"]);
    const available = body.available_transitions as Array<{ to: string; by: string[]; input?: string }>;
    expect(available.map((t) => t.to)).toEqual(["proposed", "withdrawn"]);
    expect(available[0]).toMatchObject({ by: ["submitter"], input: "justification", input_required: true });
  });

  it("refuses invalid transitions with the allowed targets", async () => {
    const id = await newProposal(env);
    const bad = await post(env, id, "accepted", {});
    expect(bad.status).toBe(409);
    const body = await bad.json() as { type: string; detail?: string };
    expect(body.type).toMatch(/invalid_transition$/);
    expect(body.detail).toContain("proposed");
  });

  it("validates Paneron proposal types and amendment types", async () => {
    const badType = await createProposal(jsonReq({ register: "vim-2012", title: "t", changes: [{ op: "update" }], type: "klingon" }, TOKEN), env);
    expect(badType.status).toBe(400);
    const missingAmendment = await createProposal(jsonReq({ register: "vim-2012", title: "t", changes: [{ op: "update" }], type: "amendment" }, TOKEN), env);
    expect(missingAmendment.status).toBe(400);
    const missingSuperseding = await createProposal(jsonReq({ register: "vim-2012", title: "t", changes: [{ op: "update" }], type: "amendment", amendmentType: "supersession" }, TOKEN), env);
    expect(missingSuperseding.status).toBe(400);
    const retirement = await createProposal(jsonReq({ register: "vim-2012", title: "t", changes: [{ op: "update" }], type: "amendment", amendmentType: "retirement" }, TOKEN), env);
    expect(retirement.status).toBe(201);
  });
});
