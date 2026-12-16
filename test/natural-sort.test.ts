// Clause-aware natural ordering (#12 item 6): the paged concept and item
// listings ORDER BY the stored natural sort key of the clause identifier
// (uuid), so 1.2 precedes 1.10, and the opaque cursor paginates in that order.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../src/routes.js";
import { naturalCompare, naturalSortKey } from "../src/natural-sort.js";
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
    const bound = (...args: unknown[]) => ({ all: () => run(...args), first: async () => (await run(...args)).first, run: () => run(...args) });
    return { bind: bound, all: () => run(), first: async () => (await run()).first, run: () => run() };
  }
}

const CONCEPT_UUIDS = ["1.10", "A.10", "1.2", "ext-thing", "1.1", "A.7", "1.9"];
const ITEM_UUIDS = ["unit-10", "unit-2", "unit-1"];

function makeEnv(): Env {
  const d1 = new SqliteD1();
  const inserts = CONCEPT_UUIDS.map((uuid, i) =>
    `INSERT INTO concepts(register, uuid, identifier, status, title_eng, uuid_sort) VALUES ('vim-2012', '${uuid}', 'label ${i}', 'valid', NULL, '${naturalSortKey(uuid)}');`,
  ).join("\n");
  const itemInserts = ITEM_UUIDS.map((uuid, i) =>
    `INSERT INTO items(register, uuid, class, identifier, status, valid_from, valid_to, uuid_sort) VALUES ('si-units', '${uuid}', 'unit', 'unit ${i}', 'valid', NULL, NULL, '${naturalSortKey(uuid)}');`,
  ).join("\n");
  d1.db.exec(`
    INSERT INTO registers(id, title, concept_count) VALUES ('vim-2012', 'VIM 2012', ${CONCEPT_UUIDS.length}), ('si-units', 'SI units', ${ITEM_UUIDS.length});
    INSERT INTO item_classes(id, label, enabled) VALUES ('unit', 'Unit', 1);
    ${inserts}
    ${itemInserts}
  `);
  return { DB: d1 as unknown as Env["DB"] } as unknown as Env;
}

const getJson = async (env: Env, path: string) => {
  const res = await dispatch(new Request(`https://local${path}`), env, new URL(`https://local${path}`));
  return { status: res.status, body: await res.json() as Record<string, any> };
};

describe("naturalSortKey / naturalCompare", () => {
  it("orders numeric runs by value (1.2 before 1.10) and letters by name", () => {
    const sorted = [...CONCEPT_UUIDS].sort(naturalCompare);
    expect(sorted).toEqual(["1.1", "1.2", "1.9", "1.10", "A.7", "A.10", "ext-thing"]);
  });

  it("byte order of the stored keys equals naturalCompare", () => {
    const byKey = [...CONCEPT_UUIDS].sort((a, b) => {
      const ka = naturalSortKey(a), kb = naturalSortKey(b);
      return ka === kb ? 0 : ka < kb ? -1 : 1;
    });
    expect(byKey).toEqual([...CONCEPT_UUIDS].sort(naturalCompare));
  });
});

describe("paged concept listing", () => {
  it("sorts by clause identifier naturally, not by designation text", async () => {
    const { body } = await getJson(makeEnv(), "/v1/registers/vim-2012/concepts?limit=50");
    expect(body.concepts.map((c: { uuid: string }) => c.uuid)).toEqual(["1.1", "1.2", "1.9", "1.10", "A.7", "A.10", "ext-thing"]);
    expect(body.next_cursor).toBeNull();
  });

  it("cursor paginates in the natural order", async () => {
    const env = makeEnv();
    const seen: string[] = [];
    let next: string | null = "/v1/registers/vim-2012/concepts?limit=2";
    while (next) {
      const { body } = await getJson(env, next);
      seen.push(...body.concepts.map((c: { uuid: string }) => c.uuid));
      next = body.next;
    }
    expect(seen).toEqual(["1.1", "1.2", "1.9", "1.10", "A.7", "A.10", "ext-thing"]);
  });

  it("a mid-list cursor resumes strictly after that identifier", async () => {
    const { body } = await getJson(makeEnv(), "/v1/registers/vim-2012/concepts?limit=10&cursor=1.9");
    expect(body.concepts.map((c: { uuid: string }) => c.uuid)).toEqual(["1.10", "A.7", "A.10", "ext-thing"]);
  });
});

describe("paged items listing", () => {
  it("sorts items by their natural identifier key too", async () => {
    const { body } = await getJson(makeEnv(), "/v1/items?register=si-units&class=unit&limit=10");
    expect(body.items.map((i: { uuid: string }) => i.uuid)).toEqual(["unit-1", "unit-2", "unit-10"]);
  });
});
