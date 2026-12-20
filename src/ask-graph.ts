// GraphRAG for /v1/ask (#216): after the vector hits, follow one hop of the
// concept graph — typed relations and edition lineage in D1, and the n-ary
// partitive/generic/sequential member lists in each hit's concept document —
// so multi-hop questions get graph-grounded context and citations.
//
// One hop, bounded: at most `perHit` neighbours per hit and `max` in total;
// the daily answer budget and the single generation call are unchanged.
import { conceptRelations } from "./concept-relations.js";
import type { Env } from "./types.js";

export interface AskHit {
  register: string;
  uuid: string;
  lang: string;
  designation: string;
  identifier: string | null;
}

export interface GraphNeighbor {
  register: string;
  uuid: string;
  identifier: string | null;
  designation: string;
  lang: string;
  definition: string | null;
  via: { register: string; uuid: string; predicate: string; direction: "outgoing" | "incoming" };
}

const CONCEPT_IRI = /\/dataset\/([a-z0-9-]+)\/concept\/(.+)$/;
const SKIP_PREDICATES = new Set(["section"]);

async function labelFor(env: Env, register: string, uuid: string, lang: string | null) {
  const prefer = lang ?? "eng";
  const row = await env.DB.prepare(
    "SELECT identifier FROM concepts WHERE register = ? AND uuid = ?",
  ).bind(register, uuid).first() as { identifier?: string | null } | null;
  const des = await env.DB.prepare(
    "SELECT lang, designation FROM designations WHERE register = ? AND uuid = ? AND designation IS NOT NULL AND designation != '' ORDER BY CASE WHEN lang = ? THEN 0 WHEN lang = 'eng' THEN 1 ELSE 2 END LIMIT 1",
  ).bind(register, uuid, prefer).first() as { lang: string; designation: string } | null;
  if (!des) return null;
  const def = await env.DB.prepare(
    "SELECT lang, definition FROM definitions WHERE register = ? AND uuid = ? AND definition IS NOT NULL AND definition != '' ORDER BY CASE WHEN lang = ? THEN 0 WHEN lang = 'eng' THEN 1 ELSE 2 END LIMIT 1",
  ).bind(register, uuid, prefer).first() as { lang: string; definition: string } | null;
  return { identifier: row?.identifier ?? null, designation: des.designation, lang: des.lang, definition: def?.definition ?? null };
}

/** N-ary hyperedge member ids from a concept document (both v3.2 hasPartitive
 *  and v3.3 hasMember wire shapes). */
export function hyperedgeMemberIds(doc: Record<string, unknown>): { id: string; predicate: string }[] {
  const out: { id: string; predicate: string }[] = [];
  for (const key of ["gl:partitiveRelations", "gl:genericRelations", "gl:sequentialRelations"]) {
    const list = doc[key];
    if (!Array.isArray(list)) continue;
    for (const relation of list) {
      const r = (relation ?? {}) as Record<string, unknown>;
      const type = typeof r["@type"] === "string" ? r["@type"] : key;
      const predicate = type.includes("Partitive") || key.includes("partitive") ? "partitive"
        : type.includes("Generic") || key.includes("generic") ? "generic"
        : "sequential";
      for (const memberKey of ["gl:hasPartitive", "gl:hasGeneric", "gl:hasSequential", "gl:hasMember"]) {
        const members = r[memberKey];
        if (!Array.isArray(members)) continue;
        for (const member of members) {
          const m = (member ?? {}) as Record<string, unknown>;
          const ref = (m["gl:ref"] ?? m["ref"]) as Record<string, unknown> | undefined;
          const id = ref?.["gl:id"] ?? ref?.id;
          if (typeof id === "string" && id) out.push({ id, predicate });
        }
      }
    }
  }
  return out;
}

export async function graphNeighbors(
  env: Env,
  hits: readonly AskHit[],
  hitDocs: readonly (Record<string, unknown> | null | undefined)[] = [],
  opts: { lang?: string | null; perHit?: number; max?: number } = {},
): Promise<GraphNeighbor[]> {
  const perHit = opts.perHit ?? 2;
  const max = opts.max ?? 4;
  const lang = opts.lang ?? null;
  const seen = new Set(hits.map((h) => `${h.register}:${h.uuid}`));
  const out: GraphNeighbor[] = [];

  const pushNeighbor = async (register: string, uuid: string, via: GraphNeighbor["via"]): Promise<boolean> => {
    if (out.length >= max) return false;
    const key = `${register}:${uuid}`;
    if (!uuid || seen.has(key)) return false;
    seen.add(key);
    const label = await labelFor(env, register, uuid, lang);
    if (!label) return false;
    out.push({ register, uuid, ...label, via });
    return true;
  };

  for (const [i, hit] of hits.entries()) {
    if (out.length >= max) break;
    let added = 0;

    // 1. Typed relations (D1 relations projection, now IRI-matched).
    const rels = await conceptRelations(env, hit.register, hit.uuid, "either");
    for (const rel of rels) {
      if (added >= perHit || out.length >= max) break;
      if (SKIP_PREDICATES.has(rel.predicate)) continue;
      const s = CONCEPT_IRI.exec(rel.subject);
      const o = CONCEPT_IRI.exec(rel.object);
      let neighbor: { register: string; uuid: string } | null = null;
      let direction: "outgoing" | "incoming" = "outgoing";
      if (s && s[1] === hit.register && s[2] === hit.uuid) {
        direction = "outgoing";
        neighbor = o && !(o[1] === hit.register && o[2] === hit.uuid) ? { register: o[1]!, uuid: o[2]! } : null;
      } else if (o && o[1] === hit.register && o[2] === hit.uuid) {
        direction = "incoming";
        neighbor = s ? { register: s[1]!, uuid: s[2]! } : null;
      }
      if (!neighbor) continue;
      if (await pushNeighbor(neighbor.register, neighbor.uuid, { register: hit.register, uuid: hit.uuid, predicate: rel.predicate, direction })) added++;
    }

    // 2. Edition lineage (modeled supersession edges).
    const lineage = await env.DB.prepare(
      "SELECT from_uuid, to_uuid, kind FROM lineage WHERE register = ? AND (from_uuid = ? OR to_uuid = ?)",
    ).bind(hit.register, hit.uuid, hit.uuid).all() as { results?: { from_uuid: string; to_uuid: string; kind: string }[] };
    for (const row of lineage.results ?? []) {
      if (added >= perHit || out.length >= max) break;
      let neighbor: { register: string; uuid: string };
      let direction: "outgoing" | "incoming";
      if (row.from_uuid === hit.uuid) {
        direction = "outgoing";
        const m = /^([^:]+):(.+)$/.exec(row.to_uuid);
        neighbor = m ? { register: m[1]!, uuid: m[2]! } : { register: hit.register, uuid: row.to_uuid };
      } else {
        direction = "incoming";
        neighbor = { register: hit.register, uuid: row.from_uuid };
      }
      if (await pushNeighbor(neighbor.register, neighbor.uuid, { register: hit.register, uuid: hit.uuid, predicate: row.kind, direction })) added++;
    }

    // 3. N-ary hyperedge members from the concept document (same register).
    const doc = hitDocs[i];
    if (doc) {
      for (const member of hyperedgeMemberIds(doc)) {
        if (added >= perHit || out.length >= max) break;
        if (await pushNeighbor(hit.register, member.id, { register: hit.register, uuid: hit.uuid, predicate: member.predicate, direction: "outgoing" })) added++;
      }
    }
  }
  return out;
}
