// Generic-items core (#46, slice 1): the item-class registry. Each register
// item belongs to a class; the class declares its schema, SHACL artifact,
// identity/search projection, ontology module, browser surfaces and export
// formats. The glossary item class is #1; classes are registered, never
// switched on (OCP: a new class = one registration + ingest projection).
// The data plane (/v1/items) is flag-gated per class in D1 (`item_classes.enabled`);
// nothing here exposes item data by itself.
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
  browserSurfaces: { list: "/vocab/dataset/{registerId}", detail: "/vocab/dataset/{registerId}/concept/{uuid}" },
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
  browserSurfaces: { list: "/vocab/dataset/{registerId}", detail: "/vocab/dataset/{registerId}/concept/{uuid}" },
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
  browserSurfaces: { list: "/vocab/dataset/{registerId}", detail: "/vocab/dataset/{registerId}/concept/{uuid}" },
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

const registry = new Map<string, ItemClass>([
  [glossary.id, glossary],
  [unit.id, unit],
  [quantity.id, quantity],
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

/** The registry listing served by GET /v1/item-classes (metadata only). */
export function itemClassCatalog(): Record<string, unknown>[] {
  return [...registry.values()].map((c) => ({
    id: c.id,
    label: c.label,
    ontologyModule: c.ontologyModule,
    shaclRef: c.shaclRef,
    exports: c.exports,
    browserSurfaces: c.browserSurfaces,
    note: "data plane (/v1/items) is flag-gated per class until tenants need it",
  }));
}
