// /openapi.json — full OpenAPI 3.1 description of the /v1 REST surface:
// schemas, parameters, examples per endpoint. Single source for clients and
// the AI-crawler index; kept in step with the route table by construction
// (both live in this deployment) and guarded by
// test/openapi-completeness.test.ts, which diffs src/routes.ts's route table
// against the paths below so the contract cannot silently drift again.
import { json } from "./http.js";
import { ROLES } from "./workflow.js";

const problem = {
  type: "object",
  description: "RFC 9457 Problem Details",
  required: ["type", "title", "status"],
  properties: {
    type: { type: "string", description: "URI identifying the problem type, e.g. https://glossarist.org/problems/not_found" },
    title: { type: "string" },
    status: { type: "number" },
    detail: { type: "string" },
  },
};

const register = {
  type: "object",
  required: ["id", "title", "uri_base", "concept_count"],
  properties: {
    id: { type: "string", examples: ["vim-2012"] },
    title: { type: "string" },
    subtitle: { type: ["string", "null"] },
    uri_base: { type: "string", description: "Canonical published base of the register's artifacts" },
    languages: { type: "string", description: "JSON array of ISO 639-2 codes, e.g. [\"deu\",\"eng\",\"fra\",\"pol\",\"spa\"]" },
    concept_count: { type: "number" },
    edition: { type: ["string", "null"], description: "Edition year" },
    series: { type: ["string", "null"], description: "Edition series id, e.g. vim" },
    domain: { type: ["string", "null"] },
  },
};

// Register Atom change feed (#243): the JSON projection of the build's
// data/<id>/feed.xml (Accept: application/json; the MCP register_feed tool
// returns the same document).
const registerFeed = {
  type: "object",
  required: ["register", "build", "entries"],
  properties: {
    register: { type: "string" },
    build: { type: "string", description: "The ingested build id the feed was read from" },
    updated: { type: ["string", "null"], description: "The feed's atom:updated — the build time" },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "title", "updated", "alternate", "enclosures"],
        properties: {
          id: { type: ["string", "null"], description: "Stable edition URI, derived from the register's uriBase" },
          title: { type: ["string", "null"] },
          updated: { type: ["string", "null"], description: "RFC 3339 — the edition's last recorded change" },
          alternate: { type: ["string", "null"], description: "The edition's dataset page" },
          enclosures: {
            type: "array",
            description: "The edition's bulk formats, as the feed's rel=\"enclosure\" links",
            items: {
              type: "object",
              properties: {
                href: { type: ["string", "null"] },
                type: { type: ["string", "null"] },
                length: { type: ["number", "null"] },
              },
            },
          },
        },
      },
    },
  },
};

// Semantic cross-register alignment candidates (#244): the report
// GET /v1/alignment/candidates and the MCP alignment_candidates tool return.
const alignmentCandidate = {
  type: "object",
  required: [
    "concept_a_uuid", "concept_a_id", "concept_b_uuid", "concept_b_id", "language",
    "term", "term_a", "term_b", "score", "definition_similarity",
    "suggested_type", "ambiguous", "source",
  ],
  properties: {
    concept_a_uuid: { type: "string", description: "Source register concept id (the server's uuid — the dataset concept identifier)" },
    concept_a_id: { type: ["string", "null"], description: "The source concept's identifier field" },
    concept_b_uuid: { type: "string", description: "Target register concept id" },
    concept_b_id: { type: ["string", "null"], description: "The target concept's identifier field" },
    language: { type: "string", description: "Language of the candidate pair (shared label language for label matches; the matched target designation's language for vector-only matches)" },
    term: { type: "string", description: "Shared normalized label key (label matches), or the normalized source designation (vector-only)" },
    term_a: { type: "string", description: "Source designation as written" },
    term_b: { type: "string", description: "Target designation as written" },
    score: { type: "number", description: "Label matches: 1.0 exact / 0.9 qualifier-folded (the Ruby finder's scores); vector-only matches: the Vectorize cosine similarity" },
    definition_similarity: { type: "number", description: "Definition token Jaccard 0..1" },
    suggested_type: { type: "string", enum: ["exact_match", "close_match"], description: "exact_match when definition_similarity >= 0.6, else close_match" },
    ambiguous: { type: "boolean", description: "true when the label maps to more than one concept on either side (homonym)" },
    source: { type: "string", enum: ["label", "vector", "both"], description: "Which arm(s) produced the candidate" },
    related_entry_a: { type: "object", description: "Paste-ready related entry for concept A, pointing at B (ref.source = the target register's publication URN from its served manifest datasetUri, falling back to the register id)" },
    related_entry_b: { type: "object", description: "Paste-ready related entry for concept B, pointing at A (ref.source = the source register's publication URN from its served manifest datasetUri, falling back to the register id)" },
    proposal_a: { type: "object", description: "Ready POST /v1/proposals body adding the related entry to concept A (a reviewer submits it — this route never writes). Built from the concept's served wire document (data/<register>/concepts/<uuid>.json) with the related entry appended (ref source = the other register's publication URN); present only when that document was found in the build" },
    proposal_b: { type: "object", description: "Ready POST /v1/proposals body adding the related entry to concept B (same wire-document basis; present only when found)" },
  },
};

const alignmentCandidatesReport = {
  type: "object",
  required: [
    "register", "target", "languages", "concept_count_a", "concept_count_b",
    "candidates", "next_cursor", "sampled", "limit", "sample_cap", "candidates_total", "notes",
  ],
  properties: {
    register: { type: "string", description: "Source register (a)" },
    target: { type: "string", description: "Target register (b)" },
    languages: { type: "array", items: { type: "string" }, description: "Languages present in the returned candidates" },
    concept_count_a: { type: "number" },
    concept_count_b: { type: "number" },
    candidates: { type: "array", items: { "$ref": "#/components/schemas/AlignmentCandidate" } },
    next_cursor: { type: ["string", "null"], description: "Opaque cursor for the next source sample; null when the register is exhausted" },
    sampled: { type: "number", description: "Source concepts sampled for this page (at most sample_cap)" },
    limit: { type: "number", description: "Candidate limit applied to this page" },
    sample_cap: { type: "number", description: "Hard cap on source concepts sampled per request" },
    candidates_total: { type: "number", description: "Candidates found for this sample before the limit slice" },
    notes: { type: "array", items: { type: "string" }, description: "Honest notes: capped candidate list, capped label scan, capped definition lookup" },
  },
};

const conceptSummary = {
  type: "object",
  required: ["uuid", "identifier", "status"],
  properties: {
    uuid: { type: "string", examples: ["1.1"] },
    identifier: { type: ["string", "null"] },
    status: { type: "string", enum: ["valid", "superseded", "retired"] },
    title_eng: { type: ["string", "null"] },
  },
};

const conceptEntry = {
  type: "object",
  properties: {
    register: { type: "string" },
    uuid: { type: "string" },
    identifier: { type: ["string", "null"] },
    status: { type: "string" },
    title_eng: { type: ["string", "null"] },
    designations: { type: "object", description: "language code → designation", additionalProperties: { type: "string" }, examples: [{ eng: "quantity", fra: "grandeur" }] },
    relations: { type: "array", items: { type: "object", properties: { subject: { type: "string" }, predicate: { type: "string" }, object: { type: "string" } } } },
    sources: { type: "array", items: { type: "object", properties: { urn: { type: "string" }, clause: { type: ["string", "null"] }, kind: { type: ["string", "null"] } } } },
    lineage: { type: "object", properties: { entries: { type: "array", items: { type: "object", properties: { from_uuid: { type: "string" }, to_uuid: { type: "string" }, kind: { type: "string" } } } }, coverage_note: { type: "string" } } },
    artifacts: { type: "object", description: "Published lossless artifacts (303 targets)", properties: { jsonld: { type: "string" }, ttl: { type: "string" }, tbx: { type: "string" } } },
  },
};

const searchHits = {
  type: "object",
  required: ["query", "hits"],
  properties: {
    query: { type: "string" },
    semantic: { type: "boolean", description: "true when vector search served the query" },
    hits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          register: { type: "string" },
          uuid: { type: "string" },
          lang: { type: "string" },
          designation: { type: "string" },
          normative_status: { type: ["string", "null"] },
          identifier: { type: ["string", "null"] },
          score: { type: "number", description: "semantic relevance (0 for keyword hits)" },
        },
      },
    },
  },
};

const unifiedSearchResult = {
  type: "object",
  required: ["corpus", "id", "title"],
  properties: {
    corpus: { type: "string", description: "Corpus descriptor id from SEARCH_CORPORA" },
    id: { type: "string", description: "Canonical identifier within the corpus (vocab: <register>:<uuid>)" },
    title: { type: "string" },
    url: { type: "string", description: "Deep link to the item, when the corpus supplies one" },
    snippet: { type: "string" },
    citation: { type: "string", description: "Clause-level citation string, when available" },
    score: { type: "number", description: "Relevance score when the corpus supplies one" },
  },
};

const federatedSearchResponse = {
  type: "object",
  required: ["query", "corpora", "results", "count"],
  properties: {
    query: { type: "string" },
    corpora: {
      type: "array",
      description: "Honest per-corpus status — one failing or timed-out corpus never fails the response",
      items: {
        type: "object",
        required: ["id", "status", "count"],
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["ok", "error", "timeout", "unconfigured"] },
          count: { type: "number" },
          error: { type: "string" },
        },
      },
    },
    results: { type: "array", items: { "$ref": "#/components/schemas/UnifiedSearchResult" } },
    count: { type: "number", description: "Number of merged results returned (<= limit)" },
    note: { type: "string", description: "Honest note for configuration problems (missing/malformed SEARCH_CORPORA)" },
  },
};

// #37 AI Search trial
const askResult = {
  type: "object",
  required: ["query", "mode"],
  properties: {
    query: { type: "string" },
    mode: { type: "string", enum: ["search", "answer"] },
    answer: { type: ["string", "null"], description: "Generated answer (answer mode only); null when the model returned none" },
    citations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          score: { type: ["number", "null"] },
          source: { type: ["string", "null"], description: "Indexed page key the chunk came from" },
          excerpt: { type: ["string", "null"], description: "Chunk text, first 400 chars" },
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// Editorial workflow (#45): workflow config, proposals, sweep.
// ---------------------------------------------------------------------------

const workflowSpec = {
  type: "object",
  description: "A FERIN register specification: rolesAndResponsibilities + governanceProcesses, plus the x-glossarist machine extensions the proposal state machine reads and an optional iso19135 register-specification section (ISO 19135:2025: governance processes, time limits, commitments, identifier/versioning schemes, proposer criteria — validated with /req/... requirement-ID errors). PUT validates the machine profile structurally (stage graph, role names, non-empty controlBody identities); full draft-07 validation of every section is deferred (no validator dependency). Stored verbatim.",
  properties: {
    rolesAndResponsibilities: { type: "object", description: `duties per role; must name all six: ${ROLES.join(", ")}` },
    governanceProcesses: { type: "object" },
    iso19135: {
      type: "object",
      description: "ISO 19135:2025 register-specification section (optional): governanceProcesses (proposal, approval, contentManagement required; appeal must state false or an object; establishment/decommission optional), timeLimits (approvalDays required positive; appealDays required when appeal is implemented), commitments (access, persistence, transparency), identifierScheme, versioningScheme, proposerCriteria, publicationMethod.",
      properties: {
        edition: { type: "string", enum: ["2025"] },
        governanceProcesses: { type: "object" },
        timeLimits: { type: "object", properties: { approvalDays: { type: "number" }, appealDays: { type: "number" } } },
        commitments: { type: "object", properties: { access: {}, persistence: {}, transparency: {} } },
        identifierScheme: { type: "string" },
        versioningScheme: { type: "string" },
        proposerCriteria: { type: "string" },
        publicationMethod: { type: "string" },
      },
    },
    "x-glossarist": {
      type: "object",
      properties: {
        stateMachine: {
          type: "object",
          properties: {
            standard: { type: "string", enum: ["ferin", "paneron"], description: "ferin (default): stages declare the machine; paneron: the Paneron proposal-register state machine (src/paneron.ts) is the machine; stages optional or must restate it exactly" },
            stages: {
              type: "array",
              minItems: 2,
              items: {
                type: "object",
                required: ["id", "transitions"],
                properties: {
                  id: { type: "string" },
                  transitions: { type: "array", items: { type: "string" }, description: "legal transition targets from this stage; terminal stages may be empty" },
                  byRole: { type: "string", enum: [...ROLES] },
                },
              },
            },
          },
        },
        identities: { type: "object", description: "concrete identity subjects per role; controlBody must be a non-empty array", properties: { controlBody: { type: "array", items: { type: "string" } } } },
        minReviewWindowDays: { type: "number", description: "control-body review window the sweep enforces (default 14)" },
      },
    },
  },
};

const iso19135ConformanceSchema = {
  type: "object",
  description: "ISO 19135:2025 conformance view of the workflow spec: which tracked /req/... requirement IDs the spec satisfies and which it does not (a FERIN-profile spec without an iso19135 section satisfies none).",
  properties: {
    edition: { type: "string", examples: ["2025"] },
    declared: { type: "boolean" },
    satisfied: { type: "array", items: { type: "string" } },
    unsatisfied: { type: "array", items: { type: "string" } },
  },
};

const workflowEnvelope = {
  type: "object",
  required: ["register", "workflow"],
  properties: { register: { type: "string" }, workflow: { "$ref": "#/components/schemas/WorkflowSpec" }, iso19135: { "$ref": "#/components/schemas/Iso19135Conformance" } },
};

const workflowPutResult = {
  type: "object",
  required: ["register", "configured", "validatedProfile"],
  properties: {
    register: { type: "string" },
    configured: { type: "boolean" },
    validatedProfile: { type: "string", examples: ["x-glossarist-machine-profile"] },
    iso19135: { "$ref": "#/components/schemas/Iso19135Conformance" },
    note: { type: "string" },
  },
};

const createProposalRequest = {
  type: "object",
  required: ["register", "title", "changes"],
  properties: {
    register: { type: "string" },
    title: { type: "string" },
    changes: { type: "array", minItems: 1, description: "one atomic content change set; each change renders to dataset files for the publication PR", items: { "$ref": "#/components/schemas/EditorChange" } },
    type: { type: "string", enum: ["addition", "clarification", "amendment"], description: "Paneron proposal type (registers using the paneron workflow standard; default addition)" },
    amendmentType: { type: "string", enum: ["supersession", "retirement", "invalidation"], description: "required when type is amendment (Paneron amendment type)" },
    supersedingItemIds: { type: "array", items: { type: "string" }, description: "non-empty for a supersession amendment" },
    justification: { type: "string", description: "Paneron proposal justification" },
    externalDiscussionURI: { type: "string", description: "link to the external discussion of the proposal" },
    registerVersion: { type: "string", description: "register version the change was proposed against" },
    action: { type: "string", description: "ISO 19135:2025 clause 09 action the proposal performs (validated against the action vocabulary; stored on paneron-standard proposals and exposed in the proposal detail)" },
  },
};

const createProposalResult = {
  type: "object",
  required: ["id", "register", "state", "title", "pr_url", "pr_state", "note"],
  properties: {
    id: { type: "string", format: "uuid" },
    register: { type: "string" },
    state: { type: "string", examples: ["draft"] },
    title: { type: "string" },
    pr_url: { type: ["string", "null"], description: "null while no PR bridge is configured" },
    pr_state: { type: ["string", "null"], description: "'deferred' until the bridge opens the publication PR" },
    note: { type: "string", description: "honesty note: PR-open confirmation, or the bridge-unavailable explanation (submit answers 503 until GH_TOKEN + GH_REPOS are configured, owner-gated)" },
  },
};

const editorChange = {
  type: "object",
  required: ["op", "uuid", "data"],
  properties: {
    op: { type: "string", enum: ["update"], description: "the only op rendering to dataset files today" },
    uuid: { type: "string", description: "concept identifier the change targets" },
    data: { type: "object", description: "gl:-prefixed JSON-LD localization (carries gl:languageCode), or the whole wire concept (carries gl:localizedConcept) for the new-localization path; unknown gl:* keys pass through untouched" },
  },
};

const proposalEvent = {
  type: "object",
  description: "Append-only state-machine event.",
  properties: {
    seq: { type: "number" },
    state: { type: "string" },
    actor: { type: "string", description: "controlBody:admin while gates run on the admin token" },
    at: { type: "string", format: "date-time" },
    note: { type: ["string", "null"], description: "creation/merge context, e.g. PR-opened or bridge-unavailable honesty notes" },
  },
};

const proposalSummary = {
  type: "object",
  required: ["id", "register", "state", "title", "created_by", "created_at", "updated_at"],
  properties: {
    id: { type: "string", format: "uuid" },
    register: { type: "string" },
    state: { type: "string", description: "current stage id from the register's workflow state machine (draft until submitted)" },
    title: { type: "string" },
    created_by: { type: "string" },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
    pr_url: { type: ["string", "null"], description: "null until the PR bridge opens the publication PR at submit" },
  },
};

const proposalDetail = {
  type: "object",
  required: ["id", "register", "state", "title", "payload", "created_by", "created_at", "updated_at", "events"],
  properties: {
    id: { type: "string", format: "uuid" },
    register: { type: "string" },
    state: { type: "string" },
    title: { type: "string" },
    payload: { type: "array", description: "the atomic concept changes exactly as submitted", items: { "$ref": "#/components/schemas/EditorChange" } },
    pr_url: { type: ["string", "null"] },
    published_sha: { type: ["string", "null"], description: "merge commit sha once accept has merged the PR (publication = merged PR; git is the SSOT)" },
    created_by: { type: "string" },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
    events: { type: "array", items: { "$ref": "#/components/schemas/ProposalEvent" } },
  },
};

const proposalTransitionResult = {
  type: "object",
  required: ["id", "state", "at"],
  properties: {
    id: { type: "string", format: "uuid" },
    state: { type: "string", description: "the transition name — it becomes the proposal's new state" },
    at: { type: "string", format: "date-time" },
  },
};

const sweepItem = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    register: { type: "string" },
    title: { type: "string" },
    daysUnderReview: { type: "number" },
    expired: { type: "boolean" },
  },
};

const sweepReport = {
  type: "object",
  required: ["sweptAt", "stale", "report", "email"],
  properties: {
    sweptAt: { type: "string", format: "date-time" },
    stale: { type: "array", description: "under-review proposals past their register's control-body window (x-glossarist.minReviewWindowDays, default 14)", items: { "$ref": "#/components/schemas/SweepItem" } },
    report: { type: "string", description: "the human-readable notification text the cron schedule logs" },
    email: { type: "string", description: "email dispatch status: sent (messageId=…) / skipped (no stale proposals | already sent today) / not-configured (EMAIL binding, SWEEP_EMAIL_FROM, SWEEP_EMAIL_TO unset) / failed (…)" },
  },
};

// ---------------------------------------------------------------------------
// Generic items (#46): the class registry + the flag-gated data plane.
// ---------------------------------------------------------------------------

const itemClass = {
  type: "object",
  required: ["id", "label", "ontologyModule", "exports", "browserSurfaces", "enabled"],
  properties: {
    id: { type: "string", examples: ["glossary"] },
    label: { type: "string" },
    ontologyModule: { type: "string", description: "ontology module the class renders through (concept-model split), e.g. gloss or qudt" },
    shaclRef: { type: ["string", "null"], description: "path of the class's SHACL shapes artifact under /ontologies" },
    exports: { type: "array", items: { type: "string" }, description: "bulk formats offered on /v1/registers/{id}/exports/{format}" },
    browserSurfaces: { type: "object", properties: { list: { type: "string" }, detail: { type: "string" } } },
    note: { type: "string" },
    enabled: { type: "boolean", description: "whether the /v1/items data plane is switched on for this class in D1 (item_classes.enabled)" },
  },
};

const item = {
  type: "object",
  properties: {
    uuid: { type: "string" },
    identifier: { type: ["string", "null"] },
    status: { type: ["string", "null"] },
    valid_from: { type: ["string", "null"], format: "date" },
    valid_to: { type: ["string", "null"], format: "date" },
  },
};

function p(name: string, where: "path" | "query", required = false, description?: string) {
  return { name, in: where, required, schema: { type: "string" }, ...(description ? { description } : {}) };
}
const ok = (description: string) => ({ "200": { description, content: { "application/json": {} } } });
const created = (description: string) => ({ description, content: { "application/json": {} } });
const notFound = { description: "Problem Details", content: { "application/problem+json": {} } };
const problemResponse = (description: string) => ({ description, content: { "application/problem+json": { schema: { "$ref": "#/components/schemas/Problem" } } } });
const unauthorized = problemResponse("Problem Details (unauthorized): the editorial gates accept the ADMIN_TOKEN bearer or an OIDC bearer token issued by the configured OIDC_ISSUER whose subject is declared in the register's workflow config for the required role (x-glossarist.identities.<role>) — with OIDC_ISSUER unset the gates are admin-token-only");
const protectedResourceMetadataOperation = {
  summary: "OAuth Protected Resource Metadata (RFC 9728)",
  description: "Published when OIDC_ISSUER is configured: the MCP endpoint's authorization server metadata for MCP OAuth clients (resource = <stable origin>/mcp). Answers 404 oauth_not_configured otherwise.",
  tags: ["system"],
  responses: {
    "200": { description: "Protected Resource Metadata", content: { "application/json": { schema: { type: "object", required: ["resource", "authorization_servers"], properties: { resource: { type: "string" }, resource_name: { type: "string" }, authorization_servers: { type: "array", items: { type: "string" } }, bearer_methods_supported: { type: "array", items: { type: "string" } }, resource_documentation: { type: "string" } } } } } },
    "404": problemResponse("Problem Details (oauth_not_configured): no OIDC_ISSUER is configured on this deployment"),
  },
};

export function openapiDocument(origin: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Glossarist Vocab API",
      version: "1.3.7",
      description: "Machine access to glossarist terminology registers. JSON-LD-first: every JSON response is also available as Turtle, TBX or CSV where meaningful (content negotiation; Accept header). RDF/TBX forms of concepts are 303 pointers to the published lossless artifacts. Errors are RFC 9457 Problem Details. Also here: /sparql (SPARQL 1.1 subset, read-only), /mcp (Model Context Protocol), /dcat, /prov, /ontologies, /conformance, /asyncapi.json (streaming + webhook surface). Editorial surface: per-register workflow specifications (GET/PUT /v1/registers/{id}/workflow), proposals wrapping one atomic concept change with an append-only event log and PR-bridge publication (/v1/proposals), and the stale-review sweep (POST /v1/sweep) — the write gates accept the ADMIN_TOKEN bearer or an OIDC bearer token (issuer in the OIDC_ISSUER var) whose subject the register's workflow spec declares for the required role (x-glossarist.identities.<role>); with OIDC_ISSUER unset they are admin-token-only. Generic items: GET /v1/item-classes is the public registry contract; GET /v1/items is the data plane, flag-gated per class. Product webhook deliveries are CloudEvents 1.0 binary-mode messages with RFC 9421 HTTP Message Signatures and RFC 9530 Content-Digest. Register Atom change feeds: GET /v1/registers/{id}/feed serves the ingested build's per-register feed.xml (application/atom+xml; Accept: application/json for the parsed entries). Semantic cross-register alignment candidates: GET /v1/alignment/candidates?register=a&target=b samples a register's concepts, runs a vector search against the target and merges it with normalized-label matching (and the MCP alignment_candidates tool returns the same report).",
      contact: { name: "Glossarist", url: "https://glossarist.org" },
      license: { name: "BSD-2-Clause", identifier: "BSD-2-Clause" },
    },
    servers: [{ url: origin }],
    paths: {
      "/": { get: { summary: "The vocabulary systems' front door (HTML; register catalog rendered live)", responses: { "200": { description: "The platform home page", content: { "text/html": { schema: { type: "string" } } } } } } },
      "/v1/registers": { get: { summary: "Register catalog", responses: { ...ok("Register list"), "200": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["registers"], properties: { registers: { type: "array", items: { "$ref": "#/components/schemas/Register" } } } } } } } } } },
      "/v1/registers/{id}": { get: { summary: "Register manifest + build metadata", parameters: [p("id", "path", true)], responses: { ...ok("Register + meta"), "404": notFound } } },
      "/v1/registers/{id}/concepts": {
        get: { summary: "Paged concept index", parameters: [p("id", "path", true), p("lang", "query", false, "filter: has designation in language"), p("status", "query"), p("cursor", "query", false, "opaque cursor from next_cursor"), p("limit", "query")], responses: { ...ok("Page + next_cursor"), "404": notFound } },
      },
      "/v1/registers/{id}/feed": {
        get: {
          summary: "The register's Atom 1.0 change feed (from the ingested build)",
          description: "Serves the build's data/<id>/feed.xml exactly as concept-browser emitted it: one entry per edition when the deployment models edition lineage, otherwise a single current-edition entry; atom:id values come from the register's uriBase, updated is the build time, each entry links its dataset page (rel=\"alternate\") and lists its bulk formats as enclosures. Content negotiation: application/atom+xml (default; also application/xml and text/xml) returns the XML, application/json returns the parsed entries (RegisterFeed). The response carries ETag/If-None-Match (304), Last-Modified, and a Link: rel=\"alternate\" header naming the register's dataset page. A build produced before the feed emitter existed answers 404 feed-not-available naming the build id — a feed is never synthesized.",
          tags: ["registers"],
          parameters: [p("id", "path", true)],
          responses: {
            "200": {
              description: "The register's Atom feed, or its entries as JSON (Accept: application/json)",
              content: {
                "application/atom+xml": { schema: { type: "string", description: "Atom 1.0 document" } },
                "application/json": { schema: { "$ref": "#/components/schemas/RegisterFeed" } },
              },
            },
            "404": problemResponse("Problem Details (unknown_register | feed-not-available): a build without data/{id}/feed.xml answers feed-not-available and names the build id — no feed is synthesized"),
            "406": problemResponse("Problem Details (format_not_offered): the feed is offered as application/atom+xml (also application/xml, text/xml) or application/json"),
            "503": problemResponse("Problem Details (not_ingested): no build ingested yet"),
          },
        },
      },
      // --- Editorial workflow (#45): config, proposals, sweep ---
      "/v1/registers/{id}/workflow": {
        get: {
          summary: "Read the register's editorial workflow specification",
          description: "Returns the stored FERIN register specification verbatim plus an iso19135 conformance view (satisfied / unsatisfied ISO 19135:2025 requirement IDs; declared=false for a FERIN-profile spec without an iso19135 section). 409 workflow_not_configured when the registerOwner has not installed one — proposals cannot be created for the register until then. ETag/If-None-Match supported.",
          tags: ["editorial"],
          parameters: [p("id", "path", true)],
          responses: {
            "200": { description: "WorkflowEnvelope", content: { "application/json": { schema: { "$ref": "#/components/schemas/WorkflowEnvelope" } } } },
            "404": notFound,
            "409": problemResponse("Problem Details (workflow_not_configured): proposals cannot be created for this register until the registerOwner installs a workflow specification"),
          },
        },
        put: {
          summary: "Install/replace the register's workflow specification",
          description: "registerOwner action, gated on the admin token or an OIDC subject declared registerOwner in the register's CURRENT config (the first PUT on a config-less register bootstraps via the admin token; x-glossarist-actor header names an admin caller, an OIDC caller is recorded by subject). Validates the machine profile structurally: x-glossarist.stateMachine.stages (at least 2 stages, transition targets must be declared stages, byRole within the six roles; or standard=paneron where stages are optional or must restate the Paneron transition graph), all six roles present under rolesAndResponsibilities (errors cite the ISO 19135:2025 /req/roles/... requirement), non-empty x-glossarist.identities.controlBody, and an optional iso19135 section against the ISO 19135:2025 requirements (governance processes, approval/appeal time limits, commitments, identifier/versioning schemes, proposer criteria — errors cite the violated /req/... ID, 422 when invalid). Full draft-07 validation of every FERIN section is deferred (no validator dependency) — stated in the response note.",
          security: [{ adminToken: [] }],
          tags: ["editorial"],
          parameters: [p("id", "path", true)],
          requestBody: { required: true, content: { "application/json": { schema: { "$ref": "#/components/schemas/WorkflowSpec" } } } },
          responses: {
            "200": { description: "WorkflowPutResult", content: { "application/json": { schema: { "$ref": "#/components/schemas/WorkflowPutResult" } } } },
            "400": problemResponse("Problem Details (invalid_json): request body must be JSON"),
            "401": unauthorized,
            "403": problemResponse("Problem Details (forbidden): the authenticated subject is not declared registerOwner in the register's current workflow config (a config-less register bootstraps via the admin token)"),
            "404": notFound,
            "422": problemResponse("Problem Details (invalid_workflow_spec): the joined validation errors are in detail"),
          },
        },
      },
      "/v1/proposals": {
        post: {
          summary: "Create a draft proposal (one atomic concept change)",
          description: "Proposer-identity gated (admin token or an OIDC subject declared in x-glossarist.identities.proposer). The register must have a workflow configured (409 otherwise). Honesty notes: if file rendering fails, the proposal carries its raw changes only; without GH_TOKEN + GH_REPOS there is no PR bridge, so pr_url is null, pr_state is 'deferred', and submit answers 503 until the owner configures the bridge.",
          security: [{ adminToken: [] }],
          tags: ["editorial"],
          requestBody: { required: true, content: { "application/json": { schema: { "$ref": "#/components/schemas/CreateProposalRequest" } } } },
          responses: {
            "201": { description: "Proposal created as draft", content: { "application/json": { schema: { "$ref": "#/components/schemas/CreateProposalResult" } } } },
            "400": problemResponse("Problem Details (invalid_json | invalid_proposal: register and title required; changes must be a non-empty array of {op, uuid, data})"),
            "401": problemResponse("Problem Details (unauthorized): proposer identity required — the admin token or an OIDC bearer whose subject is declared in x-glossarist.identities.proposer"),
            "403": problemResponse("Problem Details (forbidden): the authenticated subject is not declared in x-glossarist.identities.proposer"),
            "409": problemResponse("Problem Details (workflow_not_configured): the registerOwner must PUT the register's workflow first"),
          },
        },
        get: {
          summary: "List proposals (public; newest first, max 100)",
          tags: ["editorial"],
          parameters: [p("register", "query", false, "filter by register id"), p("state", "query", false, "filter by state-machine state, e.g. draft, under-review, accepted")],
          responses: {
            "200": { description: "Proposal list", content: { "application/json": { schema: { type: "object", required: ["proposals"], properties: { proposals: { type: "array", items: { "$ref": "#/components/schemas/ProposalSummary" } } } } } } },
          },
        },
      },
      "/v1/proposals/{id}": {
        get: {
          summary: "Proposal detail + append-only event log",
          tags: ["editorial"],
          parameters: [p("id", "path", true)],
          responses: {
            "200": { description: "ProposalDetail", content: { "application/json": { schema: { "$ref": "#/components/schemas/ProposalDetail" } } } },
            "404": notFound,
          },
        },
      },
      "/v1/proposals/{id}/{transition}": {
        post: {
          summary: "Run a state-machine transition on a proposal",
          description: "The transition must be legal from the proposal's current state per the register's workflow config (x-glossarist.stateMachine) and the caller must hold the state's byRole (an admin-token caller, or an OIDC subject declared in x-glossarist.identities.<byRole>; a state with no declared byRole is admin-token-only); the transition name becomes the proposal's new state and an event is appended. accept publishes via the PR bridge (merge = publish; git is the SSOT) and records published_sha — without GH_TOKEN + GH_REPOS it answers 503 bridge_unavailable and the proposal stays under-review. When the workflow config declares x-glossarist.stateMachine.standard = paneron, the transition name is the target Paneron state (proposed, pending-control-body-review, returned-for-clarification, accepted, rejected, rejection-appealed-to-owner, withdrawn, appeal-withdrawn, accepted-on-appeal, rejection-upheld-on-appeal), the caller must hold one of the transition's Paneron stakeholder roles (owner → registerOwner; manager → registerManager/systemManager; control-body → controlBody; submitter → proposer), and the transition's input field (justification, registerManagerNotes, controlBodyDecisionEvent, appealReason, registerOwnerNotes) is required in the JSON body for the required transitions (422 input_required otherwise).",
          security: [{ adminToken: [] }],
          tags: ["editorial"],
          parameters: [
            p("id", "path", true),
            { name: "transition", in: "path", required: true, schema: { type: "string", description: "A transition name declared for the current state in the register's x-glossarist.stateMachine (e.g. submit/accept/reject/withdraw, or the profile's own stage ids such as submitted/under-review/accepted); any other name answers 409 invalid_transition" } },
          ],
          responses: {
            "200": { description: "ProposalTransitionResult", content: { "application/json": { schema: { "$ref": "#/components/schemas/ProposalTransitionResult" } } } },
            "401": unauthorized,
            "403": problemResponse("Problem Details (forbidden): the authenticated subject does not hold the state's byRole (x-glossarist.identities.<byRole>)"),
            "404": notFound,
            "409": problemResponse("Problem Details (workflow_not_configured | invalid_transition): the transitions allowed from the current state are listed in detail"),
            "503": problemResponse("Problem Details (bridge_unavailable): accept requires GH_TOKEN + GH_REPOS (owner-gated) — the proposal stays under-review"),
          },
        },
      },
      "/hooks/cloudflare-issues": {
        post: {
          summary: "Cloudflare Notifications webhook receiver (Workers Observability Issues)",
          description: "Machine-to-machine receiver for Cloudflare Notifications webhooks about Workers Observability Issues. Authenticated by the destination's cf-webhook-auth shared secret (401 otherwise); deliveries are deduplicated by body hash over a 15-minute replay window (409 replayed_webhook); 503 webhook_unconfigured when the deployment has no CF_ISSUES_WEBHOOK_SECRET. The payload is logged (bounded) and acknowledged.",
          tags: ["system"],
          responses: {
            "200": { description: "Delivery accepted" },
            "400": problemResponse("Problem Details (invalid_json): the body must be a JSON object"),
            "401": problemResponse("Problem Details (unauthorized): cf-webhook-auth missing or wrong"),
            "409": problemResponse("Problem Details (replayed_webhook): the same delivery was already accepted within the 15-minute window"),
            "503": problemResponse("Problem Details (webhook_unconfigured): CF_ISSUES_WEBHOOK_SECRET is not set on this deployment"),
          },
        },
      },
      "/v1/sweep": {
        post: {
          summary: "Run the stale-proposal sweep on demand",
          description: "registerOwner action, gated on the admin token or an OIDC subject declared registerOwner in any workflow-configured register (the sweep spans every register — it changes no proposal or register data). Finds under-review proposals past their register's control-body window (x-glossarist.minReviewWindowDays, default 14) and returns them plus the notification text the cron schedule logs. When the deployment configures the Cloudflare Email Service binding (EMAIL) with SWEEP_EMAIL_FROM and SWEEP_EMAIL_TO, the report is emailed and the response's `email` field says so; the cron schedule sends at most once per UTC day.",
          security: [{ adminToken: [] }],
          tags: ["editorial"],
          responses: {
            "200": { description: "SweepReport", content: { "application/json": { schema: { "$ref": "#/components/schemas/SweepReport" } } } },
            "401": unauthorized,
            "403": problemResponse("Problem Details (forbidden): the authenticated subject is not declared registerOwner in any register's workflow config"),
          },
        },
      },
      // --- Generic items (#46): registry contract + flag-gated data plane ---
      "/v1/item-classes": {
        get: {
          summary: "Item-class registry (public metadata contract)",
          description: "Every registered item class with its ontology module, SHACL artifact, export formats and browser surfaces, plus whether its data plane is enabled. The registry contract is public; the item data plane is per-class flag-gated (item_classes.enabled in D1) until tenants need it.",
          tags: ["items"],
          responses: {
            "200": { description: "Item-class catalog", content: { "application/json": { schema: { type: "object", required: ["classes", "note"], properties: { classes: { type: "array", items: { "$ref": "#/components/schemas/ItemClass" } }, note: { type: "string" } } } } } },
          },
        },
      },
      "/v1/items": {
        get: {
          summary: "Generic item rows (flag-gated data plane)",
          description: "Paged item identity rows for one register and class (class defaults to glossary). 409 items_class_not_enabled unless the class is enabled in D1 — no production exposure until tenants need it (#46). Rows whose legacy status maps to the ISO 19135:2025 concept-version status dimensions also carry concept_version_status (validity, publication, redaction, deletion, plus validFrom/validTo).",
          tags: ["items"],
          parameters: [p("register", "query", true), p("class", "query", false, "item class id (default: glossary)"), p("cursor", "query", false, "opaque cursor from next_cursor"), p("limit", "query", false, "max 200")],
          responses: {
            "200": { description: "Paged items + next_cursor", content: { "application/json": { schema: { type: "object", required: ["register", "class", "items"], properties: { register: { type: "string" }, class: { type: "string" }, items: { type: "array", items: { "$ref": "#/components/schemas/Item" } }, next_cursor: { type: ["string", "null"] }, next: { type: ["string", "null"] } } } } } },
            "400": problemResponse("Problem Details (register_required)"),
            "404": problemResponse("Problem Details (unknown_register | unknown_item_class)"),
            "409": problemResponse("Problem Details (items_class_not_enabled): enable item_classes.enabled for the class — flag-gated until tenants need it"),
          },
        },
      },
      // --- System surface ---
      "/healthz": {
        get: { summary: "Liveness", tags: ["system"], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } } } } } },
      },
      "/changelog": {
        get: {
          summary: "API changelog and stability policy",
          description: "The public /v1 changelog with the additive-only stability policy (breaking changes require a new API version; field names are never reused; deprecations carry sunset dates).",
          tags: ["system"],
          responses: { "200": { description: "Changelog document (api, policy, releases)", content: { "application/json": { schema: { type: "object", required: ["api", "policy", "releases"], properties: { api: { type: "string" }, policy: { type: "string" }, releases: { type: "array", items: { type: "object" } } } } } } } },
        },
      },
      "/.well-known/oauth-protected-resource": { get: protectedResourceMetadataOperation },
      "/.well-known/oauth-protected-resource/mcp": { get: protectedResourceMetadataOperation },
      "/admin/embed": {
        get: {
          summary: "Seed entry vectors into Vectorize (chunked admin route)",
          description: "Admin-token gated (token query parameter or Authorization bearer). Upserts one batch of embeddings per call — each is the entry's designation followed by its definition, so semantic queries match meaning (Workers AI bge-m3, 1024-dim, one Vectorize namespace per language) and returns the next cursor; done=true when the designation table is exhausted. Keeps API tokens inside the account — no bulk embedding export.",
          security: [{ adminToken: [] }],
          tags: ["system"],
          parameters: [p("token", "query", false, "admin token (alternative to the Authorization bearer header)"), p("cursor", "query", false, "rowid offset to resume from")],
          responses: {
            "200": { description: "Batch result", content: { "application/json": { schema: { type: "object", required: ["done"], properties: { done: { type: "boolean" }, cursor: { type: "number" }, next: { type: "number" }, embedded: { type: "number" } } } } } },
            "401": problemResponse("Problem Details (unauthorized): admin token required"),
          },
        },
      },
      "/v1/keys": { get: { summary: "Issuer public keys (verifiable credentials)", description: "The public verification material of this deployment's credential issuer. With no issuer key configured, says so; nothing is issued.", tags: ["credentials"], responses: ok("Keys") } },
      "/v1/entities": { get: { summary: "Recognized entities (second item class) with attestation summary and last verification", parameters: [p("register", "query"), p("q", "query", false, "free text over name and identifier")], tags: ["credentials"], responses: ok("Entities") } },
      "/v1/entities/{uuid}": { get: { summary: "One recognized entity with its attestations", parameters: [p("uuid", "path", true), p("register", "query", true)], tags: ["credentials"], responses: { ...ok("Entity"), "404": notFound } } },
      "/v1/registers/{id}/credentials/entry": { post: { summary: "Issue this register's own credential for an entry (designations, status, sources, content hash, build)", description: "Admin token or the declared register owner. Signs only what the register states about its own entry — never a third party's claim.", security: [{ adminToken: [] }, { oidcBearer: [] }], parameters: [p("id", "path", true)], tags: ["credentials"], responses: { "201": created("Attestation"), "401": problemResponse("Problem Details (unauthorized)"), "404": notFound, "409": { description: "Suite unavailable" }, "503": { description: "No issuer key configured" } } } },
      "/v1/registers/{id}/credentials/entity": { post: { summary: "Issue the register's recognition credential for an entity (roles its published procedure configuration names)", security: [{ adminToken: [] }, { oidcBearer: [] }], parameters: [p("id", "path", true)], tags: ["credentials"], responses: { "201": created("Attestation"), "401": problemResponse("Problem Details (unauthorized)"), "404": notFound, "503": { description: "No issuer key configured" } } } },
      "/v1/registers/{id}/attestations": { post: { summary: "Record a third-party attestation for an item, verbatim, with its provenance", description: "The register records and displays; it never vouches — trust flows from the issuer. Body: {uuid, attestation: {credential (signed), proofSuite, validFrom?, validTo?, statusList?}, source}.", security: [{ adminToken: [] }, { oidcBearer: [] }], parameters: [p("id", "path", true)], tags: ["credentials"], responses: { "201": created("Recorded"), "400": problemResponse("Problem Details (invalid attestation / source required)"), "401": problemResponse("Problem Details (unauthorized)"), "404": notFound } } },
      "/v1/registers/{id}/verify": { post: { summary: "Verify every attestation on an item (read model): proof, temporal validity, honest unresolvable", description: "Body: {uuid, now?}. Never a silent pass: tampering → invalid, past validTo → stale, revoked/suspended (from the issuer's live status list, fetched at verify time — W3C Bitstring Status List v1.0 or a JSON statuses map, 60 s KV cache) → credential-revoked/credential-suspended, unreachable or malformed status list → unresolvable. Stores a verification snapshot.", parameters: [p("id", "path", true)], tags: ["credentials"], responses: { ...ok("Verification"), "400": problemResponse("Problem Details (uuid required)"), "404": notFound } } },
      "/admin/upload": {
        post: {
          summary: "Batched R2 writes through the bucket binding (site tree, aggregates)",
          description: "Admin-token gated. Body is NDJSON: one `{key, b64}` object per line (base64 content, binary-safe), keys confined to `builds/`, at most 2000 entries per request. Replaces one `wrangler r2 object put` per object (~1.5 s of CPU each — hours for the 45k-object site tree) with a handful of binding puts.",
          security: [{ adminToken: [] }],
          tags: ["system"],
          parameters: [p("token", "query", false, "admin token (alternative to the Authorization bearer header)")],
          responses: {
            "200": { description: "Batch result", content: { "application/json": { schema: { type: "object", required: ["uploaded", "bytes"], properties: { uploaded: { type: "number" }, bytes: { type: "number" } } } } } },
            "400": problemResponse("Problem Details (bad batch): malformed line, key outside builds/, empty or oversized"),
            "401": problemResponse("Problem Details (unauthorized): admin token required"),
          },
        },
      },
      "/admin/events": {
        post: {
          summary: "Enqueue a product webhook event (out-of-band: the ingest's build publication)",
          description: "Admin-token gated. Records one webhook_deliveries row per matching PRODUCT_WEBHOOKS subscriber; the scheduled handler delivers CloudEvents 1.0 binary-mode events signed with RFC 9421 HTTP Message Signatures (Content-Digest RFC 9530) with exponential-backoff retries for up to 24h.",
          security: [{ adminToken: [] }],
          tags: ["system"],
          responses: {
            "200": { description: "Event accepted", content: { "application/json": { schema: { type: "object", required: ["accepted", "event", "enqueued"], properties: { accepted: { type: "boolean" }, event: { type: "string" }, enqueued: { type: "number" } } } } } },
            "400": problemResponse("Problem Details (invalid_event | invalid_payload | invalid_json)"),
            "401": problemResponse("Problem Details (unauthorized): admin token required"),
          },
        },
      },
      "/llms-full.txt": {
        get: { summary: "Extended AI-crawler index", tags: ["agents"], responses: { "200": { description: "text/plain; charset=utf-8", content: { "text/plain": {} } } } },
      },
      "/openapi.json": {
        get: { summary: "This document", description: "OpenAPI 3.1 description of the whole surface; guarded against route-table drift by test/openapi-completeness.test.ts.", tags: ["system"], responses: { "200": { description: "OpenAPI document" } } },
      },
      "/v1/concepts/{uuid}": { get: { summary: "Full concept entry (structured view)", description: "The stored concept row (legacy status unchanged) plus concept_version_status — the ISO 19135:2025 four-dimension concept version status: the persisted assignment from concept_version_statuses (validity, publication, redaction, deletion + validFrom/validTo temporal applicability, version) when the ingest has written one, else derived from the legacy status (validity, publication, redaction, deletion; null when the legacy value is unknown).", parameters: [p("uuid", "path", true), p("register", "query", true)], responses: { ...ok("ConceptEntry"), "404": notFound } } },
      "/v1/concepts/{uuid}/lineage": { get: { summary: "Edition supersession chain (honest empty when unmodeled)", parameters: [p("uuid", "path", true), p("register", "query")], responses: ok("Lineage") } },
      "/v1/concepts/{uuid}/relations": { get: { summary: "Typed relations, incoming + outgoing", description: "Relation rows (subject, predicate, object); each row whose predicate maps onto an ISO 19135:2025 relation type also carries iso19135: { type, enumeration } (e.g. has_part → has-part / concept).", parameters: [p("uuid", "path", true), p("register", "query"), p("direction", "query", false, "either | outgoing | incoming")], responses: ok("Relations") } },
      "/v1/search/all": {
        get: {
          summary: "Federated search across configured corpora (SEARCH_CORPORA)",
          description: "Queries every selected corpus search endpoint in parallel with a bounded timeout, normalizes hits to UnifiedSearchResult, merges/dedupes/ranks deterministically, and reports per-corpus status honestly — a failing corpus never fails the response. With no corpora configured, returns empty results with a note.",
          tags: ["search"],
          parameters: [
            p("q", "query", true),
            p("corpora", "query", false, "comma-separated corpus ids to search (default: all configured)"),
            p("limit", "query", false, "max merged results (1-100, default 20)"),
          ],
          responses: {
            "200": { description: "FederatedSearchResponse", content: { "application/json": { schema: { "$ref": "#/components/schemas/FederatedSearchResponse" } } } },
            "400": problemResponse("Problem Details (query_required): q is required"),
          },
        },
      },
      "/v1/search": { get: { summary: "Term search (keyword; semantic when semantic=true, over designations and definitions)", parameters: [p("q", "query", true), p("semantic", "query", false, "true = vector search; cross-lingual when lang omitted"), p("lang", "query"), p("register", "query"), p("limit", "query")], responses: { ...ok("SearchHits"), "400": { description: "Problem Details (q required)" } } } },
      "/v1/alignment/candidates": {
        get: {
          summary: "Semantic cross-register alignment candidates (label + vector arms merged)",
          description: "Proposes cross-register mapping edges between two registers, read-only: a bounded sample of source concepts (register a, up to 25 per request, deterministic natural-id order) is embedded and searched semantically against the target register (Vectorize, register-filtered, namespace = lang when given), and the result is merged with a label-match arm (designation normalization: NFKC, case, punctuation and whitespace folded; parenthetical qualifiers folded at score 0.9). A label match outranks a vector-only match; candidates carry the Ruby finder's fields (term, term_a, term_b, score, definition_similarity, suggested_type exact_match when definition_similarity >= 0.6 else close_match, ambiguous) plus source (label | vector | both), paste-ready related entries and ready POST /v1/proposals payloads (an accepted candidate becomes a related entry through the existing proposal API — this route never writes). Paginated by cursor = source offset; `limit` caps the returned candidates (default 20, hard max 50); rate-limited by the daily alignment budget (429 alignment_budget, like /v1/ask).",
          tags: ["search"],
          parameters: [
            p("register", "query", true, "source register id (a)"),
            p("target", "query", true, "target register id (b)"),
            p("lang", "query", false, "restrict to one ISO 639 language code"),
            p("limit", "query", false, "max candidates returned (1-50, default 20)"),
            p("cursor", "query", false, "opaque cursor from next_cursor (source sample offset)"),
            p("min_score", "query", false, "drop candidates below this score (default 0)"),
          ],
          responses: {
            "200": { description: "AlignmentCandidatesReport", content: { "application/json": { schema: { "$ref": "#/components/schemas/AlignmentCandidatesReport" } } } },
            "400": problemResponse("Problem Details (register_required | target_required | invalid_limit | invalid_cursor | invalid_min_score)"),
            "404": problemResponse("Problem Details (unknown_register): the register or target is not a register this deployment serves"),
            "429": problemResponse("Problem Details (alignment_budget): the daily alignment budget is used up (counter resets daily)"),
            "502": problemResponse("Problem Details (alignment_failed): the embedding or vector query failed"),
          },
        },
      },
      "/v1/suggest": { get: { summary: "Designation autocomplete", parameters: [p("q", "query", true)], responses: ok("Suggestions") } },
      "/v1/ask": { get: { summary: "Ask the register (AI Search trial, #37; flag-gated)", description: "Natural-language question answered from the AI Search instance bound to this deployment. Honest degradation: 409 ask_disabled when the trial flag is off, 503 ask_unconfigured when no instance is bound. mode=search returns scored chunks; mode=answer generates a cited answer.", parameters: [p("q", "query", true), p("mode", "query", false, "search (default) | answer"), p("limit", "query"), p("graph", "query", false, "on (default) | off — one-hop concept-graph expansion (typed relations, lineage, hyperedges)")], responses: { ...ok("AskResult"), "400": { description: "Problem Details (q required)" }, "409": { description: "Trial disabled on this deployment" }, "502": { description: "AI Search query failed" }, "503": { description: "No AI Search instance bound" } } } },
      "/v1/editions": { get: { summary: "Edition series (e.g. VIM 1984-2012)", parameters: [p("lineage", "query", false, "series id")], responses: ok("Series") } },
      "/v1/sources/{urn}": { get: { summary: "Citation resolution", parameters: [p("urn", "path", true), p("register", "query")], responses: { ...ok("Records"), "404": notFound } } },
      "/v1/registers/{id}/exports/{format}": { get: { summary: "Bulk lossless export", parameters: [p("id", "path", true), { name: "format", in: "path", required: true, schema: { type: "string", enum: ["jsonld", "turtle", "csv", "gcr"] } }], responses: { "200": { description: "File stream (content-disposition attachment)" }, "404": notFound } } },
      "/id/{register}/concept/{uuid}": { get: { summary: "Dereferenceable concept IRI (FAIR identifier; RDF forms 303 to published artifacts)", parameters: [p("register", "path", true), p("uuid", "path", true)], responses: { "200": { description: "JSON view" }, "303": { description: "Redirect to artifact" }, "404": notFound } } },
      "/dcat": { get: { summary: "DCAT 3 catalog (JSON-LD default, Turtle via conneg)", responses: { "200": { description: "Catalog" }, "406": { description: "Format not offered" } } } },
      "/prov": { get: { summary: "PROV-O build provenance", responses: ok("Provenance") } },
      "/ontologies": { get: { summary: "Ontology artifact index", responses: ok("Index") } },
      "/ontologies/{id}": { get: { summary: "Ontology document (GLOSS OWL / SHACL shapes; conneg)", parameters: [p("id", "path", true)], responses: { ...ok("Document"), "404": notFound } } },
      "/profile": {
      get: {
        summary: "The GLOSS SKOS profile (W3C Profiles Vocabulary)",
        responses: {
          "200": { description: "The profile document (Turtle)", content: { "text/turtle": { schema: { type: "string" } } } },
          "503": { description: "The profile is not available in this build" },
        },
      },
    },
    "/conformance": { get: { summary: "Machine-readable conformance classes (self-checked)", responses: ok("ConformanceReport") } },
      "/sparql": {
        get: { summary: "SPARQL 1.1 subset (read-only, cost-limited)", parameters: [p("query", "query", true, "URL-encoded SPARQL; SELECT/ASK return SPARQL-JSON, CONSTRUCT returns Turtle")], responses: { "200": { description: "Results" }, "400": { description: "Problem Details (syntax / write refusal)" } } },
        post: {
          summary: "SPARQL 1.1 subset via POST (read-only, cost-limited)",
          description: "Same engine and limits as GET: the query as the raw body with content-type application/sparql-query, or form-encoded query= (application/x-www-form-urlencoded). 4s wall-clock deadline, 200k-solution ceiling.",
          tags: ["agents"],
          requestBody: { required: true, content: { "application/sparql-query": {}, "application/x-www-form-urlencoded": {} } },
          responses: {
            "200": { description: "Results (SELECT/ASK → SPARQL-JSON, CONSTRUCT → Turtle)" },
            "400": { description: "Problem Details (query_required | sparql_syntax | sparql_cost)" },
            "408": { description: "Problem Details (sparql_timeout)" },
            "503": { description: "Problem Details (not_ingested): no build ingested yet" },
          },
        },
      },
      "/mcp": { post: { summary: "Model Context Protocol over Streamable HTTP (see /asyncapi.json)", responses: { "200": { description: "JSON-RPC response or SSE stream" } } } },
      "/llms.txt": { get: { summary: "AI-crawler index", responses: ok("Text") } },
      "/docs": { get: { summary: "Interactive API explorer (zero-CDN HTML over /openapi.json)", responses: { "200": { description: "HTML API explorer" } } } },
      "/asyncapi.json": { get: { summary: "AsyncAPI 3.0: MCP transport + webhook channels", responses: ok("AsyncAPI") } },
    },
    components: {
      securitySchemes: {
        adminToken: {
          type: "http",
          scheme: "bearer",
          description: "ADMIN_TOKEN bearer — the editorial write gate: workflow PUT, sweep, proposal create + transitions, embed seeding. The OAuth role binding (#45) accepts an alternative credential at the editorial gates: an OIDC bearer token issued by OIDC_ISSUER (the identity service's ES256 JWT, verified against its JWKS) whose sub is declared in the register's x-glossarist.identities for the required role; the declared config subjects are the FERIN authorization source of truth. The admin token keeps working everywhere (backward compat), and with OIDC_ISSUER unset every gate is admin-token-only.",
        },
        oidcBearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "OIDC bearer token issued by OIDC_ISSUER whose subject is declared in the register's x-glossarist.identities for the required role (editorial and credential-issuance gates).",
        },
      },
      schemas: {
        Register: register,
        RegisterFeed: registerFeed,
        ConceptSummary: conceptSummary,
        ConceptEntry: conceptEntry,
        SearchHits: searchHits,
        AlignmentCandidate: alignmentCandidate,
        AlignmentCandidatesReport: alignmentCandidatesReport,
        UnifiedSearchResult: unifiedSearchResult,
        FederatedSearchResponse: federatedSearchResponse,
        AskResult: askResult,
        WorkflowSpec: workflowSpec,
        WorkflowEnvelope: workflowEnvelope,
        Iso19135Conformance: iso19135ConformanceSchema,
        WorkflowPutResult: workflowPutResult,
        EditorChange: editorChange,
        CreateProposalRequest: createProposalRequest,
        CreateProposalResult: createProposalResult,
        ProposalEvent: proposalEvent,
        ProposalSummary: proposalSummary,
        ProposalDetail: proposalDetail,
        ProposalTransitionResult: proposalTransitionResult,
        SweepItem: sweepItem,
        SweepReport: sweepReport,
        ItemClass: itemClass,
        Item: item,
        Problem: problem,
      },
    },
    tags: [
      { name: "registers" }, { name: "concepts" }, { name: "search" }, { name: "rdf" }, { name: "agents" },
      { name: "editorial", description: "Workflow configuration, proposals (state machine + PR-bridge publication) and the stale-review sweep; write operations are admin-token gated until OAuth role binding ships" },
      { name: "items", description: "Generic item-class registry and the per-class flag-gated data plane" },
      { name: "system", description: "Liveness, contract documents and admin maintenance routes" },
    ],
  };
}

export async function openapiEndpoint(req: Request): Promise<Response> {
  return json(openapiDocument(new URL(req.url).origin));
}
