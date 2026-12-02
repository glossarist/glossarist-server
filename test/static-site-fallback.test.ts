// The serving fallback chain (issue found by the showcase pass): concept
// deep links (dotted route segments) missed the index fallback because the
// extension heuristic read the whole relative path. Chain: exact key →
// key/index.html → 404.html (Pages parity, status 404).
import { describe, expect, it } from "vitest";
import { staticSite } from "../src/site.js";
import type { Env } from "../src/types.js";

const BUILD = "b2026-11-27-v1";
const HTML = "<html>page</html>";
const SHELL = "<html>404 shell</html>";

function env(keys: Record<string, string>): Env {
  return {
    DB: { prepare: () => ({ first: async () => ({ value: BUILD }), all: async () => ({ results: [] }) }) } as unknown as Env["DB"],
    ARTIFACTS: { get: async (key: string) => (keys[key] ? { body: keys[key] } : null) },
  } as unknown as Env;
}

function get(env: Env, path: string): Promise<Response> {
  return staticSite(new Request(`https://vocab.oimlsmart.org${path}`, { method: "GET" }), env, new URL(`https://vocab.oimlsmart.org${path}`));
}

describe("staticSite fallback chain", () => {
  it("serves a concept deep link via its directory index.html (dotted segment)", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/dataset/vim-2012/concept/1.1/index.html`]: HTML });
    const res = await get(e, "/vocab/dataset/vim-2012/concept/1.1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("serves a directory route via index.html", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/dataset/vim-2012/browse/index.html`]: HTML });
    const res = await get(e, "/vocab/dataset/vim-2012/browse");
    expect(res.status).toBe(200);
  });

  it("serves an exact file hit without the fallback", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/data/vim-2012/concepts/1.1.jsonld`]: "{}" });
    const res = await get(e, "/vocab/data/vim-2012/concepts/1.1.jsonld");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/ld+json");
  });

  it("serves the 404 shell with status 404 when nothing matches (Pages parity)", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/404.html`]: SHELL });
    const res = await get(e, "/vocab/data/does-not-exist.json");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(SHELL);
  });
});
