// /llms.txt — the AI-discovery surface for this deployment.
import type { Env } from "./types.js";
import { registersWithFeed } from "./register-feed.js";

export async function llmsTxt(_req: Request, env: Env): Promise<Response> {
  const [regs, cfgRow] = await Promise.all([
    env.DB.prepare("SELECT id, title, concept_count FROM registers ORDER BY id").all(),
    env.DB.prepare("SELECT value FROM meta WHERE key = 'site_config'").first() as Promise<{ value: string } | null>,
  ]);
  const registers = regs.results as { id: string; title: string; concept_count: number }[];
  // Only feeds the ingested build really carries are advertised.
  const feedRegisters = new Set(await registersWithFeed(env, registers.map((r) => r.id)));
  let title = "Glossarist Server";
  try { title = JSON.parse(cfgRow?.value || "{}").title || title; } catch { /* neutral */ }
  const lines = [
    `# ${title}`,
    "",
    "Machine-readable terminology registers (glossarist v3 model; SKOS-compatible JSON-LD).",
    "",
    "## Surfaces",
    "- [Interactive API explorer](/docs): try every GET endpoint and copy curl commands (backed by /openapi.json)",
    "- [Vocab API](/openapi.json): REST over registers, concepts, lineage, relations, sources, exports, item classes, editorial workflow",
    "- [Register change feeds](/v1/registers/{id}/feed): Atom 1.0 per register (application/atom+xml; Accept: application/json for the parsed entries)",
    "- [Alignment candidates](/v1/alignment/candidates?register={a}&target={b}): semantic + label cross-register mapping candidates (bounded, paginated, read-only)",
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
    ...registers.map(
      (r) => `- [${r.title ?? r.id}](/v1/registers/${r.id}/concepts?limit=50): ${r.concept_count} concepts`,
    ),
    ...(feedRegisters.size === 0 ? [] : [
      "",
      "## Change feeds (Atom 1.0)",
      ...registers.filter((r) => feedRegisters.has(r.id)).map(
        (r) => `- [${r.title ?? r.id}](/v1/registers/${r.id}/feed): one entry per edition, updated at build time`,
      ),
    ]),
    "",
    "All data © their registers' owners — see /dcat and each register's rights metadata.",
  ];
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
