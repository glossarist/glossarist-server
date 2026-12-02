// Semantic search's register filter (#36 + #37 harness finding): the route
// must pass `register` down as a Vectorize metadata filter — it was silently
// ignored (a si-units-scoped query answered with CIE rows). The AI and
// Vectorize seams are real in-memory objects with the exact binding shapes;
// the assertion is on the filter the route sends and the hits it returns.
import { describe, expect, it } from "vitest";
import { semanticSearch } from "../src/semantic.js";
import type { Env } from "../src/types.js";

const VEC = new Array(1024).fill(0.1);

class MemAI {
  async run(_model: string, opts: { text: string[] }) {
    return { data: opts.text.map(() => VEC) };
  }
}

class MemVectorize {
  lastOpts: Record<string, unknown> | null = null;
  constructor(private readonly matches: unknown[]) {}
  async query(_vector: number[], opts: Record<string, unknown>) {
    this.lastOpts = opts;
    return { matches: this.matches };
  }
}

const MATCHES = [
  { id: "si-units:ampere:eng", score: 0.91, metadata: { register: "si-units", uuid: "ampere", lang: "eng", designation: "ampere", identifier: "ampere", status: "valid" } },
  { id: "cie-2020:arc-lamp:eng", score: 0.42, metadata: { register: "cie-2020", uuid: "arc-lamp", lang: "eng", designation: "arc lamp", identifier: "arc lamp", status: "valid" } },
];

function envWith(matches: unknown[], ai = new MemAI()) {
  const vectorize = new MemVectorize(matches);
  const env = { AI: ai, VECTORIZE: vectorize } as unknown as Env;
  return { env, vectorize };
}

const get = (env: Env, qs: string) =>
  semanticSearch(new Request(`https://local/v1/search?semantic=true&${qs}`), env, new URL(`https://local/v1/search?semantic=true&${qs}`));

describe("semantic search register filter", () => {
  it("passes register as a Vectorize metadata filter", async () => {
    const { env, vectorize } = envWith([MATCHES[0]]);
    const res = await get(env, "q=ampere&register=si-units");
    expect(res.status).toBe(200);
    expect(vectorize.lastOpts?.filter).toEqual({ register: "si-units" });
  });

  it("omits the filter when register is not requested", async () => {
    const { env, vectorize } = envWith(MATCHES);
    await get(env, "q=ampere");
    expect(vectorize.lastOpts).not.toHaveProperty("filter");
  });

  it("combines register with the lang namespace", async () => {
    const { env, vectorize } = envWith([MATCHES[0]]);
    await get(env, "q=ampere&register=si-units&lang=eng");
    expect(vectorize.lastOpts?.filter).toEqual({ register: "si-units" });
    expect(vectorize.lastOpts?.namespace).toBe("eng");
  });

  it("reports the register scope in the response body", async () => {
    const { env } = envWith([MATCHES[0]]);
    const body = await (await get(env, "q=ampere&register=si-units")).json() as { register: string | null };
    expect(body.register).toBe("si-units");
  });

  it("still requires q", async () => {
    const { env } = envWith(MATCHES);
    const res = await get(env, "register=si-units");
    expect(res.status).toBe(400);
  });
});
