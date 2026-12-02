// Diacritic-insensitive search key (#113 item 3): the single normalizer used
// by the ingest (designation_norm column), the migration backfill, the query
// side of /v1/search + MCP searchConcepts, and the tests.
//
// NFD decompose → strip combining marks (Mn) → lowercase. Only characters with
// a canonical decomposition fold: "ampère"→"ampere", "Ż"→"z", "İ"→"i".
// Non-decomposables are left as-is by design — "ø", "ł", "đ", CJK — SQLite/D1
// has no unicode-folding collation, so this is the honest boundary of what a
// plain TEXT shadow column can fold (full case/diacritic folding needs ICU).
export function normalizeDesignation(s: string): string {
  return s.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
}
