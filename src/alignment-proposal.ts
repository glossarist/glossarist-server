// Proposal bridge for cross-register alignment candidates (#244): an
// accepted candidate becomes a `related` entry (exact_match / close_match,
// external ConceptReference) through the EXISTING proposal API —
// POST /v1/proposals — never a direct write.
//
// This module is pure: it builds the ready proposal payload
// ({register, title, changes}) a reviewer posts to the editorial API. The
// change is a whole-concept-doc wire payload (carries gl:localizedConcept)
// because `gl:related` lives on the concept, not on a localization — the
// same shape concept-browser's relations edit escalates to (#280). The
// minimal localization seed names the change's language and designation so
// src/editor/changes.ts renders the `related:` entry into the dataset file
// (wireConceptToConceptDoc lifts gl:related to the head doc's `related`).
import type { AlignmentCandidateFields } from "./alignment.js";

export interface AlignmentRegisters {
  /** Source register of side a (see AlignmentReport.register). */
  register: string;
  /** Target register of side b (see AlignmentReport.target). */
  target: string;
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
 * `changesToFiles` (src/editor/changes.ts) renders the payload to
 * `concepts/<uuid>.yaml`; the related entry lands at the head doc's
 * top-level `related:` in the glossarist v3 dataset shape.
 */
export function alignmentProposal(
  candidate: AlignmentCandidateFields,
  side: "a" | "b",
  registers: AlignmentRegisters,
  languages?: AlignmentTermLanguages,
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

  const related = {
    "@type": "gl:RelatedConcept",
    "gl:relationshipType": candidate.suggested_type,
    "gl:ref": { "gl:source": other.register, "gl:id": other.uuid },
    "gl:content": { [other.language]: other.term },
  };

  const data: Record<string, unknown> = {
    "gl:identifier": self.uuid,
    "gl:localizedConcept": {
      [self.language]: {
        "gl:languageCode": self.language,
        "gl:designation": [
          { "@type": "gl:Expression", "gl:normativeStatus": "preferred", "gl:term": self.term },
        ],
      },
    },
    "gl:related": [related],
  };

  return {
    register: self.register,
    title: `Related: ${self.term} ↔ ${other.uuid}`,
    changes: [{ op: "update", uuid: self.uuid, data }],
  };
}
