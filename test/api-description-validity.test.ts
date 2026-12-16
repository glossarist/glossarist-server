// API description validity (#49): structural invariants plus real validator
// runs — SwaggerParser.validate for the OpenAPI 3.1 document, @asyncapi/parser
// for the AsyncAPI 3.0 document — so a broken description fails in CI instead
// of at a consumer's tooling. Pure imports and a file read — no network, no
// worker.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import SwaggerParser from "@apidevtools/swagger-parser";
import { Parser as AsyncApiParser } from "@asyncapi/parser";
import { openapiDocument } from "../src/openapi.js";

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

function internalRefs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const v of node) internalRefs(v, out);
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === "$ref" && typeof v === "string" && v.startsWith("#/")) out.push(v);
      else internalRefs(v, out);
    }
  }
  return out;
}

function resolvePointer(doc: unknown, ref: string): unknown {
  return ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), doc);
}

describe("OpenAPI 3.1 document", () => {
  const doc = openapiDocument("https://vocab.oimlsmart.org") as Record<string, any>;

  it("declares OpenAPI 3.1, with info and a non-empty paths object", () => {
    expect(String(doc.openapi)).toMatch(/^3\.1\./);
    expect(typeof doc.info?.title).toBe("string");
    expect(doc.info.title.length).toBeGreaterThan(0);
    expect(typeof doc.info?.version).toBe("string");
    expect(Object.keys(doc.paths ?? {}).length).toBeGreaterThan(0);
  });

  it("every path is a path, has at least one operation, and every operation declares responses", () => {
    for (const [path, item] of Object.entries<Record<string, any>>(doc.paths)) {
      expect(path.startsWith("/"), `path "${path}"`).toBe(true);
      const operations = Object.keys(item).filter((k) => HTTP_METHODS.has(k.toLowerCase()));
      expect(operations.length, `path "${path}" has no operation`).toBeGreaterThan(0);
      for (const op of operations) {
        const responses = item[op]?.responses;
        expect(responses && Object.keys(responses).length > 0, `${op.toUpperCase()} ${path} declares no responses`).toBeTruthy();
      }
    }
  });

  it("every internal $ref resolves", () => {
    const refs = internalRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(resolvePointer(doc, ref), `unresolvable ${ref}`).toBeDefined();
  });

  it("validates as OpenAPI 3.1 (SwaggerParser.validate)", async () => {
    const copy = JSON.parse(JSON.stringify(openapiDocument("https://vocab.oimlsmart.org")));
    await expect(SwaggerParser.validate(copy)).resolves.toBeTruthy();
  }, 60_000);
});

describe("AsyncAPI document", () => {
  const doc = JSON.parse(readFileSync(new URL("../public/asyncapi.json", import.meta.url), "utf8")) as Record<string, any>;

  it("declares AsyncAPI 3, with info, channels and operations", () => {
    expect(String(doc.asyncapi)).toMatch(/^3\./);
    expect(typeof doc.info?.title).toBe("string");
    expect(Object.keys(doc.channels ?? {}).length).toBeGreaterThan(0);
    expect(Object.keys(doc.operations ?? {}).length).toBeGreaterThan(0);
  });

  it("every operation has an action and resolves its channel", () => {
    for (const [name, op] of Object.entries<Record<string, any>>(doc.operations)) {
      expect(["send", "receive"], `operation "${name}"`).toContain(op.action);
      const ref = op.channel?.$ref;
      expect(typeof ref, `operation "${name}" has no channel $ref`).toBe("string");
      expect(resolvePointer(doc, ref), `operation "${name}" → unresolvable ${ref}`).toBeDefined();
    }
  });

  it("every internal $ref resolves", () => {
    for (const ref of internalRefs(doc)) expect(resolvePointer(doc, ref), `unresolvable ${ref}`).toBeDefined();
  });

  it("validates with @asyncapi/parser (zero error diagnostics)", async () => {
    const parser = new AsyncApiParser();
    const { diagnostics } = await parser.parse(JSON.stringify(doc));
    const errors = diagnostics.filter((d) => d.severity === 0).map((d) => `${d.code}: ${d.message}`);
    expect(errors).toEqual([]);
  }, 60_000);
});
