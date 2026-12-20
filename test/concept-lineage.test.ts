// Cross-register edition lineage: edges live on the newer edition's register
// (to_uuid = "<older-register>:<id>"), so the older edition must still see
// its incoming supersession edges.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { conceptLineage } from "../src/concept-lineage.js";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    let args: unknown[] = [];
    const run = async () => {
      const rows = stmt.all(...(args as never[])) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    return {
      bind: (...a: unknown[]) => { args = a; return { all: async () => ({ results: (await run()).results }), first: async () => (await run()).first, run: async () => run() }; },
      all: async () => ({ results: stmt.all() as Record<string, unknown>[] }),
      first: async () => (stmt.all() as Record<string, unknown>[])[0] ?? null,
      run: async () => ({}),
    };
  }
}

function makeEnv(): Env {
  const db = new SqliteD1();
  db.db.exec(`
    INSERT INTO concepts(register, uuid, identifier, status) VALUES ('vim-2007', '4.7', '4.7', 'valid');
    INSERT INTO lineage(register, from_uuid, to_uuid, kind, note) VALUES
      ('vim-2012', '4.7', 'vim-2007:4.7', 'supersedes', 'modeled in dataset'),
      ('vim-2007', '4.7', 'vim-1993:5.4', 'supersedes', 'modeled in dataset');
  `);
  return { DB: db as unknown as Env["DB"] } as unknown as Env;
}

describe("concept lineage across registers", () => {
  it("returns both own outgoing edges and newer editions' incoming edges", async () => {
    const env = makeEnv();
    const rows = await conceptLineage(env, "vim-2007", "4.7");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => `${r.register}:${r.from_uuid}→${r.to_uuid}`).sort()).toEqual([
      "vim-2007:4.7→vim-1993:5.4",
      "vim-2012:4.7→vim-2007:4.7",
    ]);
    expect(await conceptLineage(env, "vim-2012", "4.7")).toHaveLength(1);
    expect(await conceptLineage(env, "vim-1993", "5.4")).toHaveLength(1);
  });

  it("the lineage route and concept entry include the incoming cross-register edge", async () => {
    const env = makeEnv();
    const route = await dispatch(new Request("https://x/v1/concepts/4.7/lineage?register=vim-2007"), env, new URL("https://x/v1/concepts/4.7/lineage?register=vim-2007"));
    expect(route.status).toBe(200);
    const body = await route.json() as { lineage: { register: string }[] };
    expect(body.lineage).toHaveLength(2);

    const concept = await dispatch(new Request("https://x/v1/concepts/4.7?register=vim-2007"), env, new URL("https://x/v1/concepts/4.7?register=vim-2007"));
    expect(concept.status).toBe(200);
    const entry = await concept.json() as { lineage: { entries: Record<string, unknown>[] } };
    expect(entry.lineage.entries).toHaveLength(2);
    expect(Object.keys(entry.lineage.entries[0]!).sort()).toEqual(["from_uuid", "kind", "to_uuid"]);
  });
});
