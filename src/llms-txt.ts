// /llms.txt — the AI-discovery surface for this deployment.
import type { Env } from "./types.js";
import { json } from "./http.js";

export async function llmsTxt(_req: Request, env: Env): Promise<Response> {
  const regs = await env.DB.prepare("SELECT id, title, concept_count FROM registers ORDER BY id").all();
  const lines = [
    "# Glossarist Server",
    "",
    "Machine-readable terminology registers (glossarist v3 model; SKOS-compatible JSON-LD).",
    "",
    "## Surfaces",
    "- [Vocab API](/openapi.json): REST over registers, concepts, lineage, relations, sources, exports, item classes, editorial workflow",
    "- [SPARQL endpoint](/sparql): SPARQL 1.1 subset (read-only) — GET /sparql?query=…",
    "- [MCP](/mcp): Model Context Protocol over Streamable HTTP (JSON-RPC 2.0)",
    "- [Concept IRIs](/id/{register}/concept/{uuid}): dereferenceable, content-negotiated",
    "- [DCAT catalog](/dcat): datasets, distributions, services, rights (JSON-LD/Turtle)",
    "- [PROV-O provenance](/prov): what produced the current build",
    "- [Ontologies](/ontologies): GLOSS ontology artifacts (JSON-LD/Turtle)",
    "",
    "## Editorial workflow (FERIN register procedure)",
    "- [Item classes](/v1/item-classes): registry — glossary (class #1), unit, quantity; data plane per-class flag-gated",
    "- [Proposals](/v1/proposals): change requests (draft → submitted → under-review → accepted = PR merge to the dataset repo)",
    "- Writes are proposals only — the server is a read-only projection of the git SSOT. Proposal creation and transitions are identity-gated (admin token today; OAuth role binding pending).",
    "",
    "## Registers",
    ...((regs.results as { id: string; title: string; concept_count: number }[]).map(
      (r) => `- [${r.title ?? r.id}](/v1/registers/${r.id}/concepts?limit=50): ${r.concept_count} concepts`,
    )),
    "",
    "All data © their registers' owners — see /dcat and each register's rights metadata.",
  ];
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
