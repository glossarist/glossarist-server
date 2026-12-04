// Stream the nodes of a compact JSON-LD document without materialising the
// whole thing. The server builds one quad store from every tenant's lossless
// aggregate inside a Worker (128 MB): JSON.parse of the 20 MB oiml-complete
// document alone produces more live objects than the whole store needs, so
// the document is visited one `@graph` element at a time — each node is
// small, and nothing large survives the loop.
//
// This is a splitter for the two shapes our aggregates take — a top-level
// object with `@context` and an `@graph` array — not a general JSON parser:
// it tracks strings and escapes and depth, and every slice it hands out is
// parsed by JSON.parse itself.
export type JsonldStream = { context: unknown; count: number; streamed: boolean };

/** Visit every `@graph` node. `fn` receives the parsed node and the document's
 * `@context` (the aggregates' flat prefix map). */
export function forEachGraphNode(text: string, fn: (node: unknown, context: unknown) => void): JsonldStream {
  const graphKey = text.indexOf('"@graph"');
  if (graphKey < 0) return { context: undefined, count: 0, streamed: false };
  const context = readTopLevelValue(text, '"@context"');
  let i = skipWs(text, text.indexOf(":", graphKey) + 1);
  if (text[i] !== "[") return { context, count: 0, streamed: false };
  i = skipWs(text, i + 1);
  let count = 0;
  while (i < text.length && text[i] !== "]") {
    const end = valueEnd(text, i);
    fn(JSON.parse(text.slice(i, end)), context);
    count++;
    i = skipWs(text, end);
    if (text[i] === ",") i = skipWs(text, i + 1);
  }
  return { context, count, streamed: true };
}

function skipWs(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

/** Index just past the JSON value starting at `i` (object, array, string, atom). */
function valueEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '"') return stringEnd(s, i);
  if (c !== "{" && c !== "[") {
    let j = i;
    while (j < s.length && !/[\s,}\]]/.test(s[j])) j++;
    return j;
  }
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const ch = s[j];
    if (ch === '"') { j = stringEnd(s, j) - 1; continue; }
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") { depth--; if (depth === 0) return j + 1; }
  }
  throw new Error("unterminated JSON value");
}

/** Index just past the string starting at the opening quote `i`. */
function stringEnd(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === "\\") { j++; continue; }
    if (s[j] === '"') return j + 1;
  }
  throw new Error("unterminated string");
}

/** The value of a top-level key (depth 1), parsed. Tracks depth so a nested
 * key of the same name is never mistaken for the top-level one. */
function readTopLevelValue(s: string, key: string): unknown {
  let depth = 0;
  for (let j = 0; j < s.length; j++) {
    const ch = s[j];
    if (ch === '"') {
      const end = stringEnd(s, j);
      if (depth === 1 && s.slice(j, end) === key) {
        const v = skipWs(s, s.indexOf(":", end) + 1);
        return JSON.parse(s.slice(v, valueEnd(s, v)));
      }
      j = end - 1;
      continue;
    }
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return undefined;
}
