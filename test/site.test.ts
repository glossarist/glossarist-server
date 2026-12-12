import { describe, expect, it } from "vitest";
import { siteKeyFor } from "../src/site.js";
import type { Env } from "../src/types.js";

/** The deployment manifest is wrangler vars; the tests declare their own. */
const env = (vars: Record<string, string> = {}): Env =>
  ({ SITE_MOUNTS: "vocab,cie", BROWSER_MOUNT: "vocab", ...vars } as unknown as Env);

describe("siteKeyFor (R2 site tree mapping)", () => {
  it("redirects the origin root and bare /vocab into the browser mount", () => {
    expect(siteKeyFor("/", env())).toEqual({ redirect: "/vocab/" });
    expect(siteKeyFor("/vocab", env())).toEqual({ redirect: "/vocab/" });
    expect(siteKeyFor("", env())).toEqual({ redirect: "/vocab/" });
  });

  it("serves every declared mount from its own tree", () => {
    expect(siteKeyFor("/cie/index.html", env())).toMatchObject({ key: "site/cie/index.html" });
    expect(siteKeyFor("/vocab/index.html", env())).toEqual({ key: "site/vocab/index.html", contentType: "text/html; charset=utf-8", immutable: false });
    expect(siteKeyFor("/vocab/_astro/app.abc123.css", env())).toEqual({ key: "site/vocab/_astro/app.abc123.css", contentType: "text/css; charset=utf-8", immutable: true });
    expect(siteKeyFor("/vocab/data/vim-2012/vim-2012.jsonld", env())).toMatchObject({ key: "site/vocab/data/vim-2012/vim-2012.jsonld", contentType: "application/ld+json" });
    expect(siteKeyFor("/vocab/dataset/x.gcr", env())).toMatchObject({ contentType: "application/zip", immutable: false });
  });

  it("serves nothing when no mounts are declared — topology is configuration", () => {
    expect(siteKeyFor("/vocab/index.html", { SITE_MOUNTS: "" } as unknown as Env)).toBeNull();
    expect(siteKeyFor("/", { SITE_MOUNTS: "" } as unknown as Env)).toBeNull();
  });

  it("the root falls back to the FIRST declared mount, not a named one", () => {
    expect(siteKeyFor("/", { SITE_MOUNTS: "alpha,beta" } as unknown as Env)).toEqual({ redirect: "/alpha/" });
    expect(siteKeyFor("/beta/x.html", { SITE_MOUNTS: "alpha,beta" } as unknown as Env)).toMatchObject({ key: "site/beta/x.html" });
  });

  it("rejects traversal and non-mount paths", () => {
    expect(siteKeyFor("/etc/passwd", env())).toBeNull();
    expect(siteKeyFor("/vocab/../../secret", env())).toBeNull();
    expect(siteKeyFor("/vocab/%2e%2e/secret", env())).toBeNull();
    expect(siteKeyFor("/vocab/bad%zz", env())).toBeNull();
  });
});

describe("siteKeyFor directory URLs", () => {
  it("maps /vocab/ to the index fallback without a double slash", () => {
    const m = siteKeyFor("/vocab/", env());
    expect(m && "key" in m && m.key.endsWith("/")).toBe(false);
    expect(m && "key" in m ? m.key : "").toBe("site/vocab");
  });
});

describe("siteKeyFor concept deep links (dotted route segments)", () => {
  it("maps a concept deep link to its directory page key — the dotted id is a segment, not an extension", () => {
    const m = siteKeyFor("/vocab/dataset/vim-2012/concept/1.1", env());
    expect(m && "key" in m ? m.key : "").toBe("site/vocab/dataset/vim-2012/concept/1.1");
    expect(m && "contentType" in m ? m.contentType : "").toBe("application/octet-stream");
  });

  it("still detects real file extensions by basename", () => {
    expect(siteKeyFor("/vocab/data/vim-2012/concepts/1.1.jsonld", env())).toMatchObject({ contentType: "application/ld+json" });
    expect(siteKeyFor("/vocab/dataset/x.gcr", env())).toMatchObject({ contentType: "application/zip", immutable: false });
  });
});
