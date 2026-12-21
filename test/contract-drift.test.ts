// Emitter↔reader version-key contract drift test (glossarist-server #11).
//
// concept-browser stamps schemaVersion "1.0.0" on every dataset's manifest,
// index and index-meta; the server reader accepts exactly the versions in
// SUPPORTED_ARTIFACT_SCHEMA_VERSIONS and the ingest refuses anything else
// (scripts/ingest.mjs). The fixtures are the emitted artifact shapes: if the
// emitter bumps its version without the reader, this test fails.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_ARTIFACT_SCHEMA_VERSIONS, isSupportedArtifactSchemaVersion } from "../src/artifact-contract.js";
import { extractConceptSources } from "../src/concept-sources.js";
import { plainDefinition } from "../src/definition-text.js";

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const manifest = fixture("emitter-manifest.json");
const index = fixture("emitter-index.json");

describe("emitter↔reader version-key contract", () => {
  it("the emitter stamps one schemaVersion across manifest and index, and the reader accepts it", () => {
    expect(typeof manifest.schemaVersion).toBe("string");
    expect(manifest.schemaVersion).toBe(index.schemaVersion);
    expect(isSupportedArtifactSchemaVersion(manifest.schemaVersion)).toBe(true);
    expect(SUPPORTED_ARTIFACT_SCHEMA_VERSIONS).toContain(manifest.schemaVersion);
  });

  it("the reader refuses an artifact version it does not know (fails loud, not silent)", () => {
    expect(isSupportedArtifactSchemaVersion("2.0.0")).toBe(false);
    expect(isSupportedArtifactSchemaVersion("")).toBe(false);
    expect(isSupportedArtifactSchemaVersion(undefined)).toBe(false);
  });

  it("the emitted manifest carries every field the ingest reads", () => {
    for (const key of ["title", "subtitle", "uriBase", "conceptCount", "year", "languages"]) {
      expect(Object.keys(manifest), `manifest.${key}`).toContain(key);
    }
    // the reader stores languages as a JSON string for the registers table
    expect(Array.isArray(manifest.languages)).toBe(true);
  });

  it("the reader parses the emitted concept JSON-LD shapes", () => {
    const doc = {
      "gl:domain": { "gl:source": "urn:example:pub:1:2022", "gl:conceptId": "0.1", "gl:refType": "authoritative" },
      "gl:localizedConcept": {
        eng: {
          "gl:source": [{
            "gl:sourceType": "authoritative",
            "gl:origin": { "gl:ref": { "gl:source": "OIML V 2-200:2012", "gl:clause": "2.2" } },
          }],
        },
      },
    };
    expect(extractConceptSources(doc)).toEqual([
      { urn: "urn:example:pub:1:2022", clause: "0.1", kind: "authoritative" },
      { urn: "OIML V 2-200:2012", clause: "2.2", kind: "authoritative" },
    ]);
    expect(plainDefinition("a {{1.9,measurement unit}} term")).toBe("a measurement unit term");
  });

  it("ingest writes the build-version key the reader reads (meta.build_id in D1)", () => {
    const ingest = readFileSync(new URL("../scripts/ingest.mjs", import.meta.url), "utf8");
    expect(ingest).toContain("VALUES ('build_id',");
    const sparql = readFileSync(new URL("../src/sparql.ts", import.meta.url), "utf8");
    expect(sparql).toContain("key = 'build_id'");
  });

  it("ingest uploads the GCR package artifact the exports/gcr route serves", () => {
    const ingest = readFileSync(new URL("../scripts/ingest.mjs", import.meta.url), "utf8");
    expect(ingest).toContain("`${reg}.gcr`");
    const routes = readFileSync(new URL("../src/routes.ts", import.meta.url), "utf8");
    expect(routes).toContain("gcr: `${register}.gcr`");
  });

  it("the worker reads the build-version key from D1 only — never the eventually-consistent KV hint", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
      );
    const offenders: string[] = [];
    for (const file of walk(src)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (/VERSIONS/.test(line) && /build_id|buildId|build-id/.test(line)) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
    // the hydration version key is the D1 meta row
    const sparql = readFileSync(new URL("../src/sparql.ts", import.meta.url), "utf8");
    expect(sparql).toMatch(/FROM meta WHERE key = 'build_id'/);
  });
});
