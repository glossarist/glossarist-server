// ISO 19135:2025 register content vocabularies (#277 first increment):
// concept version status dimensions, relation-type enumerations, the clause 09
// action list, and the action field on Paneron-standard proposals.
import { describe, expect, it, vi } from "vitest";
import {
  ISO19135_ACTIONS,
  ISO19135_CONCEPT_VERSION_STATUS,
  ISO19135_RELATION_TYPES,
  isIso19135Action,
  validateConceptVersionStatus,
} from "../src/iso19135.js";
import { createProposal, getProposal } from "../src/proposals.js";
import { workflowEndpoint } from "../src/workflow.js";
import type { WorkflowSpec } from "../src/workflow.js";
import type { Env } from "../src/types.js";

vi.mock("../src/bridge.js", () => ({
  selectBridge: () => ({
    open: async () => ({ prUrl: "https://github.com/x/y/pull/9", prState: "open" }),
    merge: async () => ({ sha: "abc" }),
  }),
}));

const TOKEN = "admin-tok";
type Row = Record<string, unknown>;

class MemDb {
  registers = new Map<string, Row>([["vim-2012", { id: "vim-2012" }]]);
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
    if (this.sql.includes("MAX(seq)")) return { s: null };
    if (this.sql.startsWith("SELECT * FROM proposals")) return this.db.proposals.get(String(a[0])) ?? null;
    return null;
  }
  async all(): Promise<{ results: Row[] }> { return { results: [] }; }
  async run(): Promise<{ success: true }> {
    const a = this.args;
    if (this.sql.includes("INSERT INTO workflow_config")) this.db.config.set(String(a[0]), { register: a[0], spec: a[1] });
    else if (this.sql.includes("INSERT INTO proposals")) this.db.proposals.set(String(a[0]), { id: a[0], register: a[1], state: "draft", title: a[2], payload: a[3], pr_url: a[4], published_sha: null });
    else if (this.sql.includes("INSERT INTO proposal_events")) this.db.events.push({ proposal_id: a[0], seq: a[1], state: a[2] });
    return { success: true };
  }
}

const SPEC: WorkflowSpec = {
  rolesAndResponsibilities: { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} },
  "x-glossarist": {
    stateMachine: { standard: "paneron" },
    identities: { controlBody: ["cb-alice"], proposer: ["prop-carol"] },
  },
};

async function seeded(): Promise<Env> {
  const db = new MemDb();
  const env = { DB: db as unknown as Env["DB"], ADMIN_TOKEN: TOKEN } as unknown as Env;
  const wf = await workflowEndpoint(
    new Request("https://x/v1/registers/vim-2012/workflow", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(SPEC),
    }),
    env,
    new URL("https://x/v1/registers/vim-2012/workflow"),
  );
  if (wf.status !== 200) throw new Error(`workflow PUT failed: ${wf.status}`);
  return env;
}

function jsonReq(body: unknown): Request {
  return new Request("https://x/", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

describe("ISO 19135:2025 content vocabularies", () => {
  it("lists the four concept version status dimensions", () => {
    expect(ISO19135_CONCEPT_VERSION_STATUS).toEqual({
      validity: ["valid", "invalid"],
      publication: ["current", "retired"],
      redaction: ["redacted", "not-redacted"],
      deletion: ["deleted", "not-deleted"],
    });
  });

  it("validates concept version status assignments with temporal applicability", () => {
    const good: string[] = [];
    expect(validateConceptVersionStatus(
      { validity: "valid", publication: "current", redaction: "not-redacted", deletion: "not-deleted", validFrom: "2026-01-01", validTo: "2027-01-01" },
      good,
    )).toBe(true);
    expect(good).toEqual([]);

    const bad: string[] = [];
    expect(validateConceptVersionStatus({ validity: "retired", publication: "current" }, bad)).toBe(false);
    expect(bad.join(" ")).toContain("concept version status.validity must be one of valid, invalid");
    const notObj: string[] = [];
    expect(validateConceptVersionStatus("valid", notObj)).toBe(false);
  });

  it("exposes the four relation-type enumerations", () => {
    expect(ISO19135_RELATION_TYPES.concept).toEqual(["has-concept", "has-realisation", "has-part", "inherits", "instance-of", "superseded-by"]);
    expect(ISO19135_RELATION_TYPES.conceptToConceptVersion).toEqual(["current-version", "has-version"]);
    expect(ISO19135_RELATION_TYPES.conceptVersion).toEqual(["current-version", "has-version", "inherits", "instance-of", "superseded-by"]);
    expect(ISO19135_RELATION_TYPES.registerItemClass).toEqual(["inherits", "has-part"]);
  });

  it("exposes the clause 09 action vocabulary", () => {
    expect(ISO19135_ACTIONS).toEqual(expect.arrayContaining([
      "add-concept", "add-concept-version", "invalidate-concept-version", "unpublish-concept-version",
      "concept-supersession", "concept-version-supersession", "substantive-change", "clarification-change",
      "correctional-change", "redaction", "delete-concept", "delete-concept-version",
      "add-concept-definition", "add-concept-definition-version", "migrate-concept-realisation",
      "add-concept-realisation", "incorporate-concept", "compose-concept", "inherit-concept",
    ]));
    expect(isIso19135Action("clarification-change")).toBe(true);
    expect(isIso19135Action("klingon")).toBe(false);
  });
});

describe("proposal action field (ISO 19135:2025 clause 09)", () => {
  it("stores and exposes a validated action on a Paneron-standard proposal", async () => {
    const env = await seeded();
    const res = await createProposal(jsonReq({
      register: "vim-2012", title: "clarify 3.1", changes: [{ op: "update" }], type: "clarification", action: "clarification-change",
    }), env);
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    const detail = await getProposal(jsonReq({}), env, new URL(`https://x/v1/proposals/${id}`));
    const body = await detail.json() as Record<string, unknown>;
    expect(body.action).toBe("clarification-change");
  });

  it("refuses an action outside the ISO 19135:2025 action list", async () => {
    const env = await seeded();
    const res = await createProposal(jsonReq({
      register: "vim-2012", title: "t", changes: [{ op: "update" }], action: "klingon",
    }), env);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("add-concept");
  });
});
