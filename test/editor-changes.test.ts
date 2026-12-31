// #47 slice 2b — the editor-changes translation: gl:-prefixed JSON-LD
// localization (and, since the translate slice, whole-concept-doc) payloads
// → glossarist v3 concept-document hashes → multi-doc dataset YAML.
// Pure module, pure tests: real fixtures, no doubles, no network.
import { describe, expect, it } from "vitest";
import { wireLocalizationToConceptDoc, wireConceptToConceptDoc, changesToFiles, conceptIdentityFromYaml, yamlDocument, multiDocumentYaml } from "../src/editor/changes.js";
import { parseNaiveYaml, parseNaiveMultiDoc } from "./fixtures/naive-yaml.js";
import { VIM_1_1_ENG } from "./fixtures/vim-1-1-eng.js";

const CONCEPT_ID = "1.1";

// ---------------------------------------------------------------------------
// wire → concept doc (the real vim-2012 1.1 eng localization)
// ---------------------------------------------------------------------------

describe("wireLocalizationToConceptDoc on the real vim-2012 1.1 eng fixture", () => {
  const doc = wireLocalizationToConceptDoc(CONCEPT_ID, VIM_1_1_ENG);
  const data = doc.data as Record<string, unknown>;

  it("stamps the v3 localization document envelope (data, date_accepted, id — no schema_version)", () => {
    expect(doc.id).toBe(CONCEPT_ID);
    expect(doc.date_accepted).toBe("2012-01-01T00:00:00+00:00");
    expect(Object.keys(doc)).toEqual(["data", "date_accepted", "id"]);
    expect(doc.schema_version).toBeUndefined();
  });

  it("maps language and entry status into data (snake_case)", () => {
    expect(data.language_code).toBe("eng");
    expect(data.entry_status).toBe("valid");
  });

  it("renders the designation as a v3 term with the designation key", () => {
    expect(data.terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "quantity" }]);
  });

  it("renders definitions and notes as content blocks, byte-exact", () => {
    const definitions = data.definition as { content: string }[];
    const notes = data.notes as { content: string }[];
    expect(definitions).toHaveLength(VIM_1_1_ENG["gl:definition"].length);
    expect(definitions[0]!.content).toBe(VIM_1_1_ENG["gl:definition"][0]!["gl:content"]);
    expect(notes).toHaveLength(VIM_1_1_ENG["gl:notes"].length);
    VIM_1_1_ENG["gl:notes"].forEach((note, i) => {
      expect(notes[i]!.content).toBe(note["gl:content"]);
    });
    // The AsciiDoc table note must survive exactly, newlines included.
    expect(notes[0]!.content).toContain('|===\n.2+| length, stem:[l] +');
    expect(notes[0]!.content.endsWith("|===\n")).toBe(true);
  });

  it("maps dates with the entry-level type override", () => {
    expect(data.dates).toEqual([{ type: "accepted", date: "2012-01-01T00:00:00+00:00" }]);
  });

  it("drops the JSON-LD envelope keys", () => {
    expect(data["@id"]).toBeUndefined();
    expect(data["@type"]).toBeUndefined();
    expect(data["gl:languageCode"]).toBeUndefined();
  });

  it("drops gl:references (the derived-only projection has no dataset home)", () => {
    expect(data["gl:references"]).toBeUndefined();
  });

  it("is a pure function — the wire input is not mutated", () => {
    const snapshot = JSON.stringify(VIM_1_1_ENG);
    wireLocalizationToConceptDoc(CONCEPT_ID, VIM_1_1_ENG);
    expect(JSON.stringify(VIM_1_1_ENG)).toBe(snapshot);
  });
});

describe("wireLocalizationToConceptDoc field coverage beyond the 1.1 fixture", () => {
  it("converts source entries with the source/locality overrides", () => {
    const wire = {
      "gl:languageCode": "eng",
      "gl:source": [
        {
          "@type": "gl:ConceptSource",
          "gl:sourceType": "authoritative",
          "gl:sourceStatus": "valid",
          "gl:modification": "reworded",
          "gl:origin": {
            "@type": "gl:Citation",
            "gl:ref": { "@type": "gl:Ref", "gl:source": "ISO 10241-1", "gl:id": "3.1", "gl:version": "2011" },
            "gl:locality": { "gl:localityType": "clause", "gl:referenceFrom": "3.1.2" },
            "gl:link": "https://example.org/ref",
          },
          "gl:sourcedFrom": [{ "@type": "gl:Citation", "gl:link": "https://example.org/see" }],
        },
      ],
    };
    const data = wireLocalizationToConceptDoc("s", wire).data as Record<string, unknown>;
    expect(data.sources).toEqual([
      {
        type: "authoritative",
        status: "valid",
        modification: "reworded",
        origin: {
          ref: { source: "ISO 10241-1", id: "3.1", version: "2011" },
          locality: { type: "clause", reference_from: "3.1.2" },
          link: "https://example.org/ref",
        },
        sourced_from: [{ link: "https://example.org/see" }],
      },
    ]);
  });

  it("converts designation extras (grammar info, abbreviation types) generically", () => {
    const wire = {
      "gl:languageCode": "eng",
      "gl:designation": [
        {
          "@type": "gl:Abbreviation",
          "gl:normativeStatus": "admitted",
          "gl:term": "radar",
          "gl:acronym": true,
          "gl:grammarInfo": [{ "gl:gender": "m", "gl:partOfSpeech": "noun", "gl:noun": true }],
          "gl:geographicalArea": "GB",
          "gl:related": [{ "gl:relationshipType": "abbreviated_form_for", "gl:ref": { "@type": "gl:ConceptRef", "gl:source": "ISO", "gl:id": "8.1" } }],
        },
        { "@type": "gl:LetterSymbol", "gl:normativeStatus": "preferred", "gl:term": "l", "gl:text": "l" },
      ],
    };
    const data = wireLocalizationToConceptDoc("d", wire).data as Record<string, unknown>;
    expect(data.terms).toEqual([
      {
        type: "abbreviation",
        normative_status: "admitted",
        designation: "radar",
        acronym: true,
        grammar_info: [{ gender: "m", part_of_speech: "noun", noun: true }],
        geographical_area: "GB",
        related: [{ type: "abbreviated_form_for", ref: { source: "ISO", id: "8.1" } }],
      },
      { type: "letter_symbol", normative_status: "preferred", designation: "l", text: "l" },
    ]);
  });

  it("converts content entries: gl:hasDefinitionType → type (bare value or taxonomy IRI) and entry gl:source → sources", () => {
    const wire = {
      "gl:languageCode": "eng",
      "gl:definition": [
        { "@type": "gl:DetailedDefinition", "gl:content": "A quantity.", "gl:hasDefinitionType": "intensional" },
        {
          "@type": "gl:DetailedDefinition",
          "gl:content": "A system.",
          "gl:hasDefinitionType": "https://www.glossarist.org/ontologies/taxonomies/definition-type/partitive",
        },
      ],
      "gl:notes": [
        {
          "@type": "gl:DetailedDefinition",
          "gl:content": "Note text.",
          "gl:hasDefinitionType": "intensional",
          "gl:source": [
            {
              "@type": "gl:ConceptSource",
              "gl:sourceType": "authoritative",
              "gl:sourceStatus": "modified",
              "gl:origin": { "@type": "gl:Citation", "gl:ref": { "@type": "gl:Ref", "gl:source": "ISO 9000:2015", "gl:id": "3.4.5" } },
            },
          ],
        },
      ],
    };
    const data = wireLocalizationToConceptDoc("x", wire).data as Record<string, unknown>;
    expect(data.definition).toEqual([
      { content: "A quantity.", type: "intensional" },
      { content: "A system.", type: "partitive" },
    ]);
    expect(data.notes).toEqual([
      {
        content: "Note text.",
        type: "intensional",
        sources: [{ type: "authoritative", status: "modified", origin: { ref: { source: "ISO 9000:2015", id: "3.4.5" } } }],
      },
    ]);
    // the generic path stays intact: an entry without type/sources is just content
    const plain = wireLocalizationToConceptDoc("y", { "gl:languageCode": "eng", "gl:definition": [{ "@type": "gl:DetailedDefinition", "gl:content": "Plain." }] });
    expect((plain.data as Record<string, unknown>).definition).toEqual([{ content: "Plain." }]);
  });

  it("maps the scalar localization fields (review family, classification, domain)", () => {
    const wire = {
      "gl:languageCode": "eng",
      "gl:classification": "classification-1",
      "gl:reviewType": "supersession",
      "gl:script": "Latn",
      "gl:system": "romanization",
      "gl:domain": ["section-1"],
      "gl:release": "2026",
      "gl:reviewDate": "2026-01-01",
      "gl:reviewDecisionDate": "2026-02-01",
      "gl:reviewDecisionEvent": "plenary",
      "gl:reviewStatus": "pending",
      "gl:reviewDecision": "accepted",
      "gl:reviewDecisionNotes": "noted",
      "gl:lineageSourceSimilarity": 3,
    };
    const data = wireLocalizationToConceptDoc("x", wire).data as Record<string, unknown>;
    expect(data).toEqual({
      language_code: "eng",
      classification: "classification-1",
      review_type: "supersession",
      script: "Latn",
      system: "romanization",
      domain: ["section-1"],
      release: "2026",
      review_date: "2026-01-01",
      review_decision_date: "2026-02-01",
      review_decision_event: "plenary",
      review_status: "pending",
      review_decision: "accepted",
      review_decision_notes: "noted",
      lineage_source_similarity: 3,
    });
  });

  it("preserves unknown gl:* fields untouched (future-proofing by construction)", () => {
    const wire = {
      "gl:languageCode": "eng",
      "gl:someFutureField": { nested: { deep: [1, 2] } },
    };
    const data = wireLocalizationToConceptDoc("u", wire).data as Record<string, unknown>;
    expect(data["gl:someFutureField"]).toEqual({ nested: { deep: [1, 2] } });
  });

  it("tolerates a missing data payload (empty data mapping)", () => {
    const doc = wireLocalizationToConceptDoc("e", undefined);
    expect(doc).toEqual({ data: {}, id: "e" });
  });
});

// ---------------------------------------------------------------------------
// wireConceptToConceptDoc — the whole-concept-doc shape (translate slice
// #274: translationPayload carries the full wire concept with the seeded
// target language added to gl:localizedConcept)
// ---------------------------------------------------------------------------

// The fra-added payload exactly as the translate slice emits it: the full
// wire concept (envelope bookkeeping included) with the eng localization
// verbatim and the fra seed placed under gl:localizedConcept.fra.
const WHOLE_CONCEPT_ADD_FRA = {
  "@context": "https://glossarist.org/ns/context.jsonld",
  "@id": "https://example.org/vocab/scratch/concept/1.1",
  "@type": "gl:Concept",
  "gl:identifier": "1.1",
  "gl:status": "valid",
  "gl:localizedConcept": {
    eng: VIM_1_1_ENG,
    fra: {
      "@id": "https://example.org/vocab/scratch/concept/1.1/fra",
      "@type": "gl:LocalizedConcept",
      "gl:languageCode": "fra",
      "gl:entryStatus": "valid",
      "gl:designation": [{ "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": "grandeur" }],
      "gl:definition": [
        { "@type": "gl:DetailedDefinition", "gl:content": "attribut d'un phénomène, d'un corps ou d'une substance, que l'on peut exprimer quantitativement par un nombre et une référence" },
      ],
    },
  },
};

describe("wireConceptToConceptDoc — whole-concept-doc rendering", () => {
  const docs = wireConceptToConceptDoc(WHOLE_CONCEPT_ADD_FRA);

  it("renders the head doc first, then one localization doc per language in wire order", () => {
    expect(docs).toHaveLength(3);
    const [, engDoc, fraDoc] = docs as Record<string, unknown>[];
    expect((engDoc!.data as Record<string, unknown>).language_code).toBe("eng");
    expect((fraDoc!.data as Record<string, unknown>).language_code).toBe("fra");
  });

  it("head doc carries identifier + the language-keyed localized_concepts map, values = the identifier", () => {
    const head = docs[0] as Record<string, unknown>;
    expect(head.data).toMatchObject({ identifier: "1.1", localized_concepts: { eng: "1.1", fra: "1.1" } });
    expect(head.schema_version).toBe("3");
  });

  it("head doc lifts gl:status to the document-level status (the V3::ManagedConcept home)", () => {
    expect(docs[0]!.status).toBe("valid");
    expect((docs[0]!.data as Record<string, unknown>)["gl:status"]).toBeUndefined();
  });

  it("drops the concept-level JSON-LD envelope (@context/@id/@type)", () => {
    const headData = docs[0]!.data as Record<string, unknown>;
    expect(headData["@context"]).toBeUndefined();
    expect(headData["@id"]).toBeUndefined();
    expect(headData["@type"]).toBeUndefined();
  });

  it("passes unknown concept-level gl:* fields through untouched under their wire key", () => {
    const payload = {
      ...WHOLE_CONCEPT_ADD_FRA,
      "gl:someFutureField": { nested: [1, 2] },
    };
    const headData = wireConceptToConceptDoc(payload)[0]!.data as Record<string, unknown>;
    expect(headData["gl:someFutureField"]).toEqual({ nested: [1, 2] });
  });

  it("lifts gl:related to the head doc's top-level related: in the v3 dataset relation shape", () => {
    const payload = {
      ...WHOLE_CONCEPT_ADD_FRA,
      "gl:related": [
        {
          "@type": "gl:RelatedConcept",
          "gl:relationshipType": "supersedes",
          "gl:ref": { "@type": "gl:ConceptRef", "gl:source": "VIM 3", "gl:id": "1.1" },
          "gl:content": { eng: "quantity" },
        },
      ],
    };
    const head = wireConceptToConceptDoc(payload)[0] as Record<string, unknown>;
    const headData = head.data as Record<string, unknown>;
    // the wire key no longer lingers inside data; the head carries `related:`.
    expect(headData["gl:related"]).toBeUndefined();
    expect(head.related).toEqual([
      { type: "supersedes", ref: { source: "VIM 3", id: "1.1" }, content: { eng: "quantity" } },
    ]);
    // and it survives changesToFiles into the rendered dataset YAML.
    const file = changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: payload }])[0]!;
    const [headDoc] = parseNaiveMultiDoc(file.content) as Record<string, unknown>[];
    expect(headDoc!.related).toEqual([
      { type: "supersedes", ref: { source: "VIM 3", id: "1.1" }, content: { eng: "quantity" } },
    ]);
  });

  it("an explicit empty gl:related renders an empty related list on the head doc", () => {
    const head = wireConceptToConceptDoc({ ...WHOLE_CONCEPT_ADD_FRA, "gl:related": [] })[0] as Record<string, unknown>;
    expect(head.related).toEqual([]);
  });

  it("localization docs reuse the localization renderer's conventions (id = identifier, full data)", () => {
    const [, engDoc, fraDoc] = docs as Record<string, unknown>[];
    for (const doc of [engDoc, fraDoc]) {
      expect(doc!.id).toBe("1.1");
      expect(doc!.schema_version).toBeUndefined();
    }
    expect(Object.keys(engDoc!)).toEqual(["data", "date_accepted", "id"]);
    expect(Object.keys(fraDoc!)).toEqual(["data", "id"]);
    // The eng member went through the same translation as the direct path.
    expect((engDoc!.data as Record<string, unknown>).terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "quantity" }]);
    expect((fraDoc!.data as Record<string, unknown>).terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "grandeur" }]);
    expect((fraDoc!.data as Record<string, unknown>).definition).toEqual([
      { content: "attribut d'un phénomène, d'un corps ou d'une substance, que l'on peut exprimer quantitativement par un nombre et une référence" },
    ]);
  });

  it("injects language_code from the map key when a member omits gl:languageCode — input never mutated", () => {
    const member = { "gl:entryStatus": "valid", "gl:designation": [{ "gl:term": "quantity" }] };
    const payload = { "gl:identifier": "7.7", "gl:localizedConcept": { deu: member } };
    const snapshot = JSON.stringify(payload);
    const docs = wireConceptToConceptDoc(payload);
    expect(JSON.stringify(payload)).toBe(snapshot);
    expect((docs[1]!.data as Record<string, unknown>).language_code).toBe("deu");
    expect(docs[0]!.data).toMatchObject({ localized_concepts: { deu: "7.7" } });
  });

  it("omits the status key when the payload carries no gl:status", () => {
    const { "gl:status": _dropped, ...withoutStatus } = WHOLE_CONCEPT_ADD_FRA;
    const head = wireConceptToConceptDoc(withoutStatus)[0] as Record<string, unknown>;
    expect(head.status).toBeUndefined();
    expect(Object.keys(head)).toEqual(["data", "schema_version"]);
  });

  it("refuses loudly on missing identifier, missing/empty localization map, non-object members, and key/code disagreement", () => {
    expect(() => wireConceptToConceptDoc({ "gl:localizedConcept": { eng: { "gl:languageCode": "eng" } } })).toThrow(/no gl:identifier/);
    expect(() => wireConceptToConceptDoc({ "gl:identifier": "1.1" })).toThrow(/no gl:localizedConcept/);
    expect(() => wireConceptToConceptDoc({ "gl:identifier": "1.1", "gl:localizedConcept": {} })).toThrow(/no gl:localizedConcept/);
    expect(() => wireConceptToConceptDoc({ "gl:identifier": "1.1", "gl:localizedConcept": { eng: "oops" } })).toThrow(/"eng" of concept 1\.1 is not an object/);
    expect(() =>
      wireConceptToConceptDoc({ "gl:identifier": "1.1", "gl:localizedConcept": { fra: { "gl:languageCode": "deu" } } }),
    ).toThrow(/map key and the language code must agree/);
  });

  it("is deterministic — same payload rendered twice, byte-identical multi-doc string", () => {
    expect(multiDocumentYaml(wireConceptToConceptDoc(WHOLE_CONCEPT_ADD_FRA))).toBe(multiDocumentYaml(docs));
  });

  it("parses back (naive reader) to head + eng + fra docs, byte-exact content", () => {
    const parsed = parseNaiveMultiDoc(multiDocumentYaml(docs));
    expect(parsed).toHaveLength(3);
    const [head, engDoc, fraDoc] = parsed as Record<string, unknown>[];
    expect(head!.data).toEqual({ identifier: "1.1", localized_concepts: { eng: "1.1", fra: "1.1" } });
    expect(head!.status).toBe("valid");
    expect((engDoc!.data as Record<string, unknown>).language_code).toBe("eng");
    expect((engDoc!.data as Record<string, unknown>)["gl:references"]).toBeUndefined();
    expect((fraDoc!.data as Record<string, unknown>).language_code).toBe("fra");
    expect((fraDoc!.data as Record<string, unknown>).terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "grandeur" }]);
  });

  it("maps gl:domain → data.domains in the dataset reference shape", () => {
    const payload = {
      ...WHOLE_CONCEPT_ADD_FRA,
      "gl:domain": [{ "@type": "gl:ConceptReference", "gl:conceptId": "section-1", "gl:source": "urn:oiml:pub:v:2:2012", "gl:refType": "section" }],
    };
    const head = wireConceptToConceptDoc(payload)[0] as Record<string, unknown>;
    const headData = head.data as Record<string, unknown>;
    expect(headData.domains).toEqual([{ concept_id: "section-1", source: "urn:oiml:pub:v:2:2012", ref_type: "section" }]);
    expect(headData["gl:domain"]).toBeUndefined();
  });

  it("maps concept-level gl:source → data.sources and consumes gl:schemaVersion into schema_version", () => {
    const payload = {
      ...WHOLE_CONCEPT_ADD_FRA,
      "gl:schemaVersion": "3",
      "gl:source": [{
        "@type": "gl:ConceptSource",
        "gl:sourceType": "authoritative",
        "gl:origin": {
          "@type": "gl:Citation",
          "gl:ref": { "@type": "gl:Ref", "gl:source": "OIML V 2-200:2012" },
          "gl:locality": { "gl:localityType": "clause", "gl:referenceFrom": "1.16" },
        },
      }],
    };
    const head = wireConceptToConceptDoc(payload)[0] as Record<string, unknown>;
    const headData = head.data as Record<string, unknown>;
    expect(headData.sources).toEqual([
      { type: "authoritative", origin: { ref: { source: "OIML V 2-200:2012" }, locality: { type: "clause", reference_from: "1.16" } } },
    ]);
    expect(headData["gl:source"]).toBeUndefined();
    expect(headData["gl:schemaVersion"]).toBeUndefined();
    expect(head.schema_version).toBe("3");
  });

  it("lifts gl:partitiveRelations / gl:genericRelations to the head doc's top-level relation lists", () => {
    const payload = {
      ...WHOLE_CONCEPT_ADD_FRA,
      "gl:partitiveRelations": [{
        "@type": "gl:PartitiveRelation",
        "gl:comprehensive": { "@type": "gl:ConceptRef", "gl:source": "urn:oiml:pub:v:2:2010", "gl:id": "1.3" },
        "gl:hasPartitive": [{
          "@type": "gl:PartitiveMember",
          "gl:ref": { "@type": "gl:ConceptRef", "gl:source": "urn:oiml:pub:v:2:2010", "gl:id": "1.22" },
          "gl:presence": "required",
          "gl:count": "exactly_one",
        }],
        "gl:hasPlurality": { "@type": "gl:TypeSharedPlurality", "gl:isShared": true, "gl:isUncertain": true },
      }],
      "gl:genericRelations": [{
        "@type": "gl:GenericRelation",
        "gl:comprehensive": { "@type": "gl:ConceptRef", "gl:source": "urn:oiml:pub:v:2:2012", "gl:id": "1.9" },
        "gl:hasGeneric": [{
          "@type": "gl:GenericMember",
          "gl:ref": { "@type": "gl:ConceptRef", "gl:text": "in-system measurement unit", "gl:external": true },
          "gl:presence": "required",
          "gl:count": "at_least_one",
          "gl:delimitingCharacteristic": { eng: "in-system measurement unit" },
        }],
        "gl:criterion": { eng: "by system membership" },
        "gl:completeness": "complete",
      }],
    };
    const head = wireConceptToConceptDoc(payload)[0] as Record<string, unknown>;
    const headData = head.data as Record<string, unknown>;
    expect(headData["gl:partitiveRelations"]).toBeUndefined();
    expect(headData["gl:genericRelations"]).toBeUndefined();
    expect(head.partitive_relations).toEqual([{
      comprehensive: { source: "urn:oiml:pub:v:2:2010", id: "1.3" },
      partitives: [{ ref: { source: "urn:oiml:pub:v:2:2010", id: "1.22" }, presence: "required", count: "exactly_one" }],
      plurality: { is_shared: true, is_uncertain: true },
    }]);
    expect(head.generic_relations).toEqual([{
      comprehensive: { source: "urn:oiml:pub:v:2:2012", id: "1.9" },
      members: [{
        ref: { text: "in-system measurement unit", external: true },
        presence: "required",
        count: "at_least_one",
        delimiting_characteristic: { eng: "in-system measurement unit" },
      }],
      criterion: { eng: "by system membership" },
      completeness: "complete",
    }]);
  });

  it("carries the concept identity: head id, localized_concepts values, localization doc ids", () => {
    const identity = { id: "head-uuid", localizations: { eng: "eng-uuid", fra: "fra-uuid" } };
    const rendered = wireConceptToConceptDoc(WHOLE_CONCEPT_ADD_FRA, identity);
    const head = rendered[0] as Record<string, unknown>;
    expect(head.id).toBe("head-uuid");
    expect(head.data).toMatchObject({ identifier: "1.1", localized_concepts: { eng: "eng-uuid", fra: "fra-uuid" } });
    expect(rendered[1]!.id).toBe("eng-uuid");
    expect(rendered[2]!.id).toBe("fra-uuid");
  });
});

// ---------------------------------------------------------------------------
// YAML serializer — determinism + parse-back
// ---------------------------------------------------------------------------

describe("the minimal YAML serializer", () => {
  const doc = wireLocalizationToConceptDoc(CONCEPT_ID, VIM_1_1_ENG);
  const rendered = multiDocumentYaml([
    { data: { identifier: CONCEPT_ID, localized_concepts: { eng: CONCEPT_ID } }, schema_version: "3" },
    doc,
  ]);

  it("is deterministic — same input twice, byte-identical string", () => {
    const again = multiDocumentYaml([
      { data: { identifier: CONCEPT_ID, localized_concepts: { eng: CONCEPT_ID } }, schema_version: "3" },
      wireLocalizationToConceptDoc(CONCEPT_ID, VIM_1_1_ENG),
    ]);
    expect(again).toBe(rendered);
  });

  it("parses back (naive reader) to the translated document, byte-exact content", () => {
    const docs = parseNaiveMultiDoc(rendered);
    expect(docs).toHaveLength(2);
    const [conceptDoc, localizationDoc] = docs as Record<string, unknown>[];
    expect(conceptDoc!.data).toEqual({ identifier: "1.1", localized_concepts: { eng: "1.1" } });
    expect(conceptDoc!.schema_version).toBe("3");
    const data = localizationDoc!.data as Record<string, unknown>;
    expect(data.language_code).toBe("eng");
    expect(data.entry_status).toBe("valid");
    expect(data.terms).toEqual([{ type: "expression", normative_status: "preferred", designation: "quantity" }]);
    // Multi-line notes round-trip through the block literal exactly.
    const notes = data.notes as { content: string }[];
    VIM_1_1_ENG["gl:notes"].forEach((note, i) => {
      expect(notes[i]!.content).toBe(note["gl:content"]);
    });
    expect(data.dates).toEqual([{ type: "accepted", date: "2012-01-01T00:00:00+00:00" }]);
    expect(data["gl:references"]).toBeUndefined();
  });

  it("keeps number-like and date-like strings quoted (plain 1.1 would parse as a float)", () => {
    const text = yamlDocument({ data: { identifier: "1.1", count: 3, date: "2012-01-01T00:00:00+00:00" } });
    expect(text).toContain("identifier: '1.1'");
    expect(text).toContain("count: 3");
    expect(text).toContain("date: '2012-01-01T00:00:00+00:00'");
  });

  it("escapes single quotes YAML-style", () => {
    const text = yamlDocument({ term: "longueur d'onde" });
    expect(text).toBe("term: 'longueur d''onde'\n");
    expect(parseNaiveYaml(text)).toEqual({ term: "longueur d'onde" });
  });

  it("renders multi-line strings as block literals that read back exactly", () => {
    const clip = "first\nsecond\n";
    const strip = "first\nsecond";
    expect(yamlDocument({ a: clip })).toBe("a: |\n  first\n  second\n");
    expect(yamlDocument({ a: strip })).toBe("a: |-\n  first\n  second\n");
    expect((parseNaiveYaml(yamlDocument({ a: clip })) as { a: string }).a).toBe(clip);
    expect((parseNaiveYaml(yamlDocument({ a: strip })) as { a: string }).a).toBe(strip);
  });

  it("keeps blank lines inside block literals truly empty (no trailing whitespace)", () => {
    const text = "first\n\nsecond\n";
    expect(yamlDocument({ a: text })).toBe("a: |\n  first\n\n  second\n");
    expect((parseNaiveYaml(yamlDocument({ a: text })) as { a: string }).a).toBe(text);
    // Every emitted line is free of trailing whitespace.
    expect(yamlDocument({ a: text }).split("\n").every((line) => line === line.trimEnd())).toBe(true);
  });

  it("falls back to double-quoted escapes for exotic multi-line strings (CR, 2+ trailing newlines, indented lines)", () => {
    const cases = ["a\r\nb", "a\n\n", "a\n indented"];
    for (const value of cases) {
      const text = yamlDocument({ v: value });
      expect(text.startsWith("v: \"")).toBe(true);
      expect((parseNaiveYaml(text) as { v: string }).v).toBe(value);
    }
  });

  it("single-quotes strings plain-safe rejects but quoting handles (leading space, colons, urls)", () => {
    for (const value of [" lead", "a: b", "https://example.org/x"]) {
      const text = yamlDocument({ v: value });
      expect(text.startsWith("v: '")).toBe(true);
      expect((parseNaiveYaml(text) as { v: string }).v).toBe(value);
    }
  });

  it("renders empty collections and null honestly", () => {
    expect(yamlDocument({ a: [], b: {}, c: null })).toBe("a: []\nb: {}\nc: null\n");
    expect(parseNaiveYaml(yamlDocument({ a: [], b: {}, c: null }))).toEqual({ a: [], b: {}, c: null });
  });

  it("quotes mapping keys outside [A-Za-z0-9_] (pass-through gl:* keys) and colon-bearing values", () => {
    const text = yamlDocument({ "gl:references": [{ "@id": "https://x" }] });
    expect(text).toBe("'gl:references':\n- '@id': 'https://x'\n");
    expect(parseNaiveYaml(text)).toEqual({ "gl:references": [{ "@id": "https://x" }] });
  });
});

// ---------------------------------------------------------------------------
// changes → files
// ---------------------------------------------------------------------------

describe("changesToFiles", () => {
  it("names each file after the change's concept identifier under concepts/", () => {
    const files = changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: VIM_1_1_ENG }]);
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe("concepts/1.1.yaml");
  });

  it("renders the v3 multi-doc layout: concept doc first, then the localization doc", () => {
    const content = changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: VIM_1_1_ENG }])[0]!.content;
    expect(content.startsWith("---\n")).toBe(true);
    const docs = parseNaiveMultiDoc(content);
    expect(docs).toHaveLength(2);
    const [conceptDoc, localizationDoc] = docs as Record<string, unknown>[];
    expect(conceptDoc!.data).toEqual({ identifier: "1.1", localized_concepts: { eng: "1.1" } });
    expect(conceptDoc!.schema_version).toBe("3");
    expect((localizationDoc!.data as Record<string, unknown>).language_code).toBe("eng");
    expect(localizationDoc!.id).toBe("1.1");
    expect(localizationDoc!.schema_version).toBeUndefined();
  });

  it("carries the identities from options.identities (whole-concept and localization payloads)", () => {
    const identities = { [CONCEPT_ID]: { id: "concept-uuid", localizations: { eng: "eng-uuid", fra: "fra-uuid" } } };
    const whole = parseNaiveMultiDoc(changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: WHOLE_CONCEPT_ADD_FRA }], { identities })[0]!.content) as Record<string, unknown>[];
    expect(whole[0]!.id).toBe("concept-uuid");
    expect(whole[0]!.data).toMatchObject({ identifier: "1.1", localized_concepts: { eng: "eng-uuid", fra: "fra-uuid" } });
    expect(whole[1]!.id).toBe("eng-uuid");
    expect(whole[2]!.id).toBe("fra-uuid");

    const single = parseNaiveMultiDoc(changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: VIM_1_1_ENG }], { identities })[0]!.content) as Record<string, unknown>[];
    expect(single[0]!.id).toBe("concept-uuid");
    expect(single[0]!.data).toMatchObject({ localized_concepts: { eng: "eng-uuid" } });
    expect(single[1]!.id).toBe("eng-uuid");
  });

  it("throws honestly on unsupported ops, missing uuids, and missing language codes", () => {
    expect(() => changesToFiles([{ op: "create", uuid: "9.9", data: VIM_1_1_ENG }])).toThrow(/unsupported op "create"/);
    expect(() => changesToFiles([{ op: "update", uuid: "", data: VIM_1_1_ENG }])).toThrow(/no uuid/);
    expect(() => changesToFiles([{ op: "update", uuid: "9.9", data: { "@type": "gl:LocalizedConcept" } }])).toThrow(/gl:languageCode/);
  });

  it("maps multiple changes to multiple files in order", () => {
    const fra = { ...VIM_1_1_ENG, "gl:languageCode": "fra" };
    const files = changesToFiles([
      { op: "update", uuid: CONCEPT_ID, data: VIM_1_1_ENG },
      { op: "update", uuid: "1.2", data: fra },
    ]);
    expect(files.map((f) => f.path)).toEqual(["concepts/1.1.yaml", "concepts/1.2.yaml"]);
  });

  it("routes localization-shaped data down the single-localization path (2 docs, no status)", () => {
    const docs = parseNaiveMultiDoc(changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: VIM_1_1_ENG }])[0]!.content);
    expect(docs).toHaveLength(2);
    expect((docs[0] as Record<string, unknown>).status).toBeUndefined();
  });

  it("routes concept-doc-shaped data (has gl:localizedConcept) to the whole-concept renderer (head + one doc per language)", () => {
    const file = changesToFiles([{ op: "update", uuid: CONCEPT_ID, data: WHOLE_CONCEPT_ADD_FRA }])[0]!;
    expect(file.path).toBe("concepts/1.1.yaml");
    const docs = parseNaiveMultiDoc(file.content);
    expect(docs).toHaveLength(3);
    const [head, engDoc, fraDoc] = docs as Record<string, unknown>[];
    expect(head!.data).toMatchObject({ identifier: "1.1", localized_concepts: { eng: "1.1", fra: "1.1" } });
    expect(head!.status).toBe("valid");
    expect((engDoc!.data as Record<string, unknown>).language_code).toBe("eng");
    expect((fraDoc!.data as Record<string, unknown>).language_code).toBe("fra");
  });

  it("refuses a whole-concept change whose uuid disagrees with the payload's gl:identifier", () => {
    expect(() => changesToFiles([{ op: "update", uuid: "9.9", data: WHOLE_CONCEPT_ADD_FRA }])).toThrow(/does not match the payload's gl:identifier/);
  });

  it("refuses unknown shapes loudly (no concept map, no language code, non-object data)", () => {
    expect(() => changesToFiles([{ op: "update", uuid: "9.9", data: {} }])).toThrow(/gl:languageCode/);
    expect(() => changesToFiles([{ op: "update", uuid: "9.9", data: "garbage" }])).toThrow(/gl:languageCode/);
  });
});

// ---------------------------------------------------------------------------
// conceptIdentityFromYaml — the stored document ids from the served dataset
// YAML source (the existing v3 concept file the build ships verbatim)
// ---------------------------------------------------------------------------

describe("conceptIdentityFromYaml", () => {
  it("reads the managed id and each localization id keyed by language_code", () => {
    const yaml = `---
data:
  identifier: '1.16'
  localized_concepts:
    eng: 2d18389c-b377-4a36-a635-d965f1e0e1c1
    fra: a835ac49-3816-4f1d-a448-9102e2697aaf
  domains:
  - concept_id: section-1
    source: urn:oiml:pub:v:2:2012
    ref_type: section
status: valid
id: 5fb6a994-545a-4e8f-a27a-4d498389baa6
related:
- type: compare
  ref:
    source: urn:oiml:pub:v:1:2022
    id: '0.02'
schema_version: '3'
---
data:
  dates:
  - date: '2012-01-01T00:00:00+00:00'
    type: accepted
  definition:
  - content: |-
      The SI is founded on the seven base quantities.
      id: not-a-document-id
      language_code: not-a-language
  id: 1.16-eng
  language_code: eng
  notes: []
id: 2d18389c-b377-4a36-a635-d965f1e0e1c1
---
data:
  language_code: fra
  terms: []
id: a835ac49-3816-4f1d-a448-9102e2697aaf
`;
    expect(conceptIdentityFromYaml(yaml)).toEqual({
      id: "5fb6a994-545a-4e8f-a27a-4d498389baa6",
      localizations: { eng: "2d18389c-b377-4a36-a635-d965f1e0e1c1", fra: "a835ac49-3816-4f1d-a448-9102e2697aaf" },
    });
  });

  it("reads the older dataset layout (localization doc termid, id at the end, nested language_code)", () => {
    const yaml = `---
data:
  identifier: 17-1
  domains:
  - concept_id: section-22
    source: urn:cie:ilv:cie-2011
    ref_type: section
related: []
sources: []
status: valid
id: 714119df-497d-5b17-9b00-bb7cea11dfd4
---
data:
  definition:
  - content: change in hue
    type: intensional
  examples: []
  notes: []
  terms: []
  language_code: eng
  annotations: []
termid: 17-1
id: 930d9f41-53e7-5054-917f-b91963a806ac
`;
    expect(conceptIdentityFromYaml(yaml)).toEqual({
      id: "714119df-497d-5b17-9b00-bb7cea11dfd4",
      localizations: { eng: "930d9f41-53e7-5054-917f-b91963a806ac" },
    });
  });

  it("unquotes quoted ids and tolerates a document without an id; empty input → no identity", () => {
    expect(conceptIdentityFromYaml("---\ndata:\n  identifier: '1.1'\nid: 'abc-uuid'\n")).toEqual({ id: "abc-uuid" });
    expect(conceptIdentityFromYaml("---\ndata:\n  identifier: '1.1'\n")).toEqual({});
    expect(conceptIdentityFromYaml("")).toEqual({});
  });
});
