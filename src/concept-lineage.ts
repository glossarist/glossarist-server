// Edition-lineage lookup over the `lineage` projection.
//
// A supersession edge is stored once, on the newer edition's register
// (register = newer, from_uuid = newer concept, to_uuid = "<older-register>:<id>").
// Looking up a concept must therefore find both its own register's outgoing
// edges and the incoming edges newer registers recorded against
// "<this-register>:<uuid>".
import type { Env } from "./types.js";

export type LineageRow = { register: string; from_uuid: string; to_uuid: string; kind: string; note: string | null };

export async function conceptLineage(env: Env, register: string, uuid: string): Promise<LineageRow[]> {
  const rows = await env.DB.prepare(
    "SELECT register, from_uuid, to_uuid, kind, note FROM lineage WHERE (register = ? AND (from_uuid = ? OR to_uuid = ?)) OR to_uuid = ? ORDER BY register, from_uuid, to_uuid, kind",
  ).bind(register, uuid, uuid, `${register}:${uuid}`).all();
  return (rows.results ?? []) as LineageRow[];
}
