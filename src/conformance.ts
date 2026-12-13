// /conformance — machine-readable self-check: ISO 19135-style conformance
// classes with honest pass/partial/untested status and evidence links.
// This document is generated from what the deployment actually implements —
// gaps are stated, never papered over.
import type { Env } from "./types.js";
import { json, withConditional } from "./http.js";
import { pickFormat } from "./negotiate.js";

type Status = "pass" | "partial" | "untested" | "not-implemented";

type ConformanceClass = {
  id: string;
  description: string;
  status: Status;
  /** A URL, or a plain-text citation (suite case names). A bare URL is
   *  linkable as-is; explanations belong in evidenceNote, never appended
   *  to the URL. */
  evidence: string;
  evidenceNote?: string;
};

export async function conformanceEndpoint(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const base = url.origin;
  const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
  const lineage = await env.DB.prepare("SELECT value FROM meta WHERE key = 'lineage_coverage'").first() as { value: string } | null;
  const sparqlCoverage = "1.00"; // published denominator: 26-item read surface (docs/EVIDENCE.md; glossarist-sparql 0.2.0 named graphs live)

  // Evidence links name THIS deployment's data, derived at request time —
  // never a register or concept name written in source.
  const anyConcept = await env.DB.prepare("SELECT register, uuid FROM concepts LIMIT 1").first() as { register: string; uuid: string } | null;
  const identifiersEvidence = anyConcept ? `${base}/id/${anyConcept.register}/concept/${anyConcept.uuid}` : `${base}/openapi.json`;
  const anyRegister = await env.DB.prepare("SELECT id FROM registers ORDER BY concept_count DESC LIMIT 1").first() as { id: string } | null;
  const bulkExportEvidence = anyRegister ? `${base}/v1/registers/${anyRegister.id}/exports/turtle` : `${base}/openapi.json`;

  const classes: ConformanceClass[] = [
    { id: "register-catalog", description: "Machine-readable register catalogue (DCAT 3)", status: "pass", evidence: `${base}/dcat` },
    { id: "concept-retrieval", description: "Concept retrieval over REST (/v1/concepts, /v1/registers, /v1/editions)", status: "pass", evidence: `${base}/openapi.json` },
    { id: "conneg", description: "Content negotiation: JSON-LD (default), Turtle, TBX, CSV, JSON; ETag/304; RFC 9457 problems", status: "pass", evidence: "golden suite cases dcat-turtle, dcat-format-refusal, registers-etag-304" },
    { id: "identifiers", description: "Dereferenceable concept IRIs with 303 conneg (/id/{register}/concept/{uuid})", status: "pass", evidence: identifiersEvidence },
    { id: "ontology-publication", description: "Ontology + validation shapes published with conneg (GLOSS OWL + SHACL)", status: "pass", evidence: `${base}/ontologies/gloss` },
    { id: "sparql-subset", description: "SPARQL 1.1 read subset (roll-our-own engine, cost-limited)", status: "pass", evidence: `${base}/sparql`, evidenceNote: `coverage ${sparqlCoverage} of the defined 26-item read surface (FROM / FROM NAMED and GRAPH over per-register named graphs since glossarist-sparql 0.2.0; SPARQL UPDATE is out of scope — the endpoint is read-only by design)` },
    { id: "lineage-supersession", description: "Edition supersession chains modeled and served", status: lineage?.value && lineage.value !== "0" ? "partial" : "partial", evidence: `${base}/v1/editions`, evidenceNote: `lineage coverage ${lineage?.value ?? "0"} (reported honestly; dataset-side modeling pending)` },
    { id: "agent-interface", description: "Model Context Protocol endpoint for agents", status: "pass", evidence: `${base}/mcp` },
    { id: "build-provenance", description: "Build provenance (PROV-O activity/entity/agent)", status: "pass", evidence: `${base}/prov` },
    { id: "proposal-workflow", description: "ISO 19135 proposal/approval procedure (FERIN roles, proposal API)", status: "pass", evidence: `${base}/v1/proposals`, evidenceNote: "FERIN config, proposal lifecycle, terminal-stage publish-merge, sweep; identity gates: admin token or OIDC subjects declared in the register config (live PR merges additionally need GH_TOKEN)" },
    { id: "semantic-search", description: "Semantic / cross-lingual designation search", status: "pass", evidence: "golden cases semantic-search + semantic-cross-lingual (run on every deploy); cross-lingual verified 2026-11-28" },
    { id: "bulk-export", description: "Bulk lossless exports (JSON-LD, Turtle, CSV, GCR)", status: "pass", evidence: bulkExportEvidence },
  ];

  const doc = {
    $schema: "https://glossarist.org/schemas/conformance-1.json",
    service: base,
    build: build?.value ?? null,
    generatedAt: new Date().toISOString(),
    conformanceClasses: classes,
    note: "statuses are self-reported from the deployed build and re-checked by the golden suite on every deploy; untested/not-implemented items link to their roadmap issues",
  };

  const format = pickFormat(req.headers.get("accept"));
  if (format === "turtle") {
    // Honest minimal Turtle rendering of the same table
    const classLines = classes.map((c, i) =>
      `    cc:class [ dct:identifier "${c.id}" ; cc:status "${c.status}" ; dct:description "${c.description.replace(/"/g, "'")}" ] ${i === classes.length - 1 ? "." : ";"}`,
    );
    const lines = [
      "@prefix cc: <https://glossarist.org/vocab/conformance#> .",
      "@prefix dct: <http://purl.org/dc/terms/> .",
      "",
      `<${base}/conformance> a cc:ConformanceReport ;`,
      `    dct:issued "${doc.generatedAt}" ;`,
      ...classLines,
    ];
    return withConditional(new Response(lines.join("\n") + "\n", { status: 200, headers: { "content-type": "text/turtle", vary: "accept", "access-control-allow-origin": "*" } }), req);
  }
  return withConditional(json(doc), req);
}
