// Generic-items core (#46, slice 1): the flag-gated data plane.
// GET /v1/item-classes — the registry contract (metadata, public).
// GET /v1/items — item rows, 409 unless the class is enabled in D1
// (`item_classes.enabled`); no production exposure until tenants need it.
import { json, problem } from "./http.js";
import { itemClassCatalog, getItemClass } from "./items.js";
import { naturalSortKey } from "./natural-sort.js";
import { conceptVersionStatusFromStatus } from "./iso19135.js";
import type { Env } from "./types.js";

export async function itemClassesEndpoint(_req: Request, env: Env): Promise<Response> {
  const { results } = await env.DB.prepare("SELECT id, enabled FROM item_classes").all<{ id: string; enabled: number }>();
  const enabled = new Set((results ?? []).filter((r) => r.enabled).map((r) => r.id));
  return json({
    classes: itemClassCatalog(env).map((c) => ({ ...c, enabled: enabled.has(String(c.id)) })),
    note: "the registry contract is public; the item data plane is per-class flag-gated",
  });
}

export async function itemsEndpoint(_req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.searchParams.get("register");
  if (!register) return problem(400, "register_required", "The register query parameter is required");

  const reg = await env.DB.prepare("SELECT id FROM registers WHERE id = ?").bind(register).first();
  if (!reg) return problem(404, "unknown_register", "Unknown register", register);

  const classId = url.searchParams.get("class") ?? "glossary";
  const cls = getItemClass(classId);
  if (!cls) return problem(404, "unknown_item_class", "Unknown item class", classId);

  const row = await env.DB.prepare("SELECT enabled FROM item_classes WHERE id = ?").bind(classId).first() as { enabled: number } | null;
  if (!row || !row.enabled) {
    return problem(409, "items_class_not_enabled", "The item data plane is not enabled for this class",
      `enable it with item_classes.enabled for class "${classId}" — flag-gated until tenants need it (#46)`);
  }

  const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 200);
  const cursor = url.searchParams.get("cursor");
  const where: string[] = ["register = ?", "class = ?"];
  const binds: string[] = [register, classId];
  if (cursor) {
    const key = naturalSortKey(cursor);
    where.push("(uuid_sort > ? OR (uuid_sort = ? AND uuid > ?))");
    binds.push(key, key, cursor);
  }
  const rows = await env.DB.prepare(
    `SELECT uuid, identifier, status, valid_from, valid_to FROM items WHERE ${where.join(" AND ")} ORDER BY uuid_sort, uuid LIMIT ?`,
  ).bind(...binds, limit + 1).all();
  const results = (rows.results as Record<string, unknown>[]).map((row) => {
    const dims = conceptVersionStatusFromStatus(row.status);
    if (!dims) return row;
    return {
      ...row,
      concept_version_status: {
        ...dims,
        ...(typeof row.valid_from === "string" ? { validFrom: row.valid_from } : {}),
        ...(typeof row.valid_to === "string" ? { validTo: row.valid_to } : {}),
      },
    };
  });
  const hasMore = results.length > limit;
  const page = hasMore ? results.slice(0, limit) : results;
  const nextCursor = hasMore ? String(page[page.length - 1]!.uuid) : null;

  let next: string | null = null;
  if (nextCursor) {
    const p = new URL(url.toString());
    p.searchParams.set("cursor", nextCursor);
    next = p.pathname + p.search;
  }
  return json({ register, class: classId, items: page, next_cursor: nextCursor, next });
}
