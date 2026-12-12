// The serving fallback chain: exact key → key/index.html → the mount's SPA
// shell. A page route (no file extension) that has no static HTML is a real
// client-rendered page and returns the shell with 200; a missing *file*
// (extension present) returns the shell with 404 — an absent chunk is a bug,
// not a route.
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
    SITE_MOUNTS: "vocab,cie",
    BROWSER_MOUNT: "vocab",
  } as unknown as Env;
}

function get(env: Env, path: string): Promise<Response> {
  return staticSite(new Request(`https://vocab.oimlsmart.org${path}`, { method: "GET" }), env, new URL(`https://vocab.oimlsmart.org${path}`));
}

describe("staticSite fallback chain", () => {
  it("serves the SPA shell with 200 for a dotted concept id — the dot is not a file extension", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/404.html`]: SHELL });
    const res = await get(e, "/vocab/dataset/proof-vocab/concept/1.1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("keeps status 404 for a missing file with a real extension", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/404.html`]: SHELL });
    const res = await get(e, "/vocab/assets/app.abc123.js");
    expect(res.status).toBe(404);
  });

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

  it("serves the SPA shell with status 200 for a client-rendered page route", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/404.html`]: SHELL });
    const res = await get(e, "/vocab/ask");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SHELL);
  });

  it("keeps status 404 for a missing file with an extension", async () => {
    const e = env({ [`builds/${BUILD}/site/vocab/404.html`]: SHELL });
    const res = await get(e, "/vocab/data/does-not-exist.json");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(SHELL);
  });

  it("uses the CIE mount's own shell for its page routes", async () => {
    const e = env({ [`builds/${BUILD}/site/cie/404.html`]: "<html>cie shell</html>" });
    const res = await get(e, "/cie/dataset/cie-2020");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>cie shell</html>");
  });
});
