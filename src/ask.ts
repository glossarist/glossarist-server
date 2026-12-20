// /v1/ask — "ask the register". Natural-language questions answered from the
// register's own entries, with citations.
//
// Two backends, chosen by configuration:
//  - `ASK_SEARCH` bound → Cloudflare AI Search (managed hybrid retrieval +
//    generation; the #37 trial).
//  - else, with `ASK_ENABLED=true` → retrieval-augmented generation on the
//    stack the register already runs: the query is embedded with the same
//    bge-m3 model that serves /v1/search?semantic=true, the top entries are
//    pulled from the Vectorize index, their definitions are read from the
//    published concept documents, and a Workers AI text model writes the
//    answer over exactly that context. Nothing is answered from memory.
//
// Honest at every unconfigured or exhausted layer (409 flag off, 503 no
// backend, 429 daily budget, 400 missing query), and one retrieval + at most
// one generation per request.
import { json, problem } from "./http.js";
import { EMBED_MODEL, embedQuery } from "./semantic.js";
import { deployment, sitePrefix } from "./deployment.js";
import { assertWorkersAiModel, egressAllowedOrigins, egressFetch } from "./egress.js";
import { graphNeighbors } from "./ask-graph.js";
import type { Env } from "./types.js";

type RawChunk = { id?: string; type?: string; score?: number; text?: string; item?: { key?: string } };
type VectorMatch = { id: string; score: number; metadata?: Record<string, unknown> };
type Hit = { register: string; uuid: string; lang: string; designation: string; identifier: string | null };
const hitOf = (m: VectorMatch): Hit => ({ register: String(m.metadata?.register), uuid: String(m.metadata?.uuid), lang: String(m.metadata?.lang), designation: String(m.metadata?.designation), identifier: (m.metadata?.identifier as string) || null });
const STOP_WORDS = new Set(["what", "which", "where", "when", "difference", "between", "about", "does", "define", "definition", "meaning", "explain", "this", "that", "than", "from", "into", "with", "their", "there", "were", "have", "been", "also", "metrology", "term", "terms", "concept"]);

const GENERATION_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_QUERY_CHARS = 500;
// Approximate (per-isolate race): a runaway client cannot turn the register
// into an open chat endpoint. Reset daily; counted in D1 meta.
const DAILY_BUDGET = Number(process.env.ASK_DAILY_BUDGET ?? 300);

function chunksOf(res: unknown): RawChunk[] {
  const r = res as { chunks?: RawChunk[]; data?: RawChunk[] } | null;
  return r?.chunks ?? r?.data ?? [];
}
const citationsOf = (chunks: RawChunk[]) =>
  chunks.map((c) => ({ score: typeof c.score === "number" ? Number(c.score.toFixed(4)) : null, source: c.item?.key ?? null, excerpt: typeof c.text === "string" ? c.text.slice(0, 400) : null }));

/**
 * The system prompt, derived from the deployment (its site-config title and
 * dataset-group labels) — no client or register names in source. The scope
 * statement is the deployment's own: answer only from the retrieved entries,
 * cite them, and refuse what they do not answer.
 */
async function systemPrompt(env: Env): Promise<string> {
  let title = "the terminology registers";
  let scope = "";
  try {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'site_config'").first() as { value: string } | null;
    const cfg = row?.value ? JSON.parse(row.value) as { title?: string; datasetGroups?: { label?: string }[] } : {};
    title = cfg.title || title;
    const labels = (cfg.datasetGroups ?? []).map((g) => g.label).filter(Boolean);
    if (labels.length) scope = ` These registers cover: ${labels.join("; ")}.`;
  } catch { /* the neutral prompt below still scopes the model correctly */ }
  return (
    `You answer questions about ${title}.` + scope +
    " Answer ONLY from the register entries given below. Cite the entries you use by their bracketed reference — [register clause], e.g. [example-register 1.1]. " +
    "If the entries do not answer the question, say plainly that the registers have no entry for it — never guess. Keep the answer to at most three sentences."
  );
}

function definitionsOf(doc: Record<string, unknown>, lang: string | null): string[] {
  const locs = (doc["gl:localizedConcept"] ?? {}) as Record<string, Record<string, unknown>>;
  const order = lang ? [lang, "eng", ...Object.keys(locs)] : ["eng", ...Object.keys(locs)];
  for (const l of order) {
    const defs = (locs[l]?.["gl:definition"] ?? []) as { "gl:content"?: string }[];
    const texts = defs.map((d) => d["gl:content"]).filter((t): t is string => typeof t === "string" && t.trim() !== "");
    if (texts.length) return texts.map((t) => t.replace(/\s+/g, " ").trim());
  }
  return [];
}

/** The published concept document: the browser mount's site tree in R2, else the tenant's static host. */
async function conceptDoc(env: Env, register: string, uuid: string, buildId: string | null, requestOrigin: string): Promise<Record<string, unknown> | null> {
  try {
    const mount = deployment(env).browserMount;
    if (buildId && mount) {
      const obj = await env.ARTIFACTS.get(`builds/${buildId}/${sitePrefix(mount)}/data/${register}/concepts/${encodeURIComponent(uuid)}.json`);
      if (obj) return JSON.parse(await obj.text()) as Record<string, unknown>;
    }
    const reg = await env.DB.prepare("SELECT uri_base FROM registers WHERE id = ?").bind(register).first() as { uri_base: string | null } | null;
    if (!reg?.uri_base) return null;
    const allowed = egressAllowedOrigins(env, requestOrigin, [reg.uri_base]);
    const res = await egressFetch(`${reg.uri_base}/data/${register}/concepts/${encodeURIComponent(uuid)}.json`, allowed, { signal: AbortSignal.timeout(4_000), headers: { accept: "application/json" } });
    if (!res || !res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null; // the entry is cited by designation only — stated, not hidden
  }
}

async function takeBudget(env: Env): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'ask_daily'").first() as { value: string } | null;
  let used = 0;
  try { const parsed = JSON.parse(row?.value ?? "{}") as { day?: string; n?: number }; if (parsed.day === today) used = parsed.n ?? 0; } catch { /* fresh day */ }
  if (used >= DAILY_BUDGET) return false;
  await env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('ask_daily', ?)").bind(JSON.stringify({ day: today, n: used + 1 })).run();
  return true;
}

export async function askEndpoint(req: Request, env: Env, url: URL): Promise<Response> {
  if (env.ASK_ENABLED !== "true") {
    return problem(409, "ask_disabled", "Ask-the-register is not enabled on this deployment", 'set ASK_ENABLED="true" in wrangler.<name>.jsonc vars, deploy, and run scripts/embed-walk.mjs');
  }
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (!q) return problem(400, "query_required", "The q query parameter is required");
  if (q.length > MAX_QUERY_CHARS) return problem(400, "query_too_long", `The question is limited to ${MAX_QUERY_CHARS} characters`);
  const mode = url.searchParams.get("mode") === "answer" ? "answer" : "search";
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 6), 1), 10);
  const lang = url.searchParams.get("lang");
  const graphOn = url.searchParams.get("graph") !== "off";

  // Backend 1: Cloudflare AI Search, when an instance is bound (#37 trial).
  if (env.ASK_SEARCH) {
    try {
      if (mode === "search") {
        const res = await env.ASK_SEARCH.search({ query: q, ai_search_options: { retrieval: { max_num_results: limit } } });
        return json({ query: q, mode, backend: "ai-search", citations: citationsOf(chunksOf(res)) });
      }
      const chat = (await env.ASK_SEARCH.chatCompletions({
        messages: [{ role: "system", content: await systemPrompt(env) }, { role: "user", content: q }],
        ...(env.ASK_MODEL ? { model: assertWorkersAiModel(env.ASK_MODEL) } : {}),
        ai_search_options: { retrieval: { max_num_results: limit } },
      })) as { choices?: { message?: { content?: string } }[]; chunks?: RawChunk[] };
      return json({ query: q, mode, backend: "ai-search", answer: chat.choices?.[0]?.message?.content ?? null, citations: citationsOf(chat.chunks ?? []) });
    } catch (e) {
      return problem(502, "ask_failed", "AI Search query failed", String((e as Error).message).slice(0, 200));
    }
  }

  // Backend 2: retrieval over the register's own vector index + generation.
  try {
    // A whole question is one vector: for "calibration and verification" it
    // sits near "calibration" and "verification" never surfaces. The question
    // and its key terms are embedded in ONE model call and retrieved
    // separately; results are fused (question weighted above terms), one entry
    // per concept, at most two per identical term so editions and sibling
    // recommendations do not crowd out the rest of the question.
    const terms = [...new Set(q.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP_WORDS.has(w)))].slice(0, 4);
    const embedded = (await env.AI.run(assertWorkersAiModel(EMBED_MODEL), { text: [q, ...terms] })) as { data: number[][] };
    const weighted = new Map<string, { hit: Omit<Hit, "score">; score: number }>();
    for (const [i, vector] of embedded.data.entries()) {
      const queried = await env.VECTORIZE.query(vector, { topK: limit * 3, returnMetadata: "all", ...(lang ? { namespace: lang } : {}) });
      for (const m of (queried.matches ?? []) as VectorMatch[]) {
        const key = `${m.metadata?.register}:${m.metadata?.uuid}`;
        const score = m.score * (i === 0 ? 1 : 0.85);
        if ((weighted.get(key)?.score ?? -1) < score) weighted.set(key, { hit: hitOf(m), score });
      }
    }
    const perTerm = new Map<string, number>();
    const hits = [...weighted.values()]
      .sort((x, y) => y.score - x.score)
      .filter(({ hit }) => { const n = perTerm.get(hit.designation) ?? 0; if (n >= 2) return false; perTerm.set(hit.designation, n + 1); return true; })
      .slice(0, limit)
      .map(({ hit, score }) => ({ ...hit, score: Number(score.toFixed(4)) }));

    type AskCitation = {
      register: string; uuid: string; identifier: string | null; designation: string; lang: string; score: number | null;
      definition?: string;
      via?: { register: string; uuid: string; predicate: string; direction: "outgoing" | "incoming" };
    };
    const citations: AskCitation[] = hits.map((h) => ({ register: h.register, uuid: h.uuid, identifier: h.identifier, designation: h.designation, lang: h.lang, score: h.score }));
    if (mode === "search" || hits.length === 0) {
      return json({ query: q, mode, backend: "rag", model: null, answer: null, citations, note: hits.length === 0 ? "no register entry matched the question" : undefined });
    }
    // Only generation spends budget; retrieval stays available when it is used up.
    if (!(await takeBudget(env))) return problem(429, "ask_budget", "The daily answer budget is used up", "retrieval-only mode (mode=search) remains available");

    const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
    const hitDocs = await Promise.all(hits.map((h) => conceptDoc(env, h.register, h.uuid, build?.value ?? null, url.origin)));
    const entries = hits.map((h, i) => ({ ...h, definitions: definitionsOf(hitDocs[i] ?? {}, lang) }));
    // GraphRAG (#216): one hop over typed relations, edition lineage and n-ary
    // hyperedge members. `graph=off` is the A/B control (the flat RAG).
    const graph = graphOn ? await graphNeighbors(env, hits, hitDocs, { lang, perHit: 3, max: 6 }) : [];
    const context = [
      ...entries.map((e) => `[${e.register} ${e.identifier ?? e.uuid}] ${e.designation} (${e.lang})` + (e.definitions.length ? ` — ${e.definitions.join(" / ")}` : " — (definition not available)")),
      ...graph.map((n) => `[${n.register} ${n.identifier ?? n.uuid}] ${n.designation} (${n.lang}) — ${n.definition ?? "(definition not available)"} (via ${n.via.predicate} from [${n.via.register} ${n.via.uuid}])`),
    ].join("\n");
    const model = assertWorkersAiModel(env.ASK_MODEL || GENERATION_MODEL);
    const generated = (await env.AI.run(model, {
      messages: [
        { role: "system", content: await systemPrompt(env) },
        { role: "user", content: `${q}\n\nRegister entries:\n${context}` },
      ],
      max_tokens: 300,
    })) as { response?: string };
    const answer = typeof generated.response === "string" ? generated.response.trim() : null;
    for (const c of citations) {
      const e = entries.find((x) => x.register === c.register && x.uuid === c.uuid);
      if (e?.definitions.length) c.definition = e.definitions[0];
    }
    for (const n of graph) {
      citations.push({
        register: n.register, uuid: n.uuid, identifier: n.identifier, designation: n.designation, lang: n.lang, score: null,
        ...(n.definition ? { definition: n.definition } : {}),
        via: n.via,
      });
    }
    return json({ query: q, mode, backend: "rag", model, answer, citations });
  } catch (e) {
    return problem(502, "ask_failed", "Answer generation failed", String((e as Error).message).slice(0, 200));
  }
}
