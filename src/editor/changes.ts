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
//   - every localization key with a writable v3 home (the table below)
//     is translated;
//   - unknown gl:* keys and derived-only keys (gl:references) pass
//     through UNTOUCHED under their wire key — nothing the editor sent
//     is silently dropped;
//   - JSON-LD envelope keys (@id, @type, @context) are dropped: they are
//     read-model artifacts (reconstructible from register + concept +
//     language), not dataset content.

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
 * Known but derived-only: `gl:references` in the wire is a build-time
 * projection of the inline `{{...}}` mentions inside definition/notes/
 * examples content (concept-browser's extractInlineRefs) — no dataset
 * author writes a `references:` field. The authoritative carriers
 * translate verbatim and ingest re-derives the projection, so the wire
 * value passes through untouched rather than being synthesized into YAML.
 */
const PASS_THROUGH_PREFIX = "gl:";

// Concept-level wire keys — the whole-concept-doc shape (translate slice
// #274) carries these on the concept object itself.
const IDENTIFIER_WIRE_KEY = "gl:identifier";
const LOCALIZED_CONCEPT_WIRE_KEY = "gl:localizedConcept";
const CONCEPT_STATUS_WIRE_KEY = "gl:status";
const RELATED_WIRE_KEY = "gl:related";
const LANGUAGE_CODE_WIRE_KEY = "gl:languageCode";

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
      const mapped = ENTRY_KEY_MAP[key] ?? (key.startsWith(PASS_THROUGH_PREFIX) ? camelToSnake(key.slice(PASS_THROUGH_PREFIX.length)) : key);
      out[mapped] = convertManagedValue(val);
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
    const mapped = ENTRY_KEY_MAP[key] ?? (key.startsWith(PASS_THROUGH_PREFIX) ? camelToSnake(key.slice(PASS_THROUGH_PREFIX.length)) : key);
    out[mapped] = convertManagedValue(val);
  }
  return out;
}

/**
 * gl:-prefixed JSON-LD localization → glossarist v3 concept-document hash
 * (snake_case accepted by the glossarist model):
 *   { data: { definition: [{content}], terms: [{designation,
 *            normative_status, type, ...}], language_code, entry_status,
 *            ... }, id: <localization id>, schema_version: "3" }
 *
 * `uuid` is the identity the proposal carries for the changed concept;
 * `data` is the gl:-prefixed localization object exactly as the editor
 * submits it (e.g. the eng entry of `gl:localizedConcept` in a static
 * concept JSON such as vim-2012's concepts/1.1.json).
 */
export function wireLocalizationToConceptDoc(uuid: string, data: unknown): Record<string, unknown> {
  const wire = (data ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  // Managed fields, in table order.
  for (const [wireKey, yamlKey] of Object.entries(LOCALIZATION_KEY_MAP)) {
    if (!(wireKey in wire)) continue;
    const value = wire[wireKey];
    out[yamlKey] = wireKey === "gl:designation" && Array.isArray(value) ? value.map(convertDesignation) : convertManagedValue(value);
  }

  // Unknown gl:* and derived-only keys pass through untouched, wire order.
  for (const [key, value] of Object.entries(wire)) {
    if (key in LOCALIZATION_KEY_MAP || ENVELOPE_KEYS.has(key)) continue;
    out[key] = value;
  }

  return { data: out, id: uuid, schema_version: "3" };
}

/**
 * gl:-prefixed JSON-LD WHOLE CONCEPT DOC → the full v3 multi-doc content
 * for `concepts/<identifier>.yaml`, in document order:
 *   [0] the managed-concept head doc:
 *         { data: { identifier, localized_concepts: {<lang>: <id>},
 *                   ...pass-through concept fields },
 *           status (when the payload carries gl:status),
 *           schema_version: "3" }
 *   [1..] one localization doc per `gl:localizedConcept` member, each
 *         rendered by wireLocalizationToConceptDoc — { data, id:
 *         <identifier>, schema_version: "3" } — the exact conventions the
 *         single-localization path uses (localization docs keyed by the
 *         concept identifier; glossarist derives the storage UUIDs at
 *         ingest).
 *
 * `data` is the wire concept exactly as the translate slice submits it
 * (translationPayload: the full wire concept with the seeded target
 * language added to gl:localizedConcept). @id/@type/@context bookkeeping
 * is dropped; gl:identifier names the head doc's identifier; gl:status
 * moves to the head doc's document-level `status` (the V3::ManagedConcept
 * home); gl:related moves to the head doc's top-level `related:` in the
 * dataset relation shape (`{type, ref: {source, id}, content?, target?}` —
 * the wire entry through the same de-prefix/snake_case conversion the
 * localization renderer applies, e.g. gl:relationshipType → type,
 * gl:ref.gl:source → ref.source, gl:ref.gl:id → ref.id); every other
 * concept-level field — known concept keys without a rendered home here
 * (gl:source, gl:domain, …) as well as unknown future gl:* keys — passes
 * through UNTOUCHED under its wire key inside the head doc's data (the
 * same preservation rule as the localization renderer).
 */
export function wireConceptToConceptDoc(data: unknown): Record<string, unknown>[] {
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
    // The map key names the language even when the member omits
    // gl:languageCode (shallow copy — the wire input is never mutated).
    localizationDocs.push(wireLocalizationToConceptDoc(identifier, carried === undefined ? { ...loc, [LANGUAGE_CODE_WIRE_KEY]: lang } : loc));
    localizedConcepts[lang] = identifier;
  }

  // The concept-level relations (`gl:related`): an array renders as the
  // head doc's top-level `related:` (the V3::ManagedConcept home) — the
  // wire entry converted through the same de-prefix/snake_case pass as the
  // localization entries. A non-array value stays a pass-through.
  const relatedWire = Array.isArray(wire[RELATED_WIRE_KEY]) ? wire[RELATED_WIRE_KEY] as unknown[] : undefined;

  // Head-doc data: managed identity first, pass-throughs in wire order.
  const headData: Record<string, unknown> = { identifier, localized_concepts: localizedConcepts };
  for (const [key, value] of Object.entries(wire)) {
    if (
      key === IDENTIFIER_WIRE_KEY ||
      key === LOCALIZED_CONCEPT_WIRE_KEY ||
      key === CONCEPT_STATUS_WIRE_KEY ||
      (key === RELATED_WIRE_KEY && relatedWire !== undefined) ||
      ENVELOPE_KEYS.has(key)
    ) continue;
    headData[key] = value;
  }
  const head: Record<string, unknown> = { data: headData };
  if (CONCEPT_STATUS_WIRE_KEY in wire) head.status = wire[CONCEPT_STATUS_WIRE_KEY];
  if (relatedWire !== undefined) head.related = relatedWire.map(convertManagedValue);
  head.schema_version = "3";

  return [head, ...localizationDocs];
}

/**
 * Changes → dataset files. Each update change renders one concept file at
 * `concepts/<uuid>.yaml` (dataset files are named by concept identifier).
 *
 * The one routing decision — payload shape:
 *   - `data` carrying `gl:localizedConcept` is the whole-concept-doc
 *     shape (translate slice #274) → wireConceptToConceptDoc renders the
 *     full multi-doc file (head doc + one localization doc per language).
 *   - anything else is a single-localization payload → the original
 *     path: v3 multi-doc of the concept document (doc 0 — identifier +
 *     localized_concepts map) followed by the localization document
 *     (doc 1); a payload with no gl:languageCode is refused loudly.
 *
 * Identity honesty: the proposal payload carries only the concept
 * identifier, not the stored concept/localization UUIDs, so the written
 * concept doc omits `id` (glossarist derives a deterministic content UUID
 * at ingest) and the localization docs are keyed by the concept
 * identifier. Whole-concept-doc payloads carry their own gl:identifier —
 * a change whose uuid disagrees with it is refused rather than written
 * under the wrong name. If a payload later carries the storage UUIDs,
 * this is the one place to stamp them.
 */
export function changesToFiles(changes: ReadonlyArray<EditorChange>): ChangeFile[] {
  return changes.map((change) => {
    const op = String(change.op ?? "");
    if (op !== "update") {
      throw new Error(`changesToFiles: unsupported op "${op}" — only "update" changes render to dataset files today`);
    }
    const uuid = String(change.uuid ?? "").trim();
    if (!uuid) throw new Error("changesToFiles: change carries no uuid (concept identifier)");

    const wire = isPlainObject(change.data) ? change.data : {};
    let docs: Record<string, unknown>[];
    if (LOCALIZED_CONCEPT_WIRE_KEY in wire) {
      const identifier = String(wire[IDENTIFIER_WIRE_KEY] ?? "").trim();
      if (identifier !== uuid) {
        throw new Error(`changesToFiles: change uuid "${uuid}" does not match the payload's gl:identifier "${identifier}" — refusing to write concept ${identifier || "(none)"} into ${uuid}'s file`);
      }
      docs = wireConceptToConceptDoc(wire);
    } else {
      const doc = wireLocalizationToConceptDoc(uuid, change.data);
      const data = doc.data as Record<string, unknown>;
      const lang = typeof data.language_code === "string" ? data.language_code : "";
      if (!lang) {
        throw new Error(`changesToFiles: localization for concept ${uuid} carries no gl:languageCode — the concept file cannot name the language`);
      }
      const conceptDoc = {
        data: { identifier: uuid, localized_concepts: { [lang]: uuid } },
        schema_version: "3",
      };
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
  return [header, ...body.map((l) => pad + l)].join("\n");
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
