// ISO 19135:2025 governance procedures in the register workflow specification
// (#275): the iso19135 section validation (requirement-ID errors) and the
// conformance view on GET/PUT /v1/registers/{id}/workflow.
import { describe, expect, it } from "vitest";
import {
  ISO19135_COMMITMENTS,
  ISO19135_EDITION,
  ISO19135_GOVERNANCE_PROCESSES,
  ISO19135_ROLES,
  REQ,
  iso19135Conformance,
  validateIso19135Section,
} from "../src/iso19135.js";
import { validateWorkflowSpec, workflowEndpoint } from "../src/workflow.js";
import type { WorkflowSpec } from "../src/workflow.js";
import type { Env } from "../src/types.js";

const TOKEN = "admin-tok";
type Row = Record<string, unknown>;

class MemDb {
  registers = new Map<string, Row>();
  config = new Map<string, Row>();
  prepare(sql: string) { return new MemStmt(this, sql); }
}
class MemStmt {
  args: unknown[] = [];
  constructor(private db: MemDb, private sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first(): Promise<Row | null> {
    if (this.sql.startsWith("SELECT id FROM registers")) return this.db.registers.get(String(this.args[0])) ?? null;
    if (this.sql.startsWith("SELECT spec FROM workflow_config")) return this.db.config.get(String(this.args[0])) ?? null;
    return null;
  }
  async run(): Promise<{ success: true }> {
    if (this.sql.includes("INSERT INTO workflow_config")) {
      this.db.config.set(String(this.args[0]), { register: this.args[0], spec: this.args[1] });
    }
    return { success: true };
  }
}

const ROLES_OK = { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} };

const ISO_OK = {
  edition: "2025",
  governanceProcesses: {
    proposal: { steps: ["submit", "screen"] },
    approval: { steps: ["control-body-decision"] },
    appeal: false,
    contentManagement: { steps: ["perform-action"] },
  },
  timeLimits: { approvalDays: 30 },
  commitments: { access: true, persistence: true, transparency: true },
  identifierScheme: "https://example.org/id/{register}/{item}",
  versioningScheme: "major.minor",
  proposerCriteria: "registered organisations",
  publicationMethod: "git repository + static site",
};

function fullSpec(iso: unknown = ISO_OK): WorkflowSpec {
  return {
    rolesAndResponsibilities: { ...ROLES_OK },
    iso19135: iso as WorkflowSpec["iso19135"],
    "x-glossarist": {
      stateMachine: { stages: [{ id: "draft", transitions: ["accepted"] }, { id: "accepted", transitions: [] }] },
      identities: { controlBody: ["cb-alice"] },
    },
  };
}

function put(env: Env, body: unknown): Promise<Response> {
  return workflowEndpoint(
    new Request("https://x/v1/registers/vim-2012/workflow", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    }),
    env,
    new URL("https://x/v1/registers/vim-2012/workflow"),
  );
}

describe("ISO 19135:2025 vocabulary", () => {
  it("lists the six roles, six governance processes and three commitments", () => {
    expect(ISO19135_EDITION).toBe("2025");
    expect(ISO19135_ROLES.map((r) => r.role)).toEqual(["registerOwner", "registerManager", "controlBody", "proposer", "systemManager", "user"]);
    expect(ISO19135_GOVERNANCE_PROCESSES).toEqual(["establishment", "proposal", "approval", "appeal", "contentManagement", "decommission"]);
    expect(ISO19135_COMMITMENTS).toEqual(["access", "persistence", "transparency"]);
    expect(REQ.roleRegisterOwner).toBe("/req/roles/register-owner");
    expect(REQ.specDefineApprovalTimeLimit).toBe("/req/register-specification/define-approval-time-limit");
  });
});

describe("validateIso19135Section", () => {
  it("accepts a conformant register-specification section", () => {
    const errors: string[] = [];
    expect(validateIso19135Section(ISO_OK, errors)).toBe(true);
    expect(errors).toEqual([]);
  });

  it("requires the approval time limit and names its requirement ID", () => {
    const errors: string[] = [];
    const { timeLimits: _drop, ...noLimits } = ISO_OK;
    expect(validateIso19135Section(noLimits, errors)).toBe(false);
    expect(errors.join(" ")).toContain(REQ.specDefineApprovalTimeLimit);
  });

  it("requires the appeal availability and the appeal time limit when implemented", () => {
    const noAppeal: string[] = [];
    const { governanceProcesses: _g, ...rest } = ISO_OK;
    const withoutProcesses = { ...rest, governanceProcesses: { proposal: {}, approval: {}, contentManagement: {} } };
    expect(validateIso19135Section(withoutProcesses, noAppeal)).toBe(false);
    expect(noAppeal.join(" ")).toContain(REQ.specSpecifyAppealAvailability);

    const appealNoLimit: string[] = [];
    const appealOn = { ...ISO_OK, governanceProcesses: { ...ISO_OK.governanceProcesses, appeal: { steps: ["appeal-to-owner"] } } };
    expect(validateIso19135Section(appealOn, appealNoLimit)).toBe(false);
    expect(appealNoLimit.join(" ")).toContain(REQ.specDefineAppealTimeLimit);

    const appealOk: string[] = [];
    const appealWithLimit = { ...appealOn, timeLimits: { approvalDays: 30, appealDays: 20 } };
    expect(validateIso19135Section(appealWithLimit, appealOk)).toBe(true);
  });

  it("requires the mandatory processes, commitments and schemes with requirement IDs", () => {
    const errors: string[] = [];
    const bad = {
      edition: "2015",
      governanceProcesses: { proposal: {}, approval: {}, appeal: false },
      timeLimits: { approvalDays: 30 },
      commitments: { access: true },
    };
    expect(validateIso19135Section(bad, errors)).toBe(false);
    const text = errors.join(" ");
    expect(text).toContain("iso19135.edition");
    expect(text).toContain(REQ.contentPerformAction);
    expect(text).toContain(REQ.commitmentPersistence);
    expect(text).toContain(REQ.commitmentTransparency);
    expect(text).toContain(REQ.specIdentifierScheme);
    expect(text).toContain(REQ.specVersioningScheme);
    expect(text).toContain(REQ.specDefineProposerCriteria);
  });
});

describe("workflow spec with iso19135 section", () => {
  it("accepts a conformant ISO 19135:2025 spec and keeps FERIN specs valid", () => {
    const check = validateWorkflowSpec(fullSpec());
    expect(check.ok).toBe(true);
    const ferin: WorkflowSpec = {
      rolesAndResponsibilities: { ...ROLES_OK },
      "x-glossarist": {
        stateMachine: { stages: [{ id: "draft", transitions: ["accepted"] }, { id: "accepted", transitions: [] }] },
        identities: { controlBody: ["cb-alice"] },
      },
    };
    expect(validateWorkflowSpec(ferin).ok).toBe(true);
  });

  it("names the role requirement ID for a missing role", () => {
    const spec = fullSpec();
    delete (spec.rolesAndResponsibilities as Record<string, unknown>).registerManager;
    const check = validateWorkflowSpec(spec);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors.join(" ")).toContain(REQ.roleRegisterManager);
  });

  it("reports the conformance view honestly", () => {
    const satisfied = iso19135Conformance(fullSpec());
    expect(satisfied.declared).toBe(true);
    // ISO_OK declares the appeal process NOT implemented (appeal: false), so
    // the appeal-process requirements are honestly unsatisfied.
    expect(satisfied.unsatisfied).toEqual([REQ.specDefineAppealProcess, REQ.specDefineAppealTimeLimit]);
    expect(satisfied.satisfied).toEqual(expect.arrayContaining([
      REQ.roleRegisterOwner, REQ.specDefineProposalProcess, REQ.specDefineApprovalTimeLimit,
      REQ.commitmentAccess, REQ.specIdentifierScheme, REQ.specVersioningScheme, REQ.specDefineProposerCriteria,
    ]));

    const ferin = iso19135Conformance({
      rolesAndResponsibilities: { ...ROLES_OK },
      "x-glossarist": undefined,
    } as never);
    expect(ferin.declared).toBe(false);
    expect(ferin.satisfied).toEqual(expect.arrayContaining([REQ.roleRegisterOwner, REQ.roleControlBody]));
    expect(ferin.unsatisfied).toEqual(expect.arrayContaining([REQ.commitmentAccess, REQ.specDefineApprovalTimeLimit]));
  });
});

describe("workflow endpoint: ISO 19135:2025 conformance view", () => {
  function envWithDb(): Env {
    const db = new MemDb();
    db.registers.set("vim-2012", { id: "vim-2012" });
    return { DB: db as unknown as Env["DB"], ADMIN_TOKEN: TOKEN } as unknown as Env;
  }

  it("PUT validates the iso19135 section with requirement-ID errors (422)", async () => {
    const env = envWithDb();
    const bad = { ...ISO_OK, timeLimits: { approvalDays: 0 } };
    const res = await put(env, fullSpec(bad));
    expect(res.status).toBe(422);
    const body = await res.json() as { type: string; detail: string };
    expect(body.type).toMatch(/invalid_workflow_spec$/);
    expect(body.detail).toContain(REQ.specDefineApprovalTimeLimit);
  });

  it("PUT accepts the spec and GET reports the satisfied/unsatisfied requirement IDs", async () => {
    const env = envWithDb();
    const created = await put(env, fullSpec());
    expect(created.status).toBe(200);
    const putBody = await created.json() as { iso19135: { satisfied: string[]; unsatisfied: string[]; edition: string } };
    expect(putBody.iso19135.edition).toBe("2025");
    expect(putBody.iso19135.unsatisfied).toEqual([REQ.specDefineAppealProcess, REQ.specDefineAppealTimeLimit]);

    const got = await workflowEndpoint(
      new Request("https://x/v1/registers/vim-2012/workflow", { headers: { authorization: `Bearer ${TOKEN}` } }),
      env,
      new URL("https://x/v1/registers/vim-2012/workflow"),
    );
    expect(got.status).toBe(200);
    const body = await got.json() as { workflow: unknown; iso19135: { declared: boolean; satisfied: string[] } };
    expect(body.workflow).toBeTruthy();
    expect(body.iso19135.declared).toBe(true);
    expect(body.iso19135.satisfied).toContain(REQ.specDefineApprovalTimeLimit);
  });

  it("GET reports no ISO requirements satisfied for a FERIN-profile register", async () => {
    const env = envWithDb();
    const ferin: WorkflowSpec = {
      rolesAndResponsibilities: { ...ROLES_OK },
      "x-glossarist": {
        stateMachine: { stages: [{ id: "draft", transitions: ["accepted"] }, { id: "accepted", transitions: [] }] },
        identities: { controlBody: ["cb-alice"] },
      },
    };
    expect((await put(env, ferin)).status).toBe(200);
    const got = await workflowEndpoint(new Request("https://x/v1/registers/vim-2012/workflow"), env, new URL("https://x/v1/registers/vim-2012/workflow"));
    const body = await got.json() as { iso19135: { declared: boolean; unsatisfied: string[] } };
    expect(body.iso19135.declared).toBe(false);
    expect(body.iso19135.unsatisfied).toContain(REQ.specDefineApprovalTimeLimit);
  });
});
