// Egress controls for the Worker's AI/ask path (#219): Workers AI model ids
// must be Cloudflare Workers AI models and the only URL fetch on the path is
// allow-listed to the deployment / register origins.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertWorkersAiModel, egressAllowedOrigins, egressFetch, egressUrlAllowed } from "../src/egress.js";
import type { Env } from "../src/types.js";

const src = (name: string) => readFileSync(join(process.cwd(), "src", name), "utf-8");

describe("egress controls (#219)", () => {
  it("accepts Workers AI models and refuses anything else", () => {
    expect(assertWorkersAiModel("@cf/baai/bge-m3")).toBe("@cf/baai/bge-m3");
    expect(() => assertWorkersAiModel("https://evil.example/model")).toThrow(/egress_blocked/);
    expect(() => assertWorkersAiModel("openai/gpt")).toThrow(/egress_blocked/);
  });

  it("allow-lists https origins only: canonical origin, request origin, register uri_base", () => {
    const env = { CANONICAL_ORIGIN: "https://vocab.example.org" } as unknown as Env;
    const allowed = egressAllowedOrigins(env, "https://worker.example.org", [
      "https://tenants.example.org/site",
      "http://insecure.example.org",
      "not a url",
      null,
    ]);
    expect([...allowed].sort()).toEqual([
      "https://tenants.example.org",
      "https://vocab.example.org",
      "https://worker.example.org",
    ]);
    expect(egressUrlAllowed("https://vocab.example.org/vocab/data/x.json", allowed)).toBe(true);
    expect(egressUrlAllowed("https://tenants.example.org/data/x.json", allowed)).toBe(true);
    expect(egressUrlAllowed("https://evil.example/data/x.json", allowed)).toBe(false);
    expect(egressUrlAllowed("http://vocab.example.org/data/x.json", allowed)).toBe(false);
    expect(egressUrlAllowed("not a url", allowed)).toBe(false);
  });

  it("egressFetch refuses an off-list origin without calling fetch", async () => {
    const original = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
    try {
      const res = await egressFetch("https://evil.example/data.json", new Set(["https://vocab.example.org"]), {});
      expect(res).toBeNull();
      expect(called).toBe(false);
      const ok = await egressFetch("https://vocab.example.org/data.json", new Set(["https://vocab.example.org"]), {});
      expect(ok).not.toBeNull();
      expect(called).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("the AI/ask path has no raw fetch calls outside the egress module", () => {
    for (const file of ["ask.ts", "semantic.ts"]) {
      expect(src(file), `${file} must not call fetch( directly`).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it("every Workers AI call on the AI/ask path is guarded by the model allow-list", () => {
    for (const file of ["ask.ts", "semantic.ts"]) {
      const text = src(file);
      const calls = text.match(/\.AI\.run\(/g) ?? [];
      const guards = text.match(/assertWorkersAiModel\(/g) ?? [];
      expect(calls.length, `${file} has no env.AI.run call`).toBeGreaterThan(0);
      expect(guards.length, `${file}: ${guards.length} guards for ${calls.length} AI.run calls`).toBeGreaterThanOrEqual(calls.length);
    }
  });
});
