// Concept-source projection: the API's `sources` array must reflect what the
// dataset declares. Fixtures are the three real document shapes in play.
import { describe, expect, it } from "vitest";
import { extractConceptSources } from "../src/concept-sources.js";

describe("extractConceptSources", () => {
  it("reads the current gl:source shape on the concept and its localizations", () => {
    const doc = {
      "gl:identifier": "17-21-001",
      "gl:source": [{ "@type": "gl:ConceptSource", "gl:sourceType": "authoritative", "gl:origin": { "@type": "gl:Citation", "gl:ref": { "@type": "gl:Ref", "gl:source": "CIE S 017:2020" }, "gl:link": "https://cie.co.at/eilvterm/17-21-001" } }],
      "gl:localizedConcept": {
        eng: { "gl:source": [
          { "@type": "gl:ConceptSource", "gl:sourceType": "authoritative", "gl:origin": { "gl:ref": { "gl:source": "CIE S 017:2020" } } },
          { "@type": "gl:ConceptSource", "gl:sourceType": "authoritative", "gl:origin": { "gl:ref": { "gl:source": "IEC 60050-702", "gl:clause": "702-02-07" } } },
        ] },
        fra: { "gl:source": [{ "gl:sourceType": "authoritative", "gl:origin": { "gl:ref": { "gl:source": "CIE S 017:2020" } } }] },
      },
    };
    expect(extractConceptSources(doc)).toEqual([
      { urn: "CIE S 017:2020", clause: null, kind: "authoritative" },
      { urn: "IEC 60050-702", clause: "702-02-07", kind: "authoritative" },
    ]);
  });

  it("still reads the v1 localizations…sources shape", () => {
    const doc = { identifier: "ampere", localizations: { eng: { sources: [{ type: "authoritative", origin: { ref: { source: "urn:si:unit:ampere", clause: "2.1.1.1" } } }] } } };
    expect(extractConceptSources(doc)).toEqual([{ urn: "urn:si:unit:ampere", clause: "2.1.1.1", kind: "authoritative" }]);
  });

  it("is an honest empty list for a concept that declares no sources (VIM entries cite nothing)", () => {
    expect(extractConceptSources({ "gl:identifier": "1.1", "gl:related": [{ "gl:ref": { "gl:source": "urn:oiml:pub:v:2:2012", "gl:id": "1.19" } }] })).toEqual([]);
    expect(extractConceptSources({})).toEqual([]);
  });

  it("skips malformed entries instead of failing the ingest", () => {
    expect(extractConceptSources({ "gl:source": [null, "x", { "gl:origin": { "gl:ref": {} } }, { "gl:origin": { "gl:ref": { "gl:source": "ok" } } }] })).toEqual([{ urn: "ok", clause: null, kind: null }]);
  });
});

describe("edition-assignment shape (gl:domain)", () => {
  it("reads the source edition a VIM concept declares", () => {
    const doc = {
      "@type": "gl:Concept",
      "gl:identifier": "1.1",
      "gl:domain": [{ "@type": "gl:ConceptReference", "gl:conceptId": "section-1", "gl:source": "urn:oiml:pub:v:2:2012", "gl:refType": "section" }],
    };
    expect(extractConceptSources(doc)).toEqual([
      { urn: "urn:oiml:pub:v:2:2012", clause: "section-1", kind: "section" },
    ]);
  });

  it("keeps the domain assignment and an authoritative-source relation as distinct statements", () => {
    const doc = {
      "gl:domain": [{ "gl:source": "urn:oiml:pub:v:2:2012", "gl:conceptId": "section-1", "gl:refType": "section" }],
      "gl:source": [{ "gl:sourceType": "authoritative", "gl:origin": { "gl:ref": { "gl:source": "urn:oiml:pub:v:2:2012" } } }],
    };
    const out = extractConceptSources(doc);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ urn: "urn:oiml:pub:v:2:2012", clause: "section-1", kind: "section" });
    expect(out[1].urn).toBe("urn:oiml:pub:v:2:2012");
  });

  it("deduplicates identical domain entries", () => {
    const doc = {
      "gl:domain": [
        { "gl:source": "urn:oiml:pub:v:2:2012", "gl:conceptId": "section-1", "gl:refType": "section" },
        { "gl:source": "urn:oiml:pub:v:2:2012", "gl:conceptId": "section-1", "gl:refType": "section" },
      ],
    };
    expect(extractConceptSources(doc)).toHaveLength(1);
  });

  it("keeps entries without a domain source working", () => {
    expect(extractConceptSources({ "gl:identifier": "x" })).toEqual([]);
  });
});
