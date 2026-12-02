// /v1/ask — the #37 AI Search trial. The route's contract is honest
// degradation at every unconfigured layer (flag off → 409, binding missing →
// 503, query missing → 400, binding failure → 502) and cited results in both
// modes when configured. The binding seam is a real in-memory object with
// the exact binding interface (search/chatCompletions) — no framework mocks.
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

class MemBinding {
  lastSearch: unknown = null;
  lastChat: unknown = null;
  failWith: string | null = null;

  async search(opts: { query?: string; ai_search_options?: Record<string, unknown> }) {
    this.lastSearch = opts;
    if (this.failWith) throw new Error(this.failWith);
    return {
      chunks: [
        { id: "c1", type: "text", score: 0.91234, text: "ampere: SI unit of electric current", item: { key: "vocab/si-units/concepts/ampere.html", timestamp: 1 } },
        { id: "c2", type: "text", score: 0.5, text: "volt: SI derived unit", item: { key: "vocab/si-units/concepts/volt.html" } },
      ],
    };
  }

  async chatCompletions(opts: { messages: { role: string; content: string }[]; model?: string }) {
    this.lastChat = opts;
    return {
      chunks: [{ id: "c1", type: "text", score: 0.9, text: "ampere: SI unit of electric current", item: { key: "vocab/si-units/concepts/ampere.html" } }],
      choices: [{ message: { content: "The ampere is the SI unit of electric current [1]." } }],
    };
  }
}

function makeEnv(over: Partial<Env> = {}): Env {
  return { ASK_SEARCH: new MemBinding(), ...over } as unknown as Env;
}

const ask = (env: Env, q = "?q=ampere") =>
  dispatch(new Request(`https://local/v1/ask${q}`), env, new URL(`https://local/v1/ask${q}`));

describe("ask endpoint (#37)", () => {
  it("409 with an honest detail when the flag is off (the shipped default)", async () => {
    const res = await ask(makeEnv());
    expect(res.status).toBe(409);
    const body = await res.json() as { type: string; detail?: string };
    expect(body.type.split("/").pop()).toBe("ask_disabled");
    expect(body.detail).toContain("ASK_ENABLED");
  });

  it("503 when enabled but no instance is bound", async () => {
    const res = await ask(makeEnv({ ASK_ENABLED: "true", ASK_SEARCH: undefined }));
    expect(res.status).toBe(503);
    const body = await res.json() as { type: string };
    expect(body.type.split("/").pop()).toBe("ask_unconfigured");
  });

  it("400 when q is missing", async () => {
    const res = await ask(makeEnv({ ASK_ENABLED: "true" }), "");
    expect(res.status).toBe(400);
    const body = await res.json() as { type: string };
    expect(body.type.split("/").pop()).toBe("query_required");
  });

  it("search mode returns scored citations with sources", async () => {
    const binding = new MemBinding();
    const res = await ask(makeEnv({ ASK_ENABLED: "true", ASK_SEARCH: binding }), "?q=ampere&limit=2");
    expect(res.status).toBe(200);
    const body = await res.json() as { query: string; mode: string; citations: { score: number; source: string | null; excerpt: string }[] };
    expect(body.query).toBe("ampere");
    expect(body.mode).toBe("search");
    expect(body.citations).toHaveLength(2);
    expect(body.citations[0].score).toBe(0.9123);
    expect(body.citations[0].source).toContain("ampere");
    // one retrieval per request, capped at the requested limit
    expect((binding.lastSearch as { ai_search_options?: { retrieval?: { max_num_results?: number } } }).ai_search_options?.retrieval?.max_num_results).toBe(2);
  });

  it("answer mode generates an answer over retrieved chunks", async () => {
    const binding = new MemBinding();
    const res = await ask(makeEnv({ ASK_ENABLED: "true", ASK_SEARCH: binding, ASK_MODEL: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }), "?q=what+is+an+ampere&mode=answer");
    expect(res.status).toBe(200);
    const body = await res.json() as { mode: string; answer: string | null; citations: unknown[] };
    expect(body.mode).toBe("answer");
    expect(body.answer).toContain("ampere");
    expect(body.citations).toHaveLength(1);
    const chat = binding.lastChat as { messages: { role: string; content: string }[]; model?: string };
    expect(chat.model).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(chat.messages.some((m) => m.role === "system")).toBe(true);
  });

  it("502 with the upstream message when the binding fails", async () => {
    const binding = new MemBinding();
    binding.failWith = "instance not found";
    const res = await ask(makeEnv({ ASK_ENABLED: "true", ASK_SEARCH: binding }));
    expect(res.status).toBe(502);
    const body = await res.json() as { type: string; detail?: string };
    expect(body.type.split("/").pop()).toBe("ask_failed");
    expect(body.detail).toContain("instance not found");
  });

  it("limit is clamped to the 1..20 band", async () => {
    const binding = new MemBinding();
    const res = await ask(makeEnv({ ASK_ENABLED: "true", ASK_SEARCH: binding }), "?q=x&limit=500");
    expect(res.status).toBe(200);
    expect((binding.lastSearch as { ai_search_options?: { retrieval?: { max_num_results?: number } } }).ai_search_options?.retrieval?.max_num_results).toBe(20);
  });
});
