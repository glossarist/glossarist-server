// The terminal-stage publish transition (the #107 follow-up): the PR
// merge fires when the transition targets a terminal stage and the
// proposal carries a PR — independent of stage naming. The bridge is
// mocked at the module boundary (the only network seam); the D1 surface
// is the same in-memory store pattern as test/oidc-auth.test.ts.
import { describe, expect, it, beforeEach, vi } from "vitest";
import { createProposal, transitionProposal } from "../src/proposals.js";
import { workflowEndpoint } from "../src/workflow.js";
import type { Env } from "../src/types.js";

vi.mock("../src/bridge.js", () => ({
  selectBridge: () => ({
    open: async () => ({ prUrl: "https://github.com/x/y/pull/1", prState: "open" }),
    merge: async () => ({ sha: "b491a84a3344555666777888999aaaabbbbcccc0" }),
  }),
}));

const TOKEN = "admin-tok";
const enc = new TextEncoder();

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
  async all(): Promise<{ results: Row[] }> { return { results: [] }; }
  async run(): Promise<{ success: true }> {
    const a = this.args;
    if (this.sql.includes("INSERT INTO workflow_config")) this.db.config.set(String(a[0]), { register: a[0], spec: a[1] });
    else if (this.sql.includes("INSERT INTO proposals")) this.db.proposals.set(String(a[0]), { id: a[0], register: a[1], state: "draft", title: a[2], pr_url: a[4], published_sha: null });
    else if (this.sql.startsWith("UPDATE proposals")) {
      const p = this.db.proposals.get(String(a[3]));
      if (p) { p.state = a[0]; p.updated_at = a[1]; if (a[2]) p.published_sha = a[2]; }
    } else if (this.sql.includes("INSERT INTO proposal_events")) {
      this.db.events.push({ proposal_id: a[0], seq: a[1], state: a[2], actor: a[3], at: a[4], note: a[5] });
    }
    return { success: true };
  }
}

function makeEnv(db: MemDb): Env {
  return {
    DB: db as unknown as Env["DB"],
    ADMIN_TOKEN: TOKEN,
    GH_TOKEN: "test-token",
    GH_REPOS: JSON.stringify({ "scratch-register": "x/y" }),
  } as unknown as Env;
}

const SPEC = {
  rolesAndResponsibilities: { registerOwner: {}, registerManager: {}, systemManager: {}, controlBody: {}, proposer: {}, user: {} },
  "x-glossarist": {
    stateMachine: { stages: [
      { id: "draft", transitions: ["submit", "withdraw"] },
      { id: "submit", transitions: ["accept", "reject", "withdraw"] },
      { id: "accept", transitions: [] },
      { id: "reject", transitions: [] },
      { id: "withdraw", transitions: [] },
    ] },
    identities: { registerOwner: ["owner-sub"], controlBody: ["cb-alice"], proposer: ["prop-carol"] },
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
  db.registers.set("scratch-register", { id: "scratch-register" });
  const env = makeEnv(db);
  const wf = await workflowEndpoint(
    new Request("https://x/v1/registers/scratch-register/workflow", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ rolesAndResponsibilities: SPEC.rolesAndResponsibilities, "x-glossarist": SPEC["x-glossarist"] }),
    }),
    env,
    new URL("https://x/v1/registers/scratch-register/workflow"),
  );
  if (wf.status !== 200) throw new Error(`workflow PUT failed: ${wf.status} ${await wf.clone().text()}`);
  await createProposal(jsonReq({ register: "scratch-register", title: "t", changes: [{ op: "update" }] }, TOKEN), env);
  return { env, db };
}

describe("terminal-stage publish transition", () => {
  let env: Env;
  let db: MemDb;
  beforeEach(async () => {
    ({ env, db } = await seeded());
  });

  it("merges the PR when the transition targets the terminal stage (verb-named config)", async () => {
    const created = await createProposal(jsonReq({ register: "scratch-register", title: "t", changes: [{ op: "update" }] }, TOKEN), env);
    if (created.status !== 201) throw new Error(`create failed: ${created.status} ${await created.clone().text()}`);
    const j = await created.json() as { id: string }; const pid = j.id;
    await transitionProposal(jsonReq({}, TOKEN), env, new URL(`https://x/v1/proposals/${pid}/submit`));
    const res = await transitionProposal(jsonReq({}, TOKEN), env, new URL(`https://x/v1/proposals/${pid}/accept`));
    expect(res.status).toBe(200);
    const body = await res.json() as { state: string };
    expect(body.state).toBe("accept");
    expect(db.proposals.get(pid)?.published_sha).toBe("b491a84a3344555666777888999aaaabbbbcccc0");
    expect(db.events.some((e) => String(e.note ?? "").includes("PR merged"))).toBe(true);
  });

  it("never merges on a non-terminal transition", async () => {
    const created = await createProposal(jsonReq({ register: "scratch-register", title: "t", changes: [{ op: "update" }] }, TOKEN), env);
    if (created.status !== 201) throw new Error(`create failed: ${created.status} ${await created.clone().text()}`);
    const j = await created.json() as { id: string }; const pid = j.id;
    const res = await transitionProposal(jsonReq({}, TOKEN), env, new URL(`https://x/v1/proposals/${pid}/submit`));
    expect(res.status).toBe(200);
    expect(db.proposals.get(pid)?.published_sha).toBeNull();
  });

  it("advances without publishing when the proposal carries no PR", async () => {
    db.proposals.set("p2", { id: "p2", register: "scratch-register", state: "submit", title: "t", pr_url: null });
    const res = await transitionProposal(jsonReq({}, TOKEN), env, new URL("https://x/v1/proposals/p2/accept"));
    expect(res.status).toBe(200);
    expect(db.proposals.get("p2")?.published_sha).toBeUndefined();
  });

  it("refuses an illegal transition from a terminal stage", async () => {
    db.proposals.set("p3", { id: "p3", register: "scratch-register", state: "accept", title: "t", pr_url: "https://github.com/x/y/pull/9" });
    const res = await transitionProposal(jsonReq({}, TOKEN), env, new URL("https://x/v1/proposals/p3/submit"));
    expect(res.status).toBe(409);
  });
});
