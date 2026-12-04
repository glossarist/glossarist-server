// jsonld-stream: every node comes out exactly as JSON.parse would produce it,
// with braces, escapes and quotes inside strings, nested arrays, and a
// nested key that shares the top-level key's name. Parity is checked against
// JSON.parse of the same document on the real shapes the aggregates take.
import { describe, expect, it } from "vitest";
import { forEachGraphNode } from "../src/jsonld-stream.js";

const parse = (text: string) => {
  const nodes: unknown[] = [];
  const contexts: unknown[] = [];
  const info = forEachGraphNode(text, (n, ctx) => { nodes.push(n); contexts.push(ctx); });
  return { nodes, contexts, ...info };
};

describe("forEachGraphNode", () => {
  it("yields each @graph node verbatim and reports the context", () => {
    const doc = { "@context": { skos: "http://www.w3.org/2004/02/skos/core#" }, "@graph": [{ "@id": "a", "n": 1 }, { "@id": "b", "arr": [1, { x: "}" }, [2, 3]] }, { "@id": "c", "s": "brace } and [bracket] and \"quote\" and \\\\ back" }] };
    const text = JSON.stringify(doc, null, 2);
    const r = parse(text);
    expect(r.streamed).toBe(true);
    expect(r.count).toBe(3);
    expect(r.context).toEqual(doc["@context"]);
    expect(r.contexts).toEqual([doc["@context"], doc["@context"], doc["@context"]]); // each node sees the context
    expect(r.nodes).toEqual(doc["@graph"]);
  });

  it("is parity with JSON.parse for nodes containing tricky strings", () => {
    const tricky = [
      { "@id": "x:1", "def": 'He said "hello" and left { Quickly } — then [ vanished ]' },
      { "@id": "x:2", "def": "line1\nline2\ttabbed \\u00e9 \\" },
      { "@id": "x:3", "nested": { "@graph": "a nested key named like the top-level one", "deep": [{ "@context": "also nested" }] } },
      { "@id": "x:4", "num": 1.5e3, "t": true, "nil": null },
    ];
    const text = JSON.stringify({ "@context": { x: "http://x/" }, "@graph": tricky });
    const r = parse(text);
    expect(r.nodes).toEqual(tricky);
    expect(r.context).toEqual({ x: "http://x/" });
  });

  it("handles an empty graph and a graph serialized without whitespace", () => {
    expect(parse('{"@context":{},"@graph":[]}')).toMatchObject({ streamed: true, count: 0 });
    const compact = JSON.stringify({ "@context": { a: "b" }, "@graph": [{ "@id": "a" }, { "@id": "b" }, { "@id": "c" }] });
    expect(parse(compact)).toMatchObject({ streamed: true, count: 3 });
  });

  it("reports not streamed when there is no @graph array (single-node documents fall back to JSON.parse)", () => {
    expect(parse(JSON.stringify({ "@context": {}, "@id": "only", "n": 1 }))).toMatchObject({ streamed: false, count: 0 });
  });

  it("a string containing an unmatched bracket does not derail the splitter", () => {
    const nodes = [{ "@id": "a", "s": "[[[" }, { "@id": "b", "s": "}}}" }, { "@id": "c", "s": '""' }];
    expect(parse(JSON.stringify({ "@graph": nodes })).nodes).toEqual(nodes);
  });
});
