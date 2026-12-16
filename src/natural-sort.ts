// Clause-aware natural ordering (glossarist-server #12 item 6): identifiers
// such as 1.1, 1.2, 1.10, A.7 or ext-precision-condition order the way a
// reader expects — numeric runs compare by value — instead of byte
// lexicographically (where "1.10" lands before "1.2"). Every numeric run is
// zero-padded to a fixed width, so SQL `ORDER BY uuid_sort` on the stored key
// gives the same order as naturalCompare; ties fall back to the raw string.
const NUMERIC_WIDTH = 12;

export function naturalSortKey(identifier: string): string {
  return String(identifier)
    .toLowerCase()
    .replace(/\d+/g, (run) => run.padStart(NUMERIC_WIDTH, "0"));
}

export function naturalCompare(a: string, b: string): number {
  const ka = naturalSortKey(a);
  const kb = naturalSortKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}
