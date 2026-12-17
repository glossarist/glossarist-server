import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { getItemClass, itemClassIds, itemClassCatalog, registerItemClass } from "../src/items.js";

describe("item-class registry (#46 slice 1)", () => {
  it("registers glossary and unit as the first two classes", () => {
    expect(itemClassIds()).toContain("glossary");
    expect(itemClassIds()).toContain("unit");
    expect(getItemClass("glossary")?.ontologyModule).toBe("gloss");
    expect(getItemClass("unit")?.ontologyModule).toBe("qudt");
  });

  it("registers the quantity class (si-quantities tenant)", () => {
    expect(itemClassIds()).toContain("quantity");
    expect(getItemClass("quantity")?.ontologyModule).toBe("qudt");
  });

  it("returns null honestly for an unknown class", () => {
    expect(getItemClass("nope")).toBeNull();
  });

  it("rejects duplicate registration (OCP: extend, don't overwrite)", () => {
    const cls = getItemClass("glossary")!;
    expect(() => registerItemClass(cls)).toThrow(/already registered/);
  });

  it("exposes the catalog with the honest gating note and no item data", () => {
    const catalog = itemClassCatalog({ BROWSER_MOUNT: "vocab", SITE_MOUNTS: "vocab" } as never);
    expect(catalog.length).toBeGreaterThanOrEqual(2);
    for (const entry of catalog) {
      expect(entry).toHaveProperty("id");
      expect(entry).toHaveProperty("exports");
      expect(String((entry as { note: string }).note)).toMatch(/flag-gated/);
      const surfaces = (entry as { browserSurfaces?: { list?: string } }).browserSurfaces;
      if (surfaces?.list) expect(surfaces.list).not.toContain("{mount}");
    }
  });

  it("projects identity/search fields from a generic items row", () => {
    const cls = getItemClass("glossary")!;
    const p = cls.identityProjection({
      register: "vim-2012", uuid: "u1", class: "glossary",
      identifier: "1.1", status: "valid", valid_from: null, valid_to: null,
    });
    expect(p.identifier).toBe("1.1");
    expect(p.status).toBe("valid");
    expect(p.searchable).toEqual([]);
  });

  it("recognized-entity renders through the vendored re module (concept-model#108)", () => {
    const cls = getItemClass("recognized-entity")!;
    expect(cls.ontologyModule).toBe("re");
    expect(cls.shaclRef).toBe("/ontologies/re-shacl");
    expect(cls.schema).toEqual({ $ref: "https://glossarist.org/concept-model/re.schema.json" });
    // the vendored artifacts are present in the bundled ontologies dir
    for (const file of ["re.ttl", "re.jsonld", "re-shacl.ttl", "re-shacl.jsonld"]) {
      expect(existsSync(new URL(`../ontologies/${file}`, import.meta.url)), file).toBe(true);
    }
    const shapes = readFileSync(new URL("../ontologies/re-shacl.ttl", import.meta.url), "utf8");
    expect(shapes).toContain("gloss:RecognizedEntityShape");
    expect(shapes).toContain("gloss:AttestationShape");
  });
});
