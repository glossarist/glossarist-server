// Diacritic-insensitive keyword search (#113 item 3).
//
// Two layers, both over REAL SQLite (node:sqlite — the same engine family D1
// embeds): the shared normalizer's behavior table, and the /v1/search route
// driven through dispatch with the exact shipped SQL. The MCP surface's
// matching cases live in mcp-tools.test.ts; both query paths share the same
// dual-arm shape and the same normalizer.
import { describe, expect, it, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { normalizeDesignation } from "../src/normalize-designation.js";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

/** D1-shaped adapter over a real in-process SQLite database (mcp-tools pattern). */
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

// The designations table exactly as schema.sql declares it — including the
// designation_norm shadow column (#113 item 3). The watt row carries NULL for
// designation_norm: a pre-migration row, whose only path to a hit is the
// byte-wise arm (the migration floor the OR keeps).
const SCHEMA = `
CREATE TABLE designations(register TEXT, uuid TEXT, lang TEXT, designation TEXT, normative_status TEXT, designation_norm TEXT);
-- the search route also projects recognized entities (second item class)
CREATE TABLE entity_names(register TEXT, uuid TEXT, name TEXT, kind TEXT, identifier TEXT, country TEXT);
`;

const SEED = `
INSERT INTO designations VALUES
  ('si-units', 'ampere', 'eng', 'ampere', 'normative', 'ampere'),
  ('si-units', 'ampere', 'fra', 'ampère', 'normative', 'ampere'),
  ('si-units', 'watt',   'eng', 'watt',   'normative', NULL),
  ('si-units', 'strom-dk', 'dan', 'strøm', 'normative', 'strøm'),
  ('vim-2012', 'ampere', 'eng', 'ampere', 'normative', 'ampere');
`;

function makeEnv(): Env {
  const db = new SqliteD1();
  db.exec(SCHEMA);
  db.exec(SEED);
  return { DB: db as unknown as Env["DB"] } as unknown as Env;
}

async function searchRoute(env: Env, params: Record<string, string>): Promise<{ status: number; body: { query: string; hits: Record<string, string>[] } }> {
  const url = new URL(`https://x/v1/search?${new URLSearchParams(params)}`);
  const res = await dispatch(new Request(url, { headers: { accept: "application/json" } }), env, url);
  expect(res.status).toBe(200);
  return { status: res.status, body: await res.json() as { query: string; hits: Record<string, string>[] } };
}

describe("normalizeDesignation (the shared fold: NFD → strip Mn → lowercase)", () => {
  // Task table from #113 item 3: "verify against ampère→ampere, Ż→Z, ø→ø
  // (leave non-decomposables as-is)". Ż strips to Z at the mark step; the
  // final lowercase makes the stored/queried form "z".
  const cases: [string, string][] = [
    ["ampère", "ampere"],
    ["AMPÈRE", "ampere"],
    ["Ampere", "ampere"],
    ["Ż", "z"],
    ["İ", "i"],
    ["Ångström", "angstrom"],
    ["naïve", "naive"],
    ["ø", "ø"],
    ["Ø", "ø"],
    ["ł", "ł"],
    ["đ", "đ"],
    ["計", "計"],
    ["strøm", "strøm"],
    ["", ""],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      expect(normalizeDesignation(input)).toBe(expected);
    });
  }
});

describe("/v1/search dual-arm matching (real SQLite through dispatch)", () => {
  let env: Env;
  beforeEach(() => { env = makeEnv(); });

  it("ASCII query reaches the accented designation via the norm arm", async () => {
    const { body } = await searchRoute(env, { q: "ampere" });
    const designations = body.hits.map((h) => h.designation);
    expect(designations).toContain("ampère");
    expect(designations).toContain("ampere");
    expect(body.hits.length).toBe(3);
  });

  it("accented UPPERCASE query reaches the accented row — no path but the norm arm", async () => {
    const { body } = await searchRoute(env, { q: "AMPÈRE", lang: "fra" });
    expect(body.hits.length).toBe(1);
    expect(body.hits[0].designation).toBe("ampère");
    expect(body.hits[0].lang).toBe("fra");
  });

  it("folding is symmetric: accented query reaches the ASCII designations", async () => {
    const { body } = await searchRoute(env, { q: "ampère" });
    expect(body.hits.length).toBe(3);
    expect(body.hits.at(-1)!.designation).toBe("ampère");
  });

  it("byte-wise arm stays the floor: a NULL-norm (pre-migration) row still matches its exact text", async () => {
    const { body } = await searchRoute(env, { q: "watt" });
    expect(body.hits.length).toBe(1);
    expect(body.hits[0].designation).toBe("watt");
  });

  it("non-decomposable ø stays literal: 'strøm' hits, ASCII 'strom' honestly misses", async () => {
    expect((await searchRoute(env, { q: "strøm" })).body.hits.map((h) => h.designation)).toEqual(["strøm"]);
    expect((await searchRoute(env, { q: "strom" })).body.hits).toEqual([]);
  });

  it("lang filter applies across both arms", async () => {
    const { body } = await searchRoute(env, { q: "ampere", lang: "fra" });
    expect(body.hits.length).toBe(1);
    expect(body.hits[0].designation).toBe("ampère");
  });

  it("register filter applies across both arms", async () => {
    const { body } = await searchRoute(env, { q: "ampere", register: "vim-2012" });
    expect(body.hits.length).toBe(1);
    expect(body.hits[0].register).toBe("vim-2012");
  });

  it("unrelated query stays honestly empty", async () => {
    const { body } = await searchRoute(env, { q: "zzzqqqxxx" });
    expect(body.hits).toEqual([]);
  });
});
