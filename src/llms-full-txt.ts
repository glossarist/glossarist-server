// /llms-full.txt — the extended AI-crawler index: everything a model or agent
// needs to consume the register without guessing. Companion to /llms.txt.
import type { Env } from "./types.js";
import { registersWithFeed } from "./register-feed.js";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "Accept, Authorization",
};

function rightsLine(m: Record<string, string>): string {
  let copyright = "";
  try { copyright = JSON.parse(m.site_config || "{}").copyright || ""; } catch { /* neutral */ }
  return `> Rights: vocabulary text © their registries${copyright ? ` — ${copyright}` : ""}.`;
}

export async function llmsFullTxt(_req: Request, env: Env): Promise<Response> {
  const regs = await env.DB.prepare(
    "SELECT id, title, edition, series, languages, concept_count, uri_base FROM registers ORDER BY series, edition",
  ).all();
  const meta = await env.DB.prepare("SELECT key, value FROM meta WHERE key IN ('build_id', 'generated_at', 'lineage_coverage', 'shacl_pass', 'site_config')").all();
  const m = Object.fromEntries((meta.results as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  const feedRegisters = new Set(await registersWithFeed(env, (regs.results as unknown as Record<string, string>[]).map((r) => r.id), m.build_id));

  let title = "Glossarist Vocabulary Service";
  try { title = JSON.parse(m.site_config || "{}").title || title; } catch { /* neutral */ }
  const lines: string[] = [
    `# ${title} — full index`,
    "",
    "> Machine-readable terminology registers (ISO 10241-1-style concept entries, SKOS-compatible JSON-LD).",
    rightsLine(m),
    "",
    "## How to consume",
    "- Interactive explorer: GET /docs (try endpoints live over /openapi.json).",
    "- Concept identifiers: GET /id/{register}/concept/{uuid} — content-negotiated (JSON-LD default; Accept: text/turtle for Turtle).",
    "- Search: GET /v1/search?q=… (keyword) or &semantic=true (vector, cross-lingual when lang omitted).",
    "- Query: GET /sparql?query=… (SPARQL 1.1 subset, read-only; SELECT/ASK → SPARQL JSON, CONSTRUCT/DESCRIBE → Turtle; property paths incl. ^inverse and elt+/elt?).",
    "- Agents: POST /mcp (Model Context Protocol; tools: list_registers, search_concepts, search_concepts_semantic, get_concept, get_lineage, list_editions, resolve_citation, resolve_entity, ask_register, search_all, register_feed, alignment_candidates).",
    "- Change feeds: GET /v1/registers/{id}/feed — the register's Atom 1.0 feed from the ingested build (application/atom+xml; Accept: application/json for the parsed entries); 404 feed-not-available names the build when it carries none.",
    "- Alignment candidates: GET /v1/alignment/candidates?register=a&target=b — bounded semantic + label cross-register mapping candidates for a sample of a's concepts against b (paginated by cursor, daily budget 429 alignment_budget); read-only — ready related entries and POST /v1/proposals payloads ride each candidate.",
    "- Catalogue: GET /dcat (DCAT 3). Provenance: GET /prov (PROV-O). Ontology: GET /ontologies/gloss (+ SHACL shapes at /ontologies/gloss-shacl).",
    "- API reference: GET /openapi.json (OpenAPI 3.1; the full surface incl. editorial + items). Events/streaming: GET /asyncapi.json. Conformance: GET /conformance.",
    "- Editorial workflow (FERIN register procedure): GET /v1/item-classes (registry — glossary/unit/quantity; data plane per-class flag-gated), GET /v1/proposals + GET /v1/proposals/{id} (change requests with append-only event logs; lifecycle draft → submitted → under-review → accepted = PR merge to the dataset repo). Writes are proposals only — the server is a read-only projection of the git SSOT; identity gates are admin-token today, OAuth role binding pending.",
    "",
    "## Build",
    `- build_id: ${m.build_id ?? "none"}`,
    `- generated_at: ${m.generated_at ?? "unknown"}`,
    `- lineage_coverage: ${m.lineage_coverage ?? "0"} (reported honestly: supersession appears only where datasets model it)`,
    `- shacl_validation: ${m.shacl_pass ?? "not run this build"}`,
    "",
    "## Registers",
    "",
  ];

  for (const r of regs.results as unknown as Record<string, string>[]) {
    lines.push(`### ${r.title} (${r.id})`);
    lines.push(`- edition ${r.edition ?? "—"} · series ${r.series ?? "—"} · ${r.concept_count} concepts · languages ${r.languages}`);
    lines.push(`- concept index: /v1/registers/${r.id}/concepts?limit=50`);
    if (feedRegisters.has(r.id)) lines.push(`- change feed: /v1/registers/${r.id}/feed (Atom 1.0)`);
    lines.push(`- published artifacts: ${r.uri_base}`);
    lines.push("");
  }

  lines.push("## Notes for answer generation");
  lines.push("- Cite concepts by their /id IRI and edition — a citation to an edition keeps resolving as that edition's text.");
  lines.push("- Definitions and designations are authoritative per the register's sources (see concept entry `sources`).");
  lines.push("- If a search returns nothing, say so — do not substitute training-data guesses for the registry.");

  return new Response(lines.join("\n") + "\n", { status: 200, headers: { "content-type": "text/plain; charset=utf-8", vary: "accept", ...CORS } });
}
