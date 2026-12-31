// Editor proposal changes → dataset files (#47 slice 2b).
//
// The web editor (#47 slice 2a, concept-browser#272) submits structured
// changes through POST /v1/proposals:
//
//   changes: [{ op: "update", uuid: "<conceptId>", data: <gl:-prefixed
//             JSON-LD localization OR whole concept doc> }]
//
// Two wire shapes arrive here (same preservation contract, one routing
// decision in changesToFiles):
//   - localization-shaped `data` (carries gl:languageCode) — the edit path
//     (concept-browser concept-form.ts); renders one localization doc.
//   - concept-doc-shaped `data` (carries gl:localizedConcept) — the NEW
//     -localization path of the translate slice (concept-browser#274,
//     lib/editor/translate.ts translationPayload): adding a member to the
//     localization map is a concept-level change, so the payload carries
//     the WHOLE wire concept (identifier + localizedConcept map with every
//     language, the target one seeded in); renders the full v3 multi-doc
//     file (managed-concept head doc + one localization doc per language).
//
// This module translates that wire shape into real dataset-file content
// (glossarist v3 managed-concept YAML, the multi-doc format written by
// ConceptSerializer.toManagedYaml / glossarist-ruby's V3::ConceptDocument)
// so that a proposal's PR carries actual file writes instead of a raw
// payload dump.
//
// Scope guard (the documented bridge slice): this is the ONE sanctioned
// UI-boundary translation — a literal, visible mapping table between the
// browser's gl:-prefixed JSON-LD wire format (concept-browser
// scripts/lib/jsonld-emitter.ts is its emitter; this is the inverse) and
// the v3 YAML author format. The glossarist model classes are NOT used
// here, for the same reason concept-form.ts does not use them: they
// round-trip the native shape and would drop the gl:-prefixed fields the
// preservation contract must keep. No new npm dependencies; the YAML
// serializer below is a minimal deterministic writer for the exact subset
// this module emits (scalar strings, arrays of objects, nested objects).
//
// Preservation contract (mirrors concept-browser's concept-form.ts
// applyLocalization):
//   - every wire key with a writable v3 home (the tables below) is
//     translated into the dataset-file shape the oimlsmart/vocab build and
//     validator read: concept-level gl:domain → data.domains (concept
//     references), gl:source → sources, gl:schemaVersion → the head doc's
//     top-level schema_version, gl:partitiveRelations / gl:genericRelations
//     → the head doc's top-level partitive_relations / generic_relations,
//     gl:related → the head doc's top-level related;
//   - unknown gl:* keys pass through UNTOUCHED under their wire key —
//     nothing the editor sent is silently dropped;
//   - derived-only wire keys (gl:references — a build-time projection of
//     the inline {{...}} mentions; no dataset author writes it, ingest
//     re-derives it) are dropped: the dataset file is the source of truth
//     and must not carry a read-model artifact;
//   - JSON-LD envelope keys (@id, @type, @context) are dropped: they are
//     read-model artifacts (reconstructible from register + concept +
//     language), not dataset content.
//
// Document identities: a v3 dataset concept file carries its storage ids
// top-level on each document (`id:` on the managed doc and on every
// localization doc; data.localized_concepts maps language → localization
// id). The wire document does not carry them, so `changesToFiles` takes an
// optional `identities` map (keyed by concept identifier), recovered from
// the served dataset YAML of the current build (see src/served-build.ts and
// conceptIdentityFromYaml below). Without it the identifier is the
// placeholder id (deterministic, pre-existing behavior).

/** One editor change as submitted through POST /v1/proposals. */
export interface EditorChange {
  op?: unknown;
  uuid?: unknown;
  data?: unknown;
}

/** A dataset file a proposal's PR should write. */
export interface ChangeFile {
  path: string;
  content: string;
}

/**
 * Storage identities of an existing dataset concept document: the managed
 * concept document id and the localization document ids keyed by language
 * code — the top-level `id:` of each document in the dataset YAML source.
 */
export interface ConceptIdentity {
  id?: string;
  localizations?: Record<string, string>;
}

/** Options for changesToFiles. */
export interface RenderOptions {
  /** Per-concept identities keyed by the change's uuid (concept identifier).
   *  When present, the rendered documents carry these ids (and the head
   *  doc's localized_concepts map points at the localization ids); when
   *  absent the concept identifier is the placeholder id. */
  identities?: Readonly<Record<string, ConceptIdentity>>;
}

// ---------------------------------------------------------------------------
// Localization mapping table — wire key → v3 YAML key. THE table: everything
// the editor can send that has a writable home in the localization document's
// `data` mapping. Order here is output order (deterministic serialization).
// ---------------------------------------------------------------------------
const LOCALIZATION_KEY_MAP: Readonly<Record<string, string>> = {
  "gl:languageCode": "language_code",
  "gl:entryStatus": "entry_status",
  "gl:definition": "definition",
  "gl:notes": "notes",
  "gl:annotations": "annotations",
  "gl:examples": "examples",
  "gl:designation": "terms",
  "gl:source": "sources",
  "gl:dates": "dates",
  "gl:classification": "classification",
  "gl:reviewType": "review_type",
  "gl:script": "script",
  "gl:system": "system",
  "gl:domain": "domain",
  "gl:release": "release",
  "gl:reviewDate": "review_date",
  "gl:reviewDecisionDate": "review_decision_date",
  "gl:reviewDecisionEvent": "review_decision_event",
  "gl:reviewStatus": "review_status",
  "gl:reviewDecision": "review_decision",
  "gl:reviewDecisionNotes": "review_decision_notes",
  "gl:lineageSourceSimilarity": "lineage_source_similarity",
};

/**
 * Derived-only wire keys: `gl:references` in the wire is a build-time
 * projection of the inline `{{...}}` mentions inside definition/notes/
 * examples content (concept-browser's extractInlineRefs) — no dataset
 * author writes a `references:` field. The authoritative carriers
 * translate verbatim and ingest re-derives the projection, so the wire
 * value is dropped rather than written into the dataset YAML.
 */
const DERIVED_ONLY_WIRE_KEYS = new Set(["gl:references"]);

const PASS_THROUGH_PREFIX = "gl:";

// Concept-level wire keys — the whole-concept-doc shape (translate slice
// #274) carries these on the concept object itself.
const IDENTIFIER_WIRE_KEY = "gl:identifier";
const LOCALIZED_CONCEPT_WIRE_KEY = "gl:localizedConcept";
const CONCEPT_STATUS_WIRE_KEY = "gl:status";
const RELATED_WIRE_KEY = "gl:related";
const LANGUAGE_CODE_WIRE_KEY = "gl:languageCode";
const SCHEMA_VERSION_WIRE_KEY = "gl:schemaVersion";
const PARTITIVE_WIRE_KEY = "gl:partitiveRelations";
const GENERIC_WIRE_KEY = "gl:genericRelations";

// Concept-level wire keys with a dataset home in the head document's `data`
// mapping (the value is converted like any managed collection):
//   gl:domain [{gl:conceptId, gl:source, gl:refType, gl:urn}]
//     → domains [{concept_id, source, ref_type, urn}]
//   gl:source [{gl:sourceType, gl:origin: {gl:ref, gl:locality}}]
//     → sources [{type, origin: {ref, locality: {type, reference_from}}}]
const CONCEPT_DATA_KEY_MAP: Readonly<Record<string, string>> = {
  "gl:domain": "domains",
  "gl:source": "sources",
};

/** JSON-LD envelope keys — read-model artifacts, dropped. */
const ENVELOPE_KEYS = new Set(["@id", "@type", "@context"]);

/**
 * Entry-level key overrides where the mechanical gl:-strip would land on
 * the wrong YAML name. Everything else inside entries is generic
 * de-prefix + camelCase→snake_case.
 */
const ENTRY_KEY_MAP: Readonly<Record<string, string>> = {
  "gl:dateType": "type", // YamlDate.type
  "gl:sourceType": "type", // YamlSource.type
  "gl:sourceStatus": "status", // YamlSource.status
  "gl:localityType": "type", // locality.type
  "gl:relationshipType": "type", // designation-related YamlRelation.type
  "gl:term": "designation", // the designation string itself (YamlTerm.designation)
};

/** Wire `@type` → v3 `terms[].type` for designations (inverse of termToDesignation). */
const DESIGNATION_TYPE_MAP: Readonly<Record<string, string>> = {
  "gl:Expression": "expression",
  "gl:Abbreviation": "abbreviation",
  "gl:Symbol": "symbol",
  "gl:LetterSymbol": "letter_symbol",
  "gl:GraphicalSymbol": "graphical_symbol",
  "gl:Designation": "designation",
};

function camelToSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

/** Output key for one wire key inside a managed entry (override table
 *  first, then generic gl:-strip + camelCase→snake_case). */
function outputKey(key: string): string {
  return ENTRY_KEY_MAP[key] ?? (key.startsWith(PASS_THROUGH_PREFIX) ? camelToSnake(key.slice(PASS_THROUGH_PREFIX.length)) : key);
}

/**
 * Recursive wire → YAML conversion for values inside managed collections.
 * Drops the JSON-LD envelope keys, applies the entry-level overrides, and
 * generically de-prefixes/snake_cases every remaining gl: key — which
 * covers normative_status, grammar_info (+ gender/number/part_of_speech),
 * geographical_area, term_type, usage_info, field_of_application,
 * reference_from/reference_to, sourced_from, etc. Non-gl sibling keys
 * inside entries are preserved as-is.
 */
function convertManagedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(convertManagedValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (ENVELOPE_KEYS.has(key)) continue;
      out[outputKey(key)] = convertManagedValue(val);
    }
    return out;
  }
  return value;
}

/** Designation entries are the one place wire `@type` becomes YAML `type`. */
function convertDesignation(entry: unknown): unknown {
  if (entry === null || typeof entry !== "object") return entry;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(entry)) {
    if (ENVELOPE_KEYS.has(key)) {
      if (key === "@type") {
        const wire = String(val);
        out.type = DESIGNATION_TYPE_MAP[wire] ?? camelToSnake(wire.replace(/^gl:/, ""));
      }
      continue;
    }
    out[outputKey(key)] = convertManagedValue(val);
  }
  return out;
}

/** Content collections (DetailedDefinition entries): definition, notes,
 *  examples, annotations. */
const CONTENT_WIRE_KEYS = new Set(["gl:definition", "gl:notes", "gl:examples", "gl:annotations"]);

/**
 * A content entry (`gl:definition` / `gl:notes` / `gl:examples` /
 * `gl:annotations` member): `gl:content` → content, the entry type
 * (`gl:hasDefinitionType` — a bare enum value like `intensional` or the
 * definition-type taxonomy IRI; `definition_type` / `definitionType` are
 * the compact spellings the SPA's model-bridge accepts) → `type` (IRI
 * reduced to its last path segment), entry-level `gl:source` → `sources`
 * (a ConceptSource list — the generic conversion would land it on the
 * singular `source`). Everything else converts generically.
 */
function convertContentEntry(entry: unknown): unknown {
  if (!isPlainObject(entry)) return convertManagedValue(entry);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(entry)) {
    if (ENVELOPE_KEYS.has(key)) continue;
    if (key === "gl:hasDefinitionType" || key === "definition_type" || key === "definitionType") {
      if (typeof val === "string" && val.trim() !== "") {
        const raw = val.trim();
        out.type = raw.includes("/") ? raw.split("/").filter(Boolean).pop() : raw;
      }
    } else if (key === "gl:source") {
      out.sources = convertManagedValue(val);
    } else {
      out[outputKey(key)] = convertManagedValue(val);
    }
  }
  return out;
}

/**
 * `gl:partitiveRelations` → v3 `partitive_relations` entries. Only the two
 * containers differ from the generic conversion: `gl:hasPartitive` →
 * `partitives`, `gl:hasPlurality` → `plurality` (its members convert
 * generically to `{ref, presence, count, certainty, multiplicity,
 * is_delimiting, delimiting_characteristic}`).
 */
function convertPartitiveRelation(entry: unknown): unknown {
  if (!isPlainObject(entry)) return convertManagedValue(entry);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(entry)) {
    if (ENVELOPE_KEYS.has(key)) continue;
    if (key === "gl:hasPartitive") out.partitives = convertManagedValue(val);
    else if (key === "gl:hasPlurality") out.plurality = convertManagedValue(val);
    else out[outputKey(key)] = convertManagedValue(val);
  }
  return out;
}

/** `gl:genericRelations` → v3 `generic_relations` entries (`gl:hasGeneric`
 *  → `members`; the rest converts generically). */
function convertGenericRelation(entry: unknown): unknown {
  if (!isPlainObject(entry)) return convertManagedValue(entry);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(entry)) {
    if (ENVELOPE_KEYS.has(key)) continue;
    if (key === "gl:hasGeneric") out.members = convertManagedValue(val);
    else out[outputKey(key)] = convertManagedValue(val);
  }
  return out;
}

/**
 * gl:-prefixed JSON-LD localization → glossarist v3 concept-document hash
 * (snake_case accepted by the glossarist model):
 *   { data: { definition: [{content}], terms: [{designation,
 *            normative_status, type, ...}], language_code, entry_status,
 *            ... }, date_accepted?, id: <localization id> }
 *
 * `date_accepted` is lifted from the accepted entry of gl:dates (the
 * glossarist Concept model's top-level home for it).
 *
 * `uuid` is the identity the proposal carries for the changed concept;
 * `data` is the gl:-prefixed localization object exactly as the editor
 * submits it (e.g. the eng entry of `gl:localizedConcept` in a static
 * concept JSON such as vim-2012's concepts/1.1.json). `docId` is the
 * localization's stored document id when known (from the served dataset
 * YAML; the concept identifier is the placeholder fallback).
 */
export function wireLocalizationToConceptDoc(uuid: string, data: unknown, docId?: string): Record<string, unknown> {
  const wire = (data ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  // Managed fields, in table order.
  for (const [wireKey, yamlKey] of Object.entries(LOCALIZATION_KEY_MAP)) {
    if (!(wireKey in wire)) continue;
    const value = wire[wireKey];
    if (wireKey === "gl:designation" && Array.isArray(value)) out[yamlKey] = value.map(convertDesignation);
    else if (CONTENT_WIRE_KEYS.has(wireKey) && Array.isArray(value)) out[yamlKey] = value.map(convertContentEntry);
    else out[yamlKey] = convertManagedValue(value);
  }

  // Unknown gl:* keys pass through untouched, wire order; derived-only
  // projections (gl:references) are dropped.
  for (const [key, value] of Object.entries(wire)) {
    if (key in LOCALIZATION_KEY_MAP || ENVELOPE_KEYS.has(key) || DERIVED_ONLY_WIRE_KEYS.has(key)) continue;
    out[key] = value;
  }

  // The document-level `date_accepted` is the accepted entry of the
  // localization's dates (the glossarist Concept model's top-level home).
  const dates = Array.isArray(out.dates) ? out.dates : [];
  const accepted = dates.find(
    (d): d is { type: unknown; date: string } => isPlainObject(d) && d.type === "accepted" && typeof d.date === "string",
  );
  const doc: Record<string, unknown> = { data: out };
  if (accepted) doc.date_accepted = accepted.date;
  doc.id = docId ?? uuid;
  return doc;
}

/**
 * gl:-prefixed JSON-LD WHOLE CONCEPT DOC → the full v3 multi-doc content
 * for `concepts/<identifier>.yaml`, in document order:
 *   [0] the managed-concept head doc:
 *         { data: { identifier, localized_concepts: {<lang>: <loc id>},
 *                   domains, sources, ...pass-through concept fields },
 *           status (when the payload carries gl:status),
 *           id (when the concept's identity is known),
 *           related? (gl:related), partitive_relations?,
 *           generic_relations?,
 *           schema_version }
 *   [1..] one localization doc per `gl:localizedConcept` member, each
 *         rendered by wireLocalizationToConceptDoc — { data, id: <loc id> }.
 *
 * `data` is the wire concept exactly as the editor loads/serves it (the
 * translate slice submits the full wire concept with the seeded target
 * language added to gl:localizedConcept; the alignment proposal appends
 * gl:related to the served wire document). @id/@type/@context bookkeeping
 * is dropped. Wire keys with a dataset home:
 *   - gl:identifier → data.identifier;
 *   - gl:localizedConcept → data.localized_concepts (language →
 *     localization document id) + one localization document per member;
 *   - gl:domain → data.domains, gl:source → data.sources (managed
 *     collections, converted key-for-key);
 *   - gl:status → the head doc's top-level status;
 *   - gl:schemaVersion → the head doc's top-level schema_version
 *     (default "3");
 *   - gl:related → top-level related (the V3::ManagedConcept home), in the
 *     dataset relation shape ({type, ref: {source, id}, content?});
 *   - gl:partitiveRelations → top-level partitive_relations,
 *     gl:genericRelations → top-level generic_relations;
 *   - unknown future gl:* keys pass through UNTOUCHED under their wire key
 *     inside the head doc's data (same rule as the localization renderer).
 *
 * `identity` names the concept's stored document ids when known (see
 * ConceptIdentity): the head doc `id`, the localized_concepts map values
 * and each localization doc `id`.
 */
export function wireConceptToConceptDoc(data: unknown, identity?: ConceptIdentity): Record<string, unknown>[] {
  const wire = (data ?? {}) as Record<string, unknown>;
  const identifier = String(wire[IDENTIFIER_WIRE_KEY] ?? "").trim();
  if (!identifier) {
    throw new Error("wireConceptToConceptDoc: whole-concept payload carries no gl:identifier — the concept file cannot name the concept");
  }
  const localizations = wire[LOCALIZED_CONCEPT_WIRE_KEY];
  if (!isPlainObject(localizations) || Object.keys(localizations).length === 0) {
    throw new Error(`wireConceptToConceptDoc: concept ${identifier} carries no gl:localizedConcept map — there is no localization to render`);
  }

  const localizedConcepts: Record<string, string> = {};
  const localizationDocs: Record<string, unknown>[] = [];
  for (const [lang, loc] of Object.entries(localizations)) {
    if (!isPlainObject(loc)) {
      throw new Error(`wireConceptToConceptDoc: localization "${lang}" of concept ${identifier} is not an object`);
    }
    const carried = loc[LANGUAGE_CODE_WIRE_KEY];
    if (carried !== undefined && String(carried) !== lang) {
      throw new Error(`wireConceptToConceptDoc: localization "${lang}" of concept ${identifier} carries gl:languageCode "${String(carried)}" — the map key and the language code must agree`);
    }
    const locId = identity?.localizations?.[lang];
    // The map key names the language even when the member omits
    // gl:languageCode (shallow copy — the wire input is never mutated).
    localizationDocs.push(wireLocalizationToConceptDoc(identifier, carried === undefined ? { ...loc, [LANGUAGE_CODE_WIRE_KEY]: lang } : loc, locId));
    localizedConcepts[lang] = locId ?? identifier;
  }

  // Concept-level top-level relation lists: an array renders as the head
  // doc's top-level list; a non-array value stays a data pass-through.
  const relatedWire = Array.isArray(wire[RELATED_WIRE_KEY]) ? wire[RELATED_WIRE_KEY] as unknown[] : undefined;
  const partitiveWire = Array.isArray(wire[PARTITIVE_WIRE_KEY]) ? wire[PARTITIVE_WIRE_KEY] as unknown[] : undefined;
  const genericWire = Array.isArray(wire[GENERIC_WIRE_KEY]) ? wire[GENERIC_WIRE_KEY] as unknown[] : undefined;

  // Head-doc data: managed identity first, then the data-mapped and
  // pass-through concept fields in wire order.
  const headData: Record<string, unknown> = { identifier, localized_concepts: localizedConcepts };
  for (const [key, value] of Object.entries(wire)) {
    if (
      key === IDENTIFIER_WIRE_KEY ||
      key === LOCALIZED_CONCEPT_WIRE_KEY ||
      key === CONCEPT_STATUS_WIRE_KEY ||
      key === SCHEMA_VERSION_WIRE_KEY ||
      (key === RELATED_WIRE_KEY && relatedWire !== undefined) ||
      (key === PARTITIVE_WIRE_KEY && partitiveWire !== undefined) ||
      (key === GENERIC_WIRE_KEY && genericWire !== undefined) ||
      ENVELOPE_KEYS.has(key) ||
      DERIVED_ONLY_WIRE_KEYS.has(key)
    ) continue;
    const dataKey = CONCEPT_DATA_KEY_MAP[key];
    headData[dataKey ?? key] = dataKey !== undefined ? convertManagedValue(value) : value;
  }
  const head: Record<string, unknown> = { data: headData };
  if (CONCEPT_STATUS_WIRE_KEY in wire) head.status = wire[CONCEPT_STATUS_WIRE_KEY];
  if (identity?.id) head.id = identity.id;
  if (relatedWire !== undefined) head.related = relatedWire.map(convertManagedValue);
  if (partitiveWire !== undefined) head.partitive_relations = partitiveWire.map(convertPartitiveRelation);
  if (genericWire !== undefined) head.generic_relations = genericWire.map(convertGenericRelation);
  const schemaVersion = wire[SCHEMA_VERSION_WIRE_KEY];
  head.schema_version = typeof schemaVersion === "string" || typeof schemaVersion === "number" ? String(schemaVersion) : "3";

  return [head, ...localizationDocs];
}

/** One YAML scalar as written by the dataset files (quoted or plain). */
function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return value.replace(/\s+#.*$/, "");
}

/**
 * Extract the document ids from a v3 dataset concept YAML source (the
 * served `concepts/<uuid>.yaml` copy of the build): document 0's top-level
 * `id:` is the managed concept id; every following document's `id:` is
 * that localization's id, keyed by its language_code (top-level or nested
 * under `data:`). A column-0 line scan: only top-level keys are read, and
 * block scalar content (definitions, notes) is always indented, so its
 * text cannot produce false matches.
 */
export function conceptIdentityFromYaml(yamlText: string): ConceptIdentity {
  const docs: { id?: string; lang?: string }[] = [];
  let doc: { id?: string; lang?: string } | null = null;
  let inData = false;
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^---\s*$/.test(line)) {
      doc = {};
      docs.push(doc);
      inData = false;
      continue;
    }
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (!doc) {
      doc = {};
      docs.push(doc);
    }
    if (!/^\s/.test(line)) {
      inData = false;
      const top = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s+(.*?))?\s*$/.exec(line);
      if (!top) continue;
      const [, key, rawValue] = top;
      if (key === "data") {
        inData = true;
      } else if (key === "id" && rawValue !== undefined) {
        doc.id = unquoteYamlScalar(rawValue);
      } else if (key === "language_code" && rawValue !== undefined) {
        doc.lang = unquoteYamlScalar(rawValue);
      }
      continue;
    }
    if (inData) {
      const nested = /^ {2}([A-Za-z_][A-Za-z0-9_]*):\s+(.+?)\s*$/.exec(line);
      if (nested && nested[1] === "language_code") doc.lang = unquoteYamlScalar(nested[2]!);
    }
  }
  const identity: ConceptIdentity = {};
  if (docs.length === 0) return identity;
  if (docs[0]!.id) identity.id = docs[0]!.id;
  const localizations: Record<string, string> = {};
  for (const d of docs.slice(1)) {
    if (d.lang && d.id) localizations[d.lang] = d.id;
  }
  if (Object.keys(localizations).length > 0) identity.localizations = localizations;
  return identity;
}

/**
 * Changes → dataset files. Each update change renders one concept file at
 * `concepts/<uuid>.yaml` (dataset files are named by concept identifier).
 *
 * The one routing decision — payload shape:
 *   - `data` carrying `gl:localizedConcept` is the whole-concept-doc
 *     shape (translate slice #274; the alignment proposal) →
 *     wireConceptToConceptDoc renders the full multi-doc file (head doc +
 *     one localization doc per language).
 *   - anything else is a single-localization payload → the original
 *     path: v3 multi-doc of the concept document (doc 0 — identifier +
 *     localized_concepts map) followed by the localization document
 *     (doc 1); a payload with no gl:languageCode is refused loudly.
 *     (POST /v1/proposals merges such a payload into the concept's served
 *     wire document before rendering — see src/proposals.ts — so a real
 *     dataset edit renders the whole concept, not a two-document stub.)
 *
 * Identities: `options.identities` supplies each concept's stored document
 * ids (managed id + localization ids) recovered from the served dataset
 * YAML; the rendered file carries them (top-level `id:` on the head doc and
 * on every localization doc, and the head doc's localized_concepts map
 * values). Without an identity the concept identifier is the placeholder
 * id (deterministic, pre-existing behavior). Whole-concept-doc payloads
 * carry their own gl:identifier — a change whose uuid disagrees with it is
 * refused rather than written under the wrong name.
 */
export function changesToFiles(changes: ReadonlyArray<EditorChange>, options: RenderOptions = {}): ChangeFile[] {
  return changes.map((change) => {
    const op = String(change.op ?? "");
    if (op !== "update") {
      throw new Error(`changesToFiles: unsupported op "${op}" — only "update" changes render to dataset files today`);
    }
    const uuid = String(change.uuid ?? "").trim();
    if (!uuid) throw new Error("changesToFiles: change carries no uuid (concept identifier)");

    const wire = isPlainObject(change.data) ? change.data : {};
    const identity = options.identities?.[uuid];
    let docs: Record<string, unknown>[];
    if (LOCALIZED_CONCEPT_WIRE_KEY in wire) {
      const identifier = String(wire[IDENTIFIER_WIRE_KEY] ?? "").trim();
      if (identifier !== uuid) {
        throw new Error(`changesToFiles: change uuid "${uuid}" does not match the payload's gl:identifier "${identifier}" — refusing to write concept ${identifier || "(none)"} into ${uuid}'s file`);
      }
      docs = wireConceptToConceptDoc(wire, identity);
    } else {
      const rawLang = wire[LANGUAGE_CODE_WIRE_KEY];
      const lang = typeof rawLang === "string" ? rawLang.trim() : "";
      if (!lang) {
        throw new Error(`changesToFiles: localization for concept ${uuid} carries no gl:languageCode — the concept file cannot name the language`);
      }
      const locId = identity?.localizations?.[lang];
      const doc = wireLocalizationToConceptDoc(uuid, change.data, locId);
      const conceptDoc: Record<string, unknown> = {
        data: { identifier: uuid, localized_concepts: { [lang]: locId ?? uuid } },
      };
      if (identity?.id) conceptDoc.id = identity.id;
      conceptDoc.schema_version = "3";
      docs = [conceptDoc, doc];
    }
    return { path: `concepts/${uuid}.yaml`, content: multiDocumentYaml(docs) };
  });
}

// ---------------------------------------------------------------------------
// Minimal deterministic YAML writer — for the exact subset this module
// emits: mappings, arrays (indentless dashes, the glossarist house style),
// nested objects, and scalars. Single-quote style with '' escaping (the
// dataset convention: `identifier: '1.1'`); multi-line strings become block
// literals; exotic strings (leading whitespace, CR, 2+ trailing newlines,
// indented lines) fall back to JSON double-quoted escapes, which are valid
// YAML double-quoted scalars. Same input → same string, always.
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Conservative plain-safe check — anything not matching renders quoted. */
function isPlainSafe(s: string): boolean {
  if (s === "" || /\s$/.test(s) || /\n|\r|\t/.test(s)) return false;
  if (!/^[A-Za-z0-9_][A-Za-z0-9_ ./<>()+-]*$/.test(s)) return false;
  if (/^(?:true|false|yes|no|on|off|null|~)$/i.test(s)) return false;
  if (/^[-+]?(\d[\d_]*(\.\d[\d_]*)?|\.\d[\d_]*)([eE][-+]?\d+)?$/.test(s)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return false; // date-like — stays quoted, never a timestamp node
  return true;
}

/** Single-quoted scalar with YAML '' escaping (the dataset convention). */
function quoted(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** JSON double-quoted escapes are valid YAML double-quoted scalars. */
function exotic(s: string): string {
  return JSON.stringify(s);
}

/**
 * Block literal for well-formed multi-line strings: no leading
 * whitespace/newline, no CR, at most one trailing newline, and no line
 * starting with whitespace (indentation ambiguity). Returns null when the
 * string needs the exotic fallback.
 */
function blockLiteral(s: string, indent: number): string | null {
  if (/^[\s]/.test(s) || /\r/.test(s) || /\n\n$/.test(s)) return null;
  const lines = s.split("\n");
  for (const line of lines) {
    if (line.length > 0 && /^[ \t]/.test(line)) return null;
  }
  const header = s.endsWith("\n") ? "|" : "|-";
  const body = s.endsWith("\n") ? lines.slice(0, -1) : lines;
  const pad = " ".repeat(indent + 2);
  // Blank lines stay truly empty — padding them would leave trailing
  // whitespace in the dataset file (and in every diff touching the block).
  return [header, ...body.map((l) => (l === "" ? "" : pad + l))].join("\n");
}

function yamlScalar(value: unknown, indent: number): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const s = String(value);
  if (s.includes("\n")) return blockLiteral(s, indent) ?? exotic(s);
  if (isPlainSafe(s)) return s;
  return quoted(s);
}

function yamlKey(key: string): string {
  return /^[A-Za-z0-9_]+$/.test(key) ? key : quoted(key);
}

function yamlMapping(obj: Record<string, unknown>, indent: number): string {
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const k = yamlKey(key);
    if (isPlainObject(value)) {
      if (Object.keys(value).length === 0) lines.push(`${pad}${k}: {}`);
      else {
        lines.push(`${pad}${k}:`);
        // Strip exactly one trailing newline — trimEnd would also eat
        // trailing spaces on a block literal's final content line.
        lines.push(yamlMapping(value, indent + 2).replace(/\n$/, ""));
      }
    } else if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${pad}${k}: []`);
      else {
        lines.push(`${pad}${k}:`);
        lines.push(yamlSequence(value, indent).replace(/\n$/, ""));
      }
    } else {
      lines.push(`${pad}${k}: ${yamlScalar(value, indent)}`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Indentless sequences (dash at the parent's indent — glossarist house style). */
function yamlSequence(items: unknown[], indent: number): string {
  const pad = " ".repeat(indent);
  return items
    .map((item) => {
      if ((isPlainObject(item) && Object.keys(item).length > 0) || Array.isArray(item)) {
        const nested = isPlainObject(item) ? yamlMapping(item, indent + 2) : yamlSequence(item, indent + 2);
        const lines = nested.replace(/\n$/, "").split("\n");
        lines[0] = pad + "- " + lines[0].slice(indent + 2);
        return lines.join("\n");
      }
      return pad + "- " + yamlScalar(item, indent + 2);
    })
    .join("\n") + "\n";
}

/** One YAML document (a root mapping) with its trailing newline. */
export function yamlDocument(doc: Record<string, unknown>): string {
  return yamlMapping(doc, 0);
}

/** Multi-doc YAML — each document under a `---` header (v3 concept-file layout). */
export function multiDocumentYaml(docs: ReadonlyArray<Record<string, unknown>>): string {
  return docs.map((doc) => "---\n" + yamlDocument(doc)).join("");
}
