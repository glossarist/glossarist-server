// Generic-items core (#46, slice 1): the item-class registry. Each register
// item belongs to a class; the class declares its schema, SHACL artifact,
// identity/search projection, ontology module, browser surfaces and export
// formats. The glossary item class is #1; classes are registered, never
// switched on (OCP: a new class = one registration + ingest projection).
// The data plane (/v1/items) is flag-gated per class in D1 (`item_classes.enabled`);
// nothing here exposes item data by itself.
import { deployment } from "./deployment.js";
import type { Env } from "./types.js";

export type IdentityProjection = {
  identifier: string | null;
  status: string | null;
  title: string | null;
  searchable: string[];
};

export type ItemClass = {
  id: string;
  label: string;
  /** JSON Schema of the class payload (authoritative for ingest validation). */
  schema: Record<string, unknown>;
  /** Path of the class's SHACL shapes artifact under /ontologies. */
  shaclRef: string | null;
  /** Ontology module the class renders through (concept-model split, #97). */
  ontologyModule: string;
  /** SPA routes the class's browser surfaces live at. */
  browserSurfaces: { list: string; detail: string };
  /** Bulk formats the class offers on /v1/registers/{id}/exports/{format}. */
  exports: string[];
  /** The identity/search projection from a generic items row. */
  identityProjection(row: ItemRow, searchIndex?: string[] | null): IdentityProjection;
};

export type ItemRow = {
  register: string;
  uuid: string;
  class: string;
  identifier: string | null;
  status: string | null;
  valid_from: string | null;
  valid_to: string | null;
};

const glossary: ItemClass = {
  id: "glossary",
  label: "Glossary concept (ISO 10241-1)",
  schema: { $ref: "https://glossarist.org/concept-model/concept.schema.json" },
  shaclRef: "/ontologies/gloss-shacl",
  ontologyModule: "gloss",
  browserSurfaces: { list: "/{mount}/dataset/{registerId}", detail: "/{mount}/dataset/{registerId}/concept/{uuid}" },
  exports: ["json", "jsonld", "turtle", "tbx", "csv", "gcr"],
  identityProjection(row) {
    return {
      identifier: row.identifier,
      status: row.status,
      title: row.identifier,
      searchable: [],
    };
  },
};

const unit: ItemClass = {
  id: "unit",
  label: "Unit of measurement (QUDT-aligned; si-units tenant)",
  schema: { $ref: "https://glossarist.org/concept-model/unit.schema.json" },
  shaclRef: null,
  ontologyModule: "qudt",
  browserSurfaces: { list: "/{mount}/dataset/{registerId}", detail: "/{mount}/dataset/{registerId}/concept/{uuid}" },
  exports: ["json", "jsonld", "turtle", "csv"],
  identityProjection(row) {
    return {
      identifier: row.identifier,
      status: row.status,
      title: row.identifier,
      searchable: [],
    };
  },
};

const quantity: ItemClass = {
  id: "quantity",
  label: "Quantity kind (ISQ; qudt:QuantityKind; si-quantities tenant)",
  schema: { $ref: "https://glossarist.org/concept-model/quantity.schema.json" },
  shaclRef: null,
  ontologyModule: "qudt",
  browserSurfaces: { list: "/{mount}/dataset/{registerId}", detail: "/{mount}/dataset/{registerId}/concept/{uuid}" },
  exports: ["json", "jsonld", "turtle", "csv"],
  identityProjection(row) {
    return {
      identifier: row.identifier,
      status: row.status,
      title: row.identifier,
      searchable: [],
    };
  },
};

// #48 (design note §2): the second item class. The SHACL shape and the `re`
// ontology module are to be vendored from concept-model through the same
// pipeline as the gloss shapes (shaclRef stays null until then); the JSON
// Schema below is authoritative for now. Browser list/detail pages are not
// built yet — the surfaces point at the API read model.
const recognizedEntity: ItemClass = {
  id: "recognized-entity",
  label: "Recognized entity (role holders and attested organizations, with verifiable attestations)",
  schema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://glossarist.org/schemas/recognized-entity-1.json",
    title: "Recognized entity",
    type: "object",
    required: ["id", "name", "type"],
    properties: {
      id: { type: "string", description: "uuid within the register" },
      name: { type: "string" },
      type: { type: "string", enum: ["organization", "role-class", "person", "laboratory", "body"], description: "entity type" },
      identifier: { type: ["string", "null"], description: "external identifier (e.g. ROR, ORCID, accreditation number) where declared" },
      country: { type: ["string", "null"] },
      status: { type: "string", enum: ["proposed", "recognized", "suspended", "withdrawn"], description: "register-side lifecycle through the procedure" },
      validFrom: { type: ["string", "null"], format: "date-time" },
      validTo: { type: ["string", "null"], format: "date-time" },
      recognizedRoles: { type: "array", items: { type: "string" }, description: "roles the register's published procedure configuration names this entity for" },
      attestations: { type: "array", items: { type: "object" }, description: "verifiable credentials recorded verbatim (never re-modeled); verification is a read model" },
    },
  },
  shaclRef: null,
  ontologyModule: "re",
  browserSurfaces: { list: "/v1/entities?register={registerId}", detail: "/v1/entities/{uuid}?register={registerId}" },
  exports: ["json"],
  identityProjection(row) {
    return { identifier: row.identifier, status: row.status, title: row.identifier, searchable: [] };
  },
};

const registry = new Map<string, ItemClass>([
  [glossary.id, glossary],
  [unit.id, unit],
  [quantity.id, quantity],
  [recognizedEntity.id, recognizedEntity],
]);

export function registerItemClass(cls: ItemClass): void {
  if (registry.has(cls.id)) throw new Error(`item class already registered: ${cls.id}`);
  registry.set(cls.id, cls);
}

export function getItemClass(id: string): ItemClass | null {
  return registry.get(id) ?? null;
}

export function itemClassIds(): string[] {
  return [...registry.keys()];
}

/** The registry listing served by GET /v1/item-classes (metadata only).
 *  The browser-surface templates carry a {mount} placeholder, filled with the
 *  deployment's browser mount (wrangler vars) at serve time. */
export function itemClassCatalog(env: Env): Record<string, unknown>[] {
  const mount = deployment(env).browserMount;
  const fill = (t: string) => t.replaceAll("{mount}", mount);
  return [...registry.values()].map((c) => ({
    id: c.id,
    label: c.label,
    ontologyModule: c.ontologyModule,
    shaclRef: c.shaclRef,
    exports: c.exports,
    browserSurfaces: { list: fill(c.browserSurfaces.list), detail: fill(c.browserSurfaces.detail) },
    note: "data plane (/v1/items) is flag-gated per class until tenants need it",
  }));
}
