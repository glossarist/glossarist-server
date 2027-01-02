// Concept relation lookup over the `relations` projection.
//
// The ingest stores the edges' concept IRIs verbatim (…/dataset/<register>/
// concept/<uuid>) in subject/object, while callers address concepts by uuid.
// Match either the bare uuid (legacy rows) or the IRI's trailing
// `/concept/<uuid>` suffix. The LIKE wildcard characters in a uuid are escaped
// so an identifier can never widen the match.
import type { Env } from "./types.js";
import { iso19135RelationType } from "./iso19135.js";

export type RelationRow = {
  subject: string;
  predicate: string;
  object: string;
  /** ISO 19135:2025 relation type when the predicate maps onto one. */
  iso19135?: { type: string; enumeration: string };
};
export type RelationDirection = "outgoing" | "incoming" | "either";

const likeEscape = (uuid: string): string => uuid.replace(/[\\%_]/g, "\\$&");

export async function conceptRelations(
  env: Env,
  register: string,
  uuid: string,
  direction: RelationDirection = "either",
): Promise<RelationRow[]> {
  const like = `%/concept/${likeEscape(uuid)}`;
  const subjectClause = "(subject = ? OR subject LIKE ? ESCAPE '\\')";
  const objectClause = "(object = ? OR object LIKE ? ESCAPE '\\')";
  const cond = direction === "outgoing" ? subjectClause
    : direction === "incoming" ? objectClause
    : `(${subjectClause} OR ${objectClause})`;
  const binds = direction === "either"
    ? [register, uuid, like, uuid, like]
    : [register, uuid, like];
  const rows = await env.DB.prepare(
    `SELECT subject, predicate, object FROM relations WHERE register = ? AND ${cond}`,
  ).bind(...binds).all();
  return ((rows.results ?? []) as RelationRow[]).map((row) => {
    const iso = iso19135RelationType(row.predicate);
    return iso ? { ...row, iso19135: iso } : { ...row };
  });
}
