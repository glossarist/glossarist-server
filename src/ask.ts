// /v1/ask — the #37 AI Search trial. Natural-language questions answered
// from a Cloudflare AI Search instance bound to this Worker (ASK_SEARCH),
// retrieving chunks indexed from the published vocab site and optionally
// generating a cited answer over them. The trial is flag-gated (ASK_ENABLED)
// and answers honestly at every unconfigured layer: no fabricated answers,
// no silent fallback to keyword search. One retrieval (+ optional
// generation) per request — spend is capped by construction.
import { json, problem } from "./http.js";
import type { Env } from "./types.js";

type RawChunk = {
  id?: string;
  type?: string;
  score?: number;
  text?: string;
  item?: { key?: string; timestamp?: number };
};

function chunksOf(res: unknown): RawChunk[] {
  const r = res as { chunks?: RawChunk[]; data?: RawChunk[] } | null;
  return r?.chunks ?? r?.data ?? [];
}

function citationsOf(chunks: RawChunk[]) {
  return chunks.map((c) => ({
    score: typeof c.score === "number" ? Number(c.score.toFixed(4)) : null,
    source: c.item?.key ?? null,
    excerpt: typeof c.text === "string" ? c.text.slice(0, 400) : null,
  }));
}

const SYSTEM_PROMPT =
  "You answer questions about the OIML VIM terminology register. Ground every answer in the retrieved concept entries and cite them. If the retrieved content does not answer the question, say so honestly.";

export async function askEndpoint(req: Request, env: Env, url: URL): Promise<Response> {
  if (env.ASK_ENABLED !== "true") {
    return problem(
      409,
      "ask_disabled",
      "The AI Search trial is not enabled on this deployment",
      "set ASK_ENABLED=true and bind the AI Search instance (ASK_SEARCH) to activate the time-boxed trial (#37)",
    );
  }
  const binding = env.ASK_SEARCH;
  if (!binding) {
    return problem(
      503,
      "ask_unconfigured",
      "No AI Search instance is bound on this deployment",
      "create the instance and add the ai_search binding ASK_SEARCH — see docs/EVIDENCE.md #37 for the runbook",
    );
  }
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (!q) return problem(400, "query_required", "The q query parameter is required");
  const mode = url.searchParams.get("mode") === "answer" ? "answer" : "search";
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 8), 1), 20);
  try {
    if (mode === "search") {
      const res = await binding.search({
        query: q,
        ai_search_options: { retrieval: { max_num_results: limit } },
      });
      const chunks = chunksOf(res);
      return json({ query: q, mode, citations: citationsOf(chunks) });
    }
    const model = env.ASK_MODEL;
    const res = await binding.chatCompletions({
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: q },
      ],
      ...(model ? { model } : {}),
      ai_search_options: { retrieval: { max_num_results: limit } },
    });
    const chat = res as { choices?: { message?: { content?: string } }[]; chunks?: RawChunk[] };
    return json({
      query: q,
      mode,
      answer: chat.choices?.[0]?.message?.content ?? null,
      citations: citationsOf(chat.chunks ?? []),
    });
  } catch (e) {
    return problem(502, "ask_failed", "AI Search query failed", String((e as Error).message).slice(0, 200));
  }
}
