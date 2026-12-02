// search_concepts over the MCP surface (tools/call) against REAL SQLite.
//
// The production bug: D1Backend.searchConcepts selected unqualified
// `register`/`uuid` over `designations JOIN concepts` — both tables carry
// both columns, so D1 (SQLite) rejects the statement with
// "ambiguous column name: register". The tool shipped broken and stayed
// broken because every existing test either pattern-matched SQL strings
// (which cannot see column ambiguity) or asserted only initialize/tools-list.
//
// So this suite runs the actual SQL the handler prepares, through a real
// SQLite engine (node:sqlite — the same engine family D1 embeds), shaped as
// the D1 binding (`prepare().bind().all()/.first()`), and drives the full
// JSON-RPC path via mcpEndpoint. No doubles: the store is real, the SQL is
// the shipped text.
import { describe, expect, it, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mcpEndpoint } from "../src/mcp.js";
import type { Env } from "../src/types.js";

/** D1-shaped adapter over a real in-process SQLite database. */
class SqliteD1 {
  private db = new DatabaseSync(":memory:");

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const run = async (...args: unknown[]) => {
      const rows = stmt.all(...(args as never[])) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    return {
      bind: (...args: unknown[]) => ({
        all: async () => ({ results: (await run(...args)).results }),
        first: async () => (await run(...args)).first,
      }),
      all: async () => ({ results: stmt.all() as Record<string, unknown>[] }),
      first: async () => (stmt.all() as Record<string, unknown>[])[0] ?? null,
    };
  }
}

// The exact tables from schema.sql that searchConcepts joins — both carry
// register and uuid, which is the ambiguity the fix qualifies away.
const SCHEMA = `
CREATE TABLE concepts(register TEXT, uuid TEXT, identifier TEXT, status TEXT, title_eng TEXT, PRIMARY KEY(register, uuid));
CREATE TABLE designations(register TEXT, uuid TEXT, lang TEXT, designation TEXT, normative_status TEXT);
`;

// si-units and vim-2012 both hold a concept uuid "ampere" — cross-register
// uuid collision is deliberate: a mis-qualified join would mix the rows.
const SEED = `
INSERT INTO concepts VALUES
  ('si-units', 'ampere', 'ampere', 'valid', 'ampere'),
  ('si-units', 'volt',   'volt',   'valid', 'volt'),
  ('vim-2012', 'ampere', 'ampere', 'valid', 'ampere (VIM)'),
  ('cie-2020', '17-27-044', 'arc lamp', 'valid', 'arc lamp');
INSERT INTO designations VALUES
  ('si-units', 'ampere', 'eng', 'ampere', 'normative'),
  ('si-units', 'ampere', 'fra', 'ampère', 'normative'),
  ('si-units', 'volt',   'eng', 'volt',   'normative'),
  ('vim-2012', 'ampere', 'eng', 'ampere', 'normative'),
  ('cie-2020', '17-27-044', 'eng', 'arc lamp', 'normative');
`;

function makeEnv(): Env {
  const db = new SqliteD1();
  db.exec(SCHEMA);
  db.exec(SEED);
  // AI/VECTORIZE are only touched by the semantic tool, which this suite
  // does not exercise; their absence proves searchConcepts stays on D1.
  return { DB: db as unknown as Env["DB"] } as unknown as Env;
}

async function callTool(env: Env, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const req = new Request("https://x/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const res = await mcpEndpoint(req, env);
  expect(res.status).toBe(200);
  const body = await res.json() as { result: { content: { type: string; text: string }[]; isError: boolean } };
  expect(body.result.content?.[0]?.type).toBe("text");
  return { isError: body.result.isError, text: body.result.content[0].text };
}

describe("mcp tools/call search_concepts (real SQLite)", () => {
  let env: Env;
  beforeEach(() => { env = makeEnv(); });

  it("returns hits — no ambiguous-column D1 error, join enrichment intact", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampere" });
    expect(isError).toBe(false);
    expect(text).not.toMatch(/D1_ERROR|ambiguous/i);
    const hits = JSON.parse(text) as { register: string; uuid: string; lang: string; designation: string; identifier: string | null; status: string }[];
    // LIKE is byte-wise: 'ampère' does not match the ASCII query — the two
    // eng rows in si-units and vim-2012 are the exact expected set
    expect(hits.length).toBe(2);
    const eng = hits.find((h) => h.register === "si-units" && h.uuid === "ampere" && h.lang === "eng");
    expect(eng).toBeDefined();
    // identifier + status are joined from concepts — the reason the join exists
    expect(eng!.identifier).toBe("ampere");
    expect(eng!.status).toBe("valid");
    // cross-register same-uuid concept stays distinct
    const vim = hits.find((h) => h.register === "vim-2012" && h.lang === "eng");
    expect(vim).toBeDefined();
    expect(vim!.identifier).toBe("ampere");
  });

  it("lang filter restricts to that language", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampère", lang: "fra" });
    expect(isError).toBe(false);
    const hits = JSON.parse(text) as { lang: string; designation: string }[];
    expect(hits.length).toBe(1);
    expect(hits[0].lang).toBe("fra");
    expect(hits[0].designation).toBe("ampère");
  });

  it("register filter restricts to that register", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampere", register: "vim-2012" });
    expect(isError).toBe(false);
    const hits = JSON.parse(text) as { register: string }[];
    expect(hits.length).toBe(1);
    expect(hits[0].register).toBe("vim-2012");
  });

  it("limit caps the result count", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampere", limit: 1 });
    expect(isError).toBe(false);
    expect((JSON.parse(text) as unknown[]).length).toBe(1);
  });

  it("no match is an honest empty result, not an error", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "zzzqqqxxx" });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual([]);
  });
});
