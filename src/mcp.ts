// /mcp — MCP over Streamable HTTP (JSON-RPC 2.0, protocol 2025-06-18).
// Tools from the glossarist-mcp package; backend reads D1 directly.
import { createMcpHandler, MCP_TOOL_SCHEMAS, type Backend } from "glossarist-mcp";
import { embedQuery } from "./semantic.js";
import { normalizeDesignation } from "./normalize-designation.js";
import { askEndpoint } from "./ask.js";
import { searchAll } from "./search-all.js";
import { conceptRelations } from "./concept-relations.js";
import { conceptLineage } from "./concept-lineage.js";
import { feedDocument, loadRegisterFeed } from "./register-feed.js";
import { alignmentCandidates } from "./alignment.js";
import type { Env } from "./types.js";

/** Server-owned MCP tool (beyond the embedded glossarist-mcp package tools):
 *  the federated cross-corpus search gateway. Bounded schema, honest refusal
 *  when q is missing. */
export const SEARCH_ALL_TOOL = {
  name: "search_all",
  description: "Federated search across this deployment's configured corpora (SEARCH_CORPORA): queries every corpus search endpoint in parallel, normalizes and merges results with dedupe and deterministic ranking, and reports per-corpus status honestly",
  inputSchema: {
    type: "object",
    required: ["q"],
    additionalProperties: false,
    properties: {
      q: { type: "string", description: "search text" },
      corpora: { type: "array", items: { type: "string" }, description: "restrict to corpus ids" },
      limit: { type: "number", minimum: 1, maximum: 100, description: "max merged results (default 20)" },
    },
  },
} as const;

/** Server-owned MCP tool (beyond the embedded glossarist-mcp package tools):
 *  a register's Atom 1.0 change feed, parsed — the same document
 *  GET /v1/registers/{id}/feed serves for Accept: application/json. Answers
 *  "what changed in this register" straight from the ingested build, and
 *  refuses honestly when the build carries no feed (never synthesizes one). */
export const REGISTER_FEED_TOOL = {
  name: "register_feed",
  description: "The register's Atom 1.0 change feed from the ingested build: one entry per edition when the deployment models edition lineage, otherwise a single current-edition entry, each with its stable edition id, updated timestamp, dataset page and bulk-format enclosures (answers \"what changed in this register\"); reports honestly when the build carries no feed",
  inputSchema: {
    type: "object",
    required: ["register"],
    additionalProperties: false,
    properties: {
      register: { type: "string", description: "register id (see list_registers)" },
    },
  },
} as const;

/** Server-owned MCP tool (beyond the embedded glossarist-mcp package tools):
 *  semantic cross-register alignment candidates (#244) — the same bounded,
 *  read-only report GET /v1/alignment/candidates serves (label + vector arms
 *  merged, label outranks vector-only, ready related entries and proposal
 *  payloads). Never writes: accepted candidates go through POST /v1/proposals. */
export const ALIGNMENT_CANDIDATES_TOOL = {
  name: "alignment_candidates",
  description: "Semantic cross-register alignment candidates between two registers: samples concepts from register a, runs a vector search against target register b and merges it with label matching on normalized designations (label matches outrank vector-only matches); returns the bounded, paginated report of GET /v1/alignment/candidates with paste-ready related entries and ready POST /v1/proposals payloads — read-only, never writes",
  inputSchema: {
    type: "object",
    required: ["register", "target"],
    additionalProperties: false,
    properties: {
      register: { type: "string", description: "source register id (see list_registers)" },
      target: { type: "string", description: "target register id to align against" },
      lang: { type: "string", description: "restrict to one ISO 639 language code" },
      limit: { type: "number", minimum: 1, maximum: 50, description: "max candidates returned (default 20)" },
      cursor: { type: "string", description: "opaque cursor from next_cursor (source sample offset)" },
      min_score: { type: "number", description: "drop candidates below this score (default 0)" },
    },
  },
} as const;

/** The server-owned tools advertised beside the package's (tools/list appends
 *  all of them; each is dispatched below). */
const SERVER_TOOLS = [SEARCH_ALL_TOOL, REGISTER_FEED_TOOL, ALIGNMENT_CANDIDATES_TOOL];

class D1Backend implements Backend {
  constructor(private readonly env: Env) {}

  // Activates once the deployed glossarist-mcp schema list carries the tool
  // (0.2.0); the implementation is ready ahead of that release.
  async semanticSearch(q: string, opts?: { lang?: string; limit?: number }) {
    const limit = Math.min(opts?.limit ?? 10, 25);
    const vector = await embedQuery(this.env, q);
    const queried = await this.env.VECTORIZE.query(vector, {
      topK: limit * (opts?.lang ? 1 : 3),
      returnMetadata: "all",
      ...(opts?.lang ? { namespace: opts.lang } : {}),
    });
    const seen = new Set<string>();
    return (queried.matches ?? [])
      .filter((m: { id: string }) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      })
      .slice(0, limit)
      .map((m: { id: string; score: number; metadata?: Record<string, unknown> }) => ({
        register: m.metadata?.register as string,
        uuid: m.metadata?.uuid as string,
        lang: m.metadata?.lang as string,
        designation: m.metadata?.designation as string,
        identifier: (m.metadata?.identifier as string) || null,
        status: (m.metadata?.status as string) ?? "unknown",
        score: Number(m.score.toFixed(4)),
      }));
  }

  async listRegisters() {
    const rows = await this.env.DB.prepare(
      "SELECT id, title, subtitle, uri_base, languages, concept_count, edition, series FROM registers ORDER BY series, edition",
    ).all();
    return rows.results as unknown as Awaited<ReturnType<Backend["listRegisters"]>>;
  }

  async searchConcepts(q: string, opts?: { lang?: string; register?: string; limit?: number }) {
    // Dual arm (#113 item 3): byte-wise LIKE + the diacritic-folded norm arm —
    // the query is folded with the same normalizer the ingest applied when it
    // wrote designation_norm, so "ampere" reaches "ampère".
    const stripped = q.replace(/[%_]/g, "");
    const like = `%${stripped}%`;
    const normLike = `%${normalizeDesignation(stripped)}%`;
    // All columns qualified: both designations and concepts carry register
    // and uuid, so unqualified names are ambiguous in this join (the bug
    // that broke search_concepts on the live endpoint).
    const rows = await this.env.DB.prepare(
      `SELECT designations.register AS register, designations.uuid AS uuid, concepts.identifier AS identifier,
              designations.lang AS lang, designations.designation AS designation, concepts.status AS status
       FROM designations
       JOIN concepts ON concepts.register = designations.register AND concepts.uuid = designations.uuid
       WHERE (designations.designation LIKE ? OR designations.designation_norm LIKE ?) ${opts?.lang ? "AND designations.lang = ?" : ""} ${opts?.register ? "AND designations.register = ?" : ""}
       ORDER BY designations.designation LIMIT ?`,
    ).bind(
      like,
      normLike,
      ...(opts?.lang ? [opts.lang] : []),
      ...(opts?.register ? [opts.register] : []),
      Math.min(opts?.limit ?? 25, 100),
    ).all();
    return (rows.results as Record<string, string>[]).map((r) => ({
      register: r.register, uuid: r.uuid, identifier: r.identifier, designation: r.designation, lang: r.lang, status: r.status,
    }));
  }

  async getConcept(uuid: string, register: string) {
    const row = await this.env.DB.prepare(
      "SELECT uuid, identifier, status, title_eng FROM concepts WHERE register = ? AND uuid = ?",
    ).bind(register, uuid).first();
    if (!row) return null;
    const designations = await this.env.DB.prepare(
      "SELECT lang, designation FROM designations WHERE register = ? AND uuid = ?",
    ).bind(register, uuid).all();
    const relations = await conceptRelations(this.env, register, uuid);
    const sources = await this.env.DB.prepare(
      "SELECT urn, clause, kind FROM concept_sources WHERE register = ? AND uuid = ?",
    ).bind(register, uuid).all();
    const reg = await this.env.DB.prepare("SELECT uri_base FROM registers WHERE id = ?").bind(register).first() as { uri_base: string } | null;
    return {
      register,
      uuid: String(row.uuid),
      identifier: (row.identifier as string) ?? null,
      status: (row.status as string) ?? "valid",
      designations: Object.fromEntries((designations.results as { lang: string; designation: string }[]).map((d) => [d.lang, d.designation])),
      relations,
      sources: sources.results as { urn: string; clause: string | null; kind: string | null }[],
      artifacts: reg?.uri_base ? {
        jsonld: `${reg.uri_base}/data/${register}/concepts/${uuid}.jsonld`,
        ttl: `${reg.uri_base}/data/${register}/concepts/${uuid}.ttl`,
        tbx: `${reg.uri_base}/data/${register}/concepts/${uuid}.tbx`,
      } : undefined,
    };
  }

  async getLineage(uuid: string, register: string) {
    const lineage = await conceptLineage(this.env, register, uuid);
    const coverage = await this.env.DB.prepare("SELECT value FROM meta WHERE key = 'lineage_coverage'").first() as { value: string } | null;
    return { lineage, lineage_coverage: coverage?.value ?? "0", note: "lineage edges are the datasets' own modeled supersedes/equivalent edges; to_uuid is \"<register>:<concept id>\"" };
  }

  // #48 design note §6: resolve, never trust — the entity's attestation
  // summary and last verification snapshot, never a verdict of our own.
  async resolveEntity(query: string, opts?: { register?: string; limit?: number }) {
    const q = query.replace(/[%_]/g, "");
    const rows = await this.env.DB.prepare(
      `SELECT e.register, e.uuid, e.name, e.kind, i.status,
              (SELECT COUNT(*) FROM attestations a WHERE a.register = e.register AND a.uuid = e.uuid) AS attestations,
              (SELECT s.summary FROM verification_snapshots s WHERE s.register = e.register AND s.uuid = e.uuid) AS last_verification
         FROM entity_names e LEFT JOIN items i ON i.register = e.register AND i.uuid = e.uuid
        WHERE e.name LIKE ? ${opts?.register ? "AND e.register = ?" : ""} ORDER BY e.register, e.name LIMIT ?`,
    ).bind(`%${q}%`, ...(opts?.register ? [opts.register] : []), Math.min(opts?.limit ?? 10, 25)).all() as { results: { register: string; uuid: string; name: string; kind: string | null; status: string | null; attestations: number; last_verification: string | null }[] };
    return rows.results.map((r) => ({ ...r, last_verification: r.last_verification ? JSON.parse(r.last_verification) : null }));
  }

  // Ask the register (the same /v1/ask read model); a disabled deployment
  // answers with the honest note, never a fabricated answer.
  async askRegister(q: string, opts?: { mode?: "search" | "answer"; lang?: string; limit?: number }) {
    const url = new URL("https://local/v1/ask");
    url.searchParams.set("q", q);
    url.searchParams.set("mode", opts?.mode ?? "answer");
    if (opts?.lang) url.searchParams.set("lang", opts.lang);
    if (opts?.limit) url.searchParams.set("limit", String(opts.limit));
    const res = await askEndpoint(new Request(url.toString()), this.env, url);
    if (!res.ok) {
      const p = (await res.json()) as { title?: string; detail?: string };
      return { query: q, mode: opts?.mode ?? "answer", backend: "none", model: null, answer: null, citations: [], note: `${p.title ?? "ask unavailable"}${p.detail ? ` — ${p.detail}` : ""}` };
    }
    return (await res.json()) as Awaited<ReturnType<NonNullable<Backend["askRegister"]>>>;
  }

  async resolveCitation(urn: string, register?: string) {
    const rows = await this.env.DB.prepare(
      `SELECT register, record FROM sources WHERE urn = ? ${register ? "AND register = ?" : ""}`,
    ).bind(...(register ? [urn, register] : [urn])).all();
    if (rows.results.length === 0) return null;
    return { urn, records: (rows.results as { register: string; record: string }[]).map((r) => ({ register: r.register, record: JSON.parse(r.record) })) };
  }
}

type JsonRpcEnvelope = { id?: unknown; method?: unknown; params?: unknown };

function paramsOf(req: JsonRpcEnvelope): { name?: unknown; arguments?: unknown } {
  return req.params && typeof req.params === "object"
    ? req.params as { name?: unknown; arguments?: unknown }
    : {};
}

/** Wrap the package MCP handler with the server-owned tools (search_all,
 *  register_feed, alignment_candidates): tools/list advertises them and
 *  tools/call dispatches them here; every other request passes through
 *  unchanged. */
async function handleWithServerTools(
  body: unknown,
  env: Env,
  handle: (body: unknown) => Promise<Record<string, unknown> | null>,
): Promise<Record<string, unknown> | null> {
  const req = body as JsonRpcEnvelope | null;
  if (req && typeof req === "object" && req.method === "tools/list") {
    const response = await handle(body);
    const result = response?.result as { tools?: unknown[] } | undefined;
    if (result && Array.isArray(result.tools)) {
      result.tools = [...result.tools, ...SERVER_TOOLS];
    }
    return response;
  }
  if (req && typeof req === "object" && req.method === "tools/call") {
    const params = paramsOf(req);
    if (params.name === REGISTER_FEED_TOOL.name) {
      const rawArgs = params.arguments && typeof params.arguments === "object"
        ? params.arguments as { register?: unknown }
        : {};
      const register = typeof rawArgs.register === "string" ? rawArgs.register.trim() : "";
      const reply = (text: string, isError: boolean) => ({
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: { content: [{ type: "text", text }], isError },
      });
      if (!register) return reply("register_feed refused: register is required (a register id — list_registers names them)", true);
      const loaded = await loadRegisterFeed(env, register);
      if (loaded.kind === "unknown_register") return reply(`register_feed: unknown register "${register}" — list_registers names the registers this deployment serves`, true);
      if (loaded.kind === "not_ingested") return reply("register_feed: no build has been ingested yet", true);
      if (loaded.kind === "feed_not_available") return reply(`register_feed: build ${loaded.build} carries no Atom feed for ${register} — no feed is synthesized; re-ingest a build that emits one`, true);
      return reply(JSON.stringify(feedDocument(register, loaded), null, 2), false);
    }
    if (params.name === "search_all") {
      const rawArgs = params.arguments && typeof params.arguments === "object"
        ? params.arguments as { q?: unknown; corpora?: unknown; limit?: unknown }
        : {};
      const q = typeof rawArgs.q === "string" ? rawArgs.q.trim() : "";
      if (!q) {
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: {
            content: [{ type: "text", text: "search_all refused: q is required (a non-empty search string)" }],
            isError: true,
          },
        };
      }
      const corpora = Array.isArray(rawArgs.corpora)
        ? rawArgs.corpora.filter((v): v is string => typeof v === "string")
        : undefined;
      const limit = typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit) ? rawArgs.limit : undefined;
      try {
        const out = await searchAll(env, { q, corpora, limit });
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], isError: false },
        };
      } catch (e) {
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: { content: [{ type: "text", text: (e as Error).message || String(e) }], isError: true },
        };
      }
    }
    if (params.name === ALIGNMENT_CANDIDATES_TOOL.name) {
      const rawArgs = params.arguments && typeof params.arguments === "object"
        ? params.arguments as { register?: unknown; target?: unknown; lang?: unknown; limit?: unknown; cursor?: unknown; min_score?: unknown }
        : {};
      const reply = (text: string, isError: boolean) => ({
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: { content: [{ type: "text", text }], isError },
      });
      const register = typeof rawArgs.register === "string" ? rawArgs.register.trim() : "";
      const target = typeof rawArgs.target === "string" ? rawArgs.target.trim() : "";
      if (!register) return reply("alignment_candidates refused: register is required (a source register id — list_registers names them)", true);
      if (!target) return reply("alignment_candidates refused: target is required (a target register id — list_registers names them)", true);
      const lang = typeof rawArgs.lang === "string" ? rawArgs.lang : undefined;
      const limit = typeof rawArgs.limit === "number" || typeof rawArgs.limit === "string" ? rawArgs.limit : undefined;
      const cursor = typeof rawArgs.cursor === "number" || typeof rawArgs.cursor === "string" ? rawArgs.cursor : undefined;
      const minScore = typeof rawArgs.min_score === "number" || typeof rawArgs.min_score === "string" ? rawArgs.min_score : undefined;
      try {
        const outcome = await alignmentCandidates(env, { register, target, lang, limit, cursor, minScore });
        if (outcome.kind === "error") {
          return reply(`alignment_candidates refused: ${outcome.code} — ${outcome.title}${outcome.detail ? ` (${outcome.detail})` : ""}`, true);
        }
        return reply(JSON.stringify(outcome.report, null, 2), false);
      } catch (e) {
        return reply((e as Error).message || String(e), true);
      }
    }
  }
  return handle(body);
}

export async function mcpEndpoint(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "POST with a JSON-RPC 2.0 body (initialize, tools/list, tools/call)" } }), {
      status: 405,
      headers: { "content-type": "application/json", "allow": "POST", "access-control-allow-origin": "*" },
    });
  }
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), { status: 400, headers: { "content-type": "application/json" } });
  }
  const handle = createMcpHandler(new D1Backend(env));
  const response = await handleWithServerTools(body, env, handle);
  if (response === null) return new Response(null, { status: 202 });
  return new Response(JSON.stringify(response), { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}

export { MCP_TOOL_SCHEMAS };
