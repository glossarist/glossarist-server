// #47 slice 2b — the editor-changes translation: gl:-prefixed JSON-LD
// localization → glossarist v3 concept-document hash → multi-doc dataset
// YAML. Pure module, pure tests: real fixtures, no doubles, no network.
import { describe, expect, it } from "vitest";
import { wireLocalizationToConceptDoc, changesToFiles, yamlDocument, multiDocumentYaml } from "../src/editor/changes.js";
import { parseNaiveYaml, parseNaiveMultiDoc } from "./fixtures/naive-yaml.js";
import { VIM_1_1_ENG } from "./fixtures/vim-1-1-eng.js";

const CONCEPT_ID = "1.1";

// ---------------------------------------------------------------------------
// wire → concept doc (the real vim-2012 1.1 eng localization)
// ---------------------------------------------------------------------------

describe("wireLocalizationToConceptDoc on the real vim-2012 1.1 eng fixture", () => {
  const doc = wireLocalizationToConceptDoc(CONCEPT_ID, VIM_1_1_ENG);
  const data = doc.data as Record<string, unknown>;

  it("stamps the v3 concept-document envelope", () => {
    expect(doc.id).toBe(CONCEPT_ID);
    expect(doc.schema_version).toBe("3");
    expect(Object.keys(doc)).toEqual(["data", "id", "schema_version"]);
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

  it("passes gl:references (derived-only projection) through untouched", () => {
    expect(data["gl:references"]).toEqual(VIM_1_1_ENG["gl:references"]);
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
    expect(doc).toEqual({ data: {}, id: "e", schema_version: "3" });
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
    expect(data["gl:references"]).toEqual(VIM_1_1_ENG["gl:references"]);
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
    expect(localizationDoc!.schema_version).toBe("3");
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
});
