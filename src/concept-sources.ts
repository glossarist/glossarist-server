// Concept-level sources from a browser concept document, for the API's
// `sources` array and citation resolution (/v1/sources, MCP resolve_citation).
//
// The ingest's first projection read only the v1 shape
// (`localizations[lang].sources[]`). The current emitter writes
// `gl:source` on the concept and on each localized concept
// ({gl:sourceType, gl:origin: {gl:ref: {gl:source, gl:clause}, gl:link}}) —
// so 6,031 OIML concepts and 1,347 CIE concepts declared authoritative
// sources that the API never showed. The edition-assignment shape is read
// too: every VIM and VIML concept declares its source edition in
// `gl:domain` ({@type: ConceptReference, gl:conceptId, gl:source,
// gl:refType}) — without it, the whole VIM/VIML series had an empty
// `sources` array despite citing its source edition. All shapes are read
// here, deduplicated in document order.
export type ConceptSource = { urn: string; clause: string | null; kind: string | null };

const refOf = (s: Record<string, unknown>): Record<string, unknown> =>
  ((s["gl:origin"] as Record<string, unknown> | undefined)?.["gl:ref"] as Record<string, unknown> | undefined) ??
  ((s.origin as Record<string, unknown> | undefined)?.ref as Record<string, unknown> | undefined) ?? {};

function fromList(list: unknown, out: ConceptSource[]): void {
  if (!Array.isArray(list)) return;
  for (const s of list as Record<string, unknown>[]) {
    if (!s || typeof s !== "object") continue;
    const ref = refOf(s);
    const urn = ref["gl:source"] ?? ref.source ?? ref["gl:id"] ?? ref.id ?? null;
    if (urn == null || urn === "") continue;
    out.push({
      urn: String(urn),
      clause: String(ref["gl:clause"] ?? ref.clause ?? (s["gl:origin"] as Record<string, unknown> | undefined)?.clause ?? s.clause ?? "") || null,
      kind: String(s["gl:sourceType"] ?? s.type ?? "") || null,
    });
  }
}

/** Deduplicated sources of one concept document, in document order. */
export function extractConceptSources(doc: Record<string, unknown>): ConceptSource[] {
  const out: ConceptSource[] = [];
  // The concept's own source edition (gl:domain), before the per-list shapes.
  for (const d of (Array.isArray(doc["gl:domain"]) ? doc["gl:domain"] : [doc["gl:domain"]].filter(Boolean)) as Record<string, unknown>[]) {
    const urn = d["gl:source"];
    if (urn == null || urn === "") continue;
    out.push({
      urn: String(urn),
      clause: String(d["gl:conceptId"] ?? "") || null,
      kind: String(d["gl:refType"] ?? "") || null,
    });
  }
  fromList(doc["gl:source"], out);
  const localized = doc["gl:localizedConcept"];
  if (localized && typeof localized === "object" && !Array.isArray(localized)) {
    for (const loc of Object.values(localized as Record<string, Record<string, unknown>>)) fromList(loc?.["gl:source"], out);
  }
  // v1 shape, still emitted by some registers
  for (const loc of Object.values((doc.localizations ?? doc.languages ?? {}) as Record<string, Record<string, unknown>>)) fromList(loc?.sources, out);
  const seen = new Set<string>();
  return out.filter((s) => {
    const k = `${s.urn}|${s.clause ?? ""}|${s.kind ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
