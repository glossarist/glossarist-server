// Proposal bridge for cross-register alignment candidates (#244): an
// accepted candidate becomes a `related` entry (exact_match / close_match,
// external ConceptReference) through the EXISTING proposal API —
// POST /v1/proposals — never a direct write.
//
// This module is pure: it builds the ready proposal payload
// ({register, title, changes}) a reviewer posts to the editorial API. The
// change is a whole-concept-doc wire payload (carries gl:localizedConcept)
// because `gl:related` lives on the concept, not on a localization — the
// same shape concept-browser's relations edit escalates to (#280).
//
// The payload starts from the concept's CURRENT wire document — the served
// `data/<register>/concepts/<uuid>.json` the editor itself loads — and only
// appends the `gl:related` entry: changesToFiles renders the whole concept
// document from the change data, so a minimal seed would replace the
// dataset file and drop its content (#256).
import type { AlignmentCandidateFields } from "./alignment.js";

export interface AlignmentRegisters {
  /** Source register of side a (see AlignmentReport.register). */
  register: string;
  /** Target register of side b (see AlignmentReport.target). */
  target: string;
  /** The publication URNs (dataset URIs, e.g. `urn:oiml:pub:v:2:2012`) of
   *  each side, read from the served register manifests. The related ref
   *  source (`gl:ref.gl:source`) is the dataset convention — the other
   *  register's publication URN — so the entry resolves as a cross-dataset
   *  reference; the register id is the fallback when a manifest declares no
   *  datasetUri. */
  datasetUri?: { a?: string | null; b?: string | null };
}

/** The languages term_a / term_b are written in; defaults to the candidate's `language`. */
export interface AlignmentTermLanguages {
  a?: string;
  b?: string;
}

export interface AlignmentProposalChange {
  op: "update";
  uuid: string;
  data: Record<string, unknown>;
}

/** The POST /v1/proposals body a reviewer submits for an accepted candidate. */
export interface AlignmentProposalPayload {
  register: string;
  title: string;
  changes: AlignmentProposalChange[];
}

/**
 * Build the ready POST /v1/proposals payload that adds one `related` entry
 * to `side`'s concept, pointing at the other side's concept.
 *
 * - side "a": the change lands on register a's concept_a_uuid and refs the
 *   target register's concept_b_uuid.
 * - side "b": the change lands on register b's concept_b_uuid and refs the
 *   register-a concept_a_uuid.
 *
 * `conceptWire` is the concept's current wire document (`gl:` JSON-LD — the
 * served `data/<register>/concepts/<uuid>.json` the editor loads); the
 * returned `data` is that document with the `related` entry appended (an
 * existing identical entry is not duplicated). `changesToFiles`
 * (src/editor/changes.ts) renders the payload to `concepts/<uuid>.yaml`;
 * the related entry lands at the head doc's top-level `related:` in the
 * glossarist v3 dataset shape.
 */
export function alignmentProposal(
  candidate: AlignmentCandidateFields,
  side: "a" | "b",
  registers: AlignmentRegisters,
  languages: AlignmentTermLanguages | undefined,
  conceptWire: Record<string, unknown>,
): AlignmentProposalPayload {
  const onA = side === "a";
  const self = {
    register: onA ? registers.register : registers.target,
    uuid: onA ? candidate.concept_a_uuid : candidate.concept_b_uuid,
    term: onA ? candidate.term_a : candidate.term_b,
    language: (onA ? languages?.a : languages?.b) ?? candidate.language,
  };
  const other = {
    register: onA ? registers.target : registers.register,
    uuid: onA ? candidate.concept_b_uuid : candidate.concept_a_uuid,
    term: onA ? candidate.term_b : candidate.term_a,
    language: (onA ? languages?.b : languages?.a) ?? candidate.language,
  };

  // The ref source is the OTHER register's publication URN (dataset
  // convention for cross-dataset `related` refs — the dataset validators
  // accept a ref outside the dataset only with a `urn:…` source), falling
  // back to the register id when the manifest declares no datasetUri.
  const otherSource = onA ? registers.datasetUri?.b : registers.datasetUri?.a;
  const related = {
    "@type": "gl:RelatedConcept",
    "gl:relationshipType": candidate.suggested_type,
    "gl:ref": { "gl:source": otherSource || other.register, "gl:id": other.uuid },
    "gl:content": { [other.language]: other.term },
  };

  const data = structuredClone(conceptWire) as Record<string, unknown>;
  const identifier = String(data["gl:identifier"] ?? "").trim();
  if (identifier !== self.uuid) {
    throw new Error(
      `alignmentProposal: concept wire gl:identifier "${identifier}" does not match concept ${self.uuid}`,
    );
  }
  const relatedList = Array.isArray(data["gl:related"]) ? [...(data["gl:related"] as unknown[])] : [];
  const present = relatedList.some((entry) => sameRelated(entry, related));
  if (!present) relatedList.push(related);
  data["gl:related"] = relatedList;

  return {
    register: self.register,
    title: `Related: ${self.term} ↔ ${other.uuid}`,
    changes: [{ op: "update", uuid: self.uuid, data }],
  };
}

/** True when `entry` is the same relationship (type + ref) as `related`. */
function sameRelated(entry: unknown, related: Record<string, unknown>): boolean {
  if (!entry || typeof entry !== "object") return false;
  const e = entry as Record<string, unknown>;
  return (
    e["gl:relationshipType"] === related["gl:relationshipType"] &&
    JSON.stringify(e["gl:ref"]) === JSON.stringify(related["gl:ref"])
  );
}
