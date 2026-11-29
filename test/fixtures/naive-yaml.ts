// Test-only naive YAML reader for the exact subset src/editor/changes.ts
// emits: multi-doc files, nested mappings, indentless sequences, block
// literals ('|' clip / '|-' strip), plain/single-quoted/double-quoted
// scalars, and [] / {} empties. This is a SANITY reader, not a YAML
// implementation — anything outside the emitted subset throws.

type Line = { indent: number; text: string };

function splitLines(text: string): Line[] {
  // Trailing whitespace is PRESERVED: blank lines inside block literals are
  // emitted as indent-only space runs and must stay distinguishable.
  return text.split("\n").map((raw) => {
    const match = raw.match(/^ */);
    const indent = match ? match[0].length : 0;
    return { indent, text: raw.slice(indent) };
  });
}

export function splitDocuments(text: string): string[] {
  const docs: string[] = [];
  let current: string[] = [];
  for (const raw of text.split("\n")) {
    if (raw === "---") {
      if (current.some((l) => l.trim().length > 0)) docs.push(current.join("\n"));
      current = [];
    } else {
      current.push(raw);
    }
  }
  if (current.some((l) => l.trim().length > 0)) docs.push(current.join("\n"));
  return docs;
}

function parseScalar(raw: string): unknown {
  if (raw === "[]") return [];
  if (raw === "{}") return {};
  if (raw === "null" || raw === "") return null;
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) throw new Error(`naive-yaml: unterminated single quote: ${raw}`);
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw.startsWith('"')) return JSON.parse(raw) as unknown;
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function parseKeyLine(text: string): { key: string; rest: string | undefined } {
  // Quoted keys (e.g. pass-through 'gl:*' keys containing ':').
  const qm = text.match(/^'((?:[^']|'')*)':(?: (.*))?$/);
  if (qm) return { key: qm[1]!.replace(/''/g, "'"), rest: qm[2] };
  const m = text.match(/^([^:]+):(?: (.*))?$/);
  if (!m) throw new Error(`naive-yaml: cannot read mapping line "${text}"`);
  return { key: m[1]!, rest: m[2] };
}

type Frame = { value: unknown; next: number };

function parseBlock(lines: Line[], start: number, indent: number): Frame {
  const first = lines[start];
  if (!first) return { value: null, next: start };
  if (first.text.startsWith("- ") || first.text === "-") return parseSequence(lines, start, indent);
  return parseMapping(lines, start, indent);
}

function parseBlockLiteral(lines: Line[], header: string, start: number, keyIndent: number): { value: string; next: number } {
  const contentIndent = keyIndent + 2;
  const out: string[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.text === "" && line.indent === 0) {
      // Truly empty raw line — part of the block only if block content
      // resumes afterwards.
      const resume = lines.slice(i + 1).some((l) => l.text !== "" && l.indent >= contentIndent);
      if (!resume) break;
      out.push("");
      i += 1;
      continue;
    }
    if (line.indent < contentIndent) break;
    out.push(" ".repeat(line.indent - contentIndent) + line.text);
    i += 1;
  }
  const body = out.join("\n");
  return { value: header === "|" ? body + "\n" : body, next: i };
}

function parseMapping(lines: Line[], start: number, indent: number): Frame {
  const out: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.text === "" && line.indent !== indent) {
      if (line.indent > indent) throw new Error(`naive-yaml: unexpected indent at "${line.text}"`);
      i += 1;
      continue;
    }
    if (line.text === "" ) { i += 1; continue; }
    if (line.indent < indent) break;
    if (line.indent > indent) throw new Error(`naive-yaml: unexpected indent at "${line.text}"`);
    if (line.text.startsWith("- ")) throw new Error(`naive-yaml: sequence inside mapping at "${line.text}"`);
    const { key, rest } = parseKeyLine(line.text);
    if (rest === "|" || rest === "|-") {
      const block = parseBlockLiteral(lines, rest, i + 1, indent);
      out[key] = block.value;
      i = block.next;
    } else if (rest !== undefined && rest !== "") {
      out[key] = parseScalar(rest);
      i += 1;
    } else {
      const next = lines[i + 1];
      if (next && next.indent > indent) {
        const child = parseBlock(lines, i + 1, next.indent);
        out[key] = child.value;
        i = child.next;
      } else if (next && next.indent === indent && (next.text.startsWith("- ") || next.text === "-")) {
        // Indentless sequence — dashes at the key's own indent.
        const child = parseSequence(lines, i + 1, indent);
        out[key] = child.value;
        i = child.next;
      } else {
        // Bare `key:` with nothing nested following — null. (`key: []` /
        // `key: {}` carry a non-empty rest and parse in the scalar branch.)
        out[key] = null;
        i += 1;
      }
    }
  }
  return { value: out, next: i };
}

function parseSequence(lines: Line[], start: number, indent: number): Frame {
  const items: unknown[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.text === "") { i += 1; continue; }
    if (line.indent !== indent || !(line.text.startsWith("- ") || line.text === "-")) break;
    if (line.text === "-") {
      const child = parseBlock(lines, i + 1, indent + 2);
      items.push(child.value);
      i = child.next;
      continue;
    }
    // "- key: value" — the item mapping continues at indent + 2; the dash
    // line is treated as its first line. Bare scalar items fall through.
    const rest = line.text.slice(2);
    const looksMapping =
      /^'((?:[^']|'')*)':/.test(rest) || /^[^:'"]+:(\s|$)/.test(rest) || rest.endsWith(":");
    if (!looksMapping) {
      items.push(parseScalar(rest));
      i += 1;
      continue;
    }
    const itemIndent = indent + 2;
    const virtual: Line = { indent: itemIndent, text: rest };
    const child = parseMapping([virtual, ...lines.slice(i + 1)], 0, itemIndent);
    items.push(child.value);
    // The virtual line replaced the dash line, so child.next already counts it.
    i = i + child.next;
  }
  return { value: items, next: i };
}

/** Parse one document (no --- header). */
export function parseNaiveYaml(text: string): unknown {
  const lines = splitLines(text);
  const frame = parseBlock(lines, 0, lines.find((l) => l.text !== "")?.indent ?? 0);
  return frame.value;
}

/** Parse a multi-doc file (--- headers) into an array of documents. */
export function parseNaiveMultiDoc(text: string): unknown[] {
  return splitDocuments(text).map(parseNaiveYaml);
}
