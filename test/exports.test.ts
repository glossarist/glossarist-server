// GET /v1/registers/{id}/exports/{format}: the vocab build packages each
// register as dist/data/<id>/<id>.gcr (standard GCR ZIP), the ingest uploads
// it to builds/<build>/<register>/<register>.gcr, and this route serves it.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

class SqliteD1 {
  db = new DatabaseSync(":memory:");
  constructor() { this.db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")); }
  prepare(sql: string) {
    const stmt = this.db.prepare(sql);
    const run = (...args: unknown[]) => {
      const rows = (stmt.all as (...a: unknown[]) => unknown[])(...args) as Record<string, unknown>[];
      return { results: rows, first: rows[0] ?? null };
    };
    const bound = (...args: unknown[]) => ({ all: () => run(...args), first: async () => (await run(...args)).first, run: () => run() });
    return { bind: bound, all: () => run(), first: async () => (await run()).first, run: () => run() };
  }
}

function envWithBuild(objects: Record<string, string> = {}): Env {
  const db = new SqliteD1();
  db.db.exec("INSERT INTO meta(key, value) VALUES ('build_id', 'b2026-12-21-v1');");
  return {
    DB: db as unknown as Env["DB"],
    ARTIFACTS: {
      get: async (key: string) => (objects[key] !== undefined ? { body: objects[key] } : null),
    } as unknown as Env["ARTIFACTS"],
  } as unknown as Env;
}

async function get(env: Env, path: string): Promise<Response> {
  const url = new URL(`https://vocab.example.org${path}`);
  return dispatch(new Request(url), env, url);
}

describe("GET /v1/registers/{id}/exports/gcr", () => {
  it("serves the GCR package as an application/zip attachment", async () => {
    const env = envWithBuild({ "builds/b2026-12-21-v1/vim-2012/vim-2012.gcr": "PK-zip-body" });
    const res = await get(env, "/v1/registers/vim-2012/exports/gcr");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="vim-2012.gcr"');
    expect(await res.text()).toBe("PK-zip-body");
  });

  it("returns 404 not_found when the build has no gcr artifact", async () => {
    const res = await get(envWithBuild(), "/v1/registers/vim-2012/exports/gcr");
    expect(res.status).toBe(404);
    const body = await res.json() as Record<string, unknown>;
    expect(body.title).toBe("Export not present in this build");
  });
});
