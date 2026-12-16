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
// designation_norm (#113 item 3) is the diacritic-folded shadow column; seed
// values below are what src/normalize-designation.ts produces for each row.
const SCHEMA = `
CREATE TABLE concepts(register TEXT, uuid TEXT, identifier TEXT, status TEXT, title_eng TEXT, PRIMARY KEY(register, uuid));
CREATE TABLE designations(register TEXT, uuid TEXT, lang TEXT, designation TEXT, normative_status TEXT, designation_norm TEXT);
CREATE TABLE entity_names(register TEXT, uuid TEXT, name TEXT, kind TEXT, identifier TEXT, country TEXT);
CREATE TABLE items(register TEXT, uuid TEXT, class TEXT, identifier TEXT, status TEXT, valid_from TEXT, valid_to TEXT);
CREATE TABLE attestations(register TEXT, uuid TEXT, id TEXT);
CREATE TABLE verification_snapshots(register TEXT, uuid TEXT, checked_at TEXT, summary TEXT, results TEXT);
`;

// si-units and vim-2012 both hold a concept uuid "ampere" — cross-register
// uuid collision is deliberate: a mis-qualified join would mix the rows.
// The fra row's designation_norm is "ampere": byte-wise LIKE cannot reach it
// from the ASCII query, the norm arm can (#113 item 3).
const SEED = `
INSERT INTO concepts(register, uuid, identifier, status, title_eng) VALUES
  ('si-units', 'ampere', 'ampere', 'valid', 'ampere'),
  ('si-units', 'volt',   'volt',   'valid', 'volt'),
  ('vim-2012', 'ampere', 'ampere', 'valid', 'ampere (VIM)'),
  ('cie-2020', '17-27-044', 'arc lamp', 'valid', 'arc lamp'),
  ('si-units', 'strom-dk', 'strøm', 'valid', 'strøm');
INSERT INTO designations VALUES
  ('si-units', 'ampere', 'eng', 'ampere', 'normative', 'ampere'),
  ('si-units', 'ampere', 'fra', 'ampère', 'normative', 'ampere'),
  ('si-units', 'volt',   'eng', 'volt',   'normative', 'volt'),
  ('vim-2012', 'ampere', 'eng', 'ampere', 'normative', 'ampere'),
  ('cie-2020', '17-27-044', 'eng', 'arc lamp', 'normative', 'arc lamp'),
  ('si-units', 'strom-dk', 'dan', 'strøm', 'normative', 'strøm');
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
    // Byte-wise LIKE alone reaches the two eng rows; the norm arm (#113 item 3)
    // adds the accented fra row — the folded query "ampere" matches its
    // designation_norm. Three is the exact expected set.
    expect(hits.length).toBe(3);
    const eng = hits.find((h) => h.register === "si-units" && h.uuid === "ampere" && h.lang === "eng");
    expect(eng).toBeDefined();
    // identifier + status are joined from concepts — the reason the join exists
    expect(eng!.identifier).toBe("ampere");
    expect(eng!.status).toBe("valid");
    // cross-register same-uuid concept stays distinct
    const vim = hits.find((h) => h.register === "vim-2012" && h.lang === "eng");
    expect(vim).toBeDefined();
    expect(vim!.identifier).toBe("ampere");
    // the accented row arrives through the norm arm, carrying its real text
    const fra = hits.find((h) => h.register === "si-units" && h.lang === "fra");
    expect(fra).toBeDefined();
    expect(fra!.designation).toBe("ampère");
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

  // ── diacritic-insensitive search (#113 item 3) ─────────────────────────
  it("ASCII query reaches the accented designation via the norm arm", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampere", lang: "fra" });
    expect(isError).toBe(false);
    const hits = JSON.parse(text) as { designation: string }[];
    expect(hits.length).toBe(1);
    expect(hits[0].designation).toBe("ampère");
  });

  it("accented UPPERCASE query reaches the accented row (byte-wise LIKE folds ASCII only)", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "AMPÈRE", lang: "fra" });
    expect(isError).toBe(false);
    const hits = JSON.parse(text) as { designation: string; lang: string }[];
    // 'È' vs 'è' differ beyond ASCII, so neither byte-wise LIKE nor SQLite's
    // ASCII-only case folding can serve this — the folded norm arm is the
    // only path to the fra row
    expect(hits.length).toBe(1);
    expect(hits[0].designation).toBe("ampère");
    expect(hits[0].lang).toBe("fra");
  });

  it("folding is symmetric: an accented query reaches the ASCII designations too", async () => {
    const { isError, text } = await callTool(env, "search_concepts", { q: "ampère" });
    expect(isError).toBe(false);
    const hits = JSON.parse(text) as { designation: string; lang: string }[];
    // norm("ampère") = "ampere", so the norm arm now reaches the eng rows as
    // well as the accented row — ORDER BY designation puts the ASCII rows first
    expect(hits.length).toBe(3);
    expect(hits.filter((h) => h.designation === "ampere").length).toBe(2);
    expect(hits[hits.length - 1].designation).toBe("ampère");
  });

  it("non-decomposable characters stay literal: ø query hits strøm, ASCII 'strom' honestly misses", async () => {
    // ø has no canonical decomposition, so norm("strøm") stays "strøm" — the
    // honest boundary of a plain TEXT shadow column (no ICU folding in D1)
    const accented = await callTool(env, "search_concepts", { q: "strøm" });
    expect(accented.isError).toBe(false);
    const hits = JSON.parse(accented.text) as { designation: string }[];
    expect(hits.length).toBe(1);
    expect(hits[0].designation).toBe("strøm");
    const ascii = await callTool(env, "search_concepts", { q: "strom" });
    expect(JSON.parse(ascii.text)).toEqual([]);
  });

  it("tools/list exposes resolve_entity and ask_register; both answer honestly on this backend", async () => {
    const env = makeEnv();
    const list = await mcpEndpoint(new Request("https://local/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }), env);
    const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["resolve_entity", "ask_register"]));
    const resolved = await callTool(env, "resolve_entity", { q: "BIML" });
    expect(resolved.text).toMatch(/no recognized entity matches|\[/);
    const asked = await callTool(env, "ask_register", { q: "measurand" });
    const out = JSON.parse(asked.text) as { backend: string; note?: string };
    expect(out.backend === "none" ? out.note : out.backend).toBeTruthy(); // disabled → honest note; enabled → rag
  });
});
