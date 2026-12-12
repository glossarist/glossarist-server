// Static site serving (issue #25): the concept-browser build streams from R2
// keyed by the current build id — builds/{build_id}/site/<mount>/<path> — so
// the HTML site, the data, and the API indexes share one version. Each mount
// is declared in the deployment's wrangler vars (SITE_MOUNTS; the primary one
// is BROWSER_MOUNT); the origin root is the platform home page (src/home.ts),
// with the first mount's redirect kept only as a defensive fallback for
// non-GET methods. Content is immutable per build.
import type { Env } from "./types.js";
import { problem } from "./http.js";
import { deployment, sitePrefix } from "./deployment.js";

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  jsonld: "application/ld+json",
  ttl: "text/turtle",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv",
  webmanifest: "application/manifest+json",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  pdf: "application/pdf",
  gcr: "application/zip",
  zip: "application/zip",
};

export type SiteKey = { key: string; contentType: string; immutable: boolean } | { redirect: string } | null;

/** Extensions that mark a request as a FILE: anything else with a dot in the
 *  final segment is a page route (concept ids like "1.1"). */
const KNOWN_FILE_EXTENSIONS = new Set(Object.keys(CONTENT_TYPES));

/**
 * Map a request path to an R2 object key under the current build's site tree.
 * The mounts come from the deployment's SITE_MOUNTS var. Returns a redirect
 * for the origin root and unprefixed mounts, null for traversal attempts and
 * anything outside every mount.
 */
export function siteKeyFor(pathname: string, env: Env): SiteKey {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const { mounts } = deployment(env);
  if (path === "/" || path === "") {
    return mounts.length ? { redirect: `/${mounts[0]}/` } : null;
  }
  const seg = path.slice(1).split("/", 1)[0];
  if (!mounts.includes(seg)) return null;
  const prefix = sitePrefix(seg);
  if (path === `/${seg}`) return { redirect: `/${seg}/` };
  if (path.includes("..") || path.includes("\0")) return null;

  const rel = path.slice(seg.length + 2);
  // Extension from the BASENAME only — concept ids like "1.1" are route
  // segments, not files ("dataset/vim-2012/concept/1.1" is an HTML route).
  const basename = rel.split("/").pop() ?? "";
  const ext = basename.includes(".") ? (basename.split(".").pop() ?? "").toLowerCase() : "";
  const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
  const immutable = rel.startsWith("_astro/") || rel.startsWith("_favicon") || ext === "woff2" || ext === "woff";
  return { key: `${prefix}/${rel}`.replace(/\/$/, ""), contentType, immutable };
}

export async function staticSite(req: Request, env: Env, url: URL): Promise<Response> {
  const mapped = siteKeyFor(url.pathname, env);
  if (mapped === null) return problem(404, "not_found", "No such route");
  if ("redirect" in mapped) {
    return new Response(null, { status: 308, headers: { location: mapped.redirect, "access-control-allow-origin": "*" } });
  }

  const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
  if (!build) return problem(503, "not_ingested", "No build ingested yet");

  const base = `builds/${build.value}/${mapped.key}`;
  let contentType = mapped.contentType;
  let obj = await env.ARTIFACTS.get(base);
  if (!obj) {
    // Static-site convention: extension-less routes are Astro directory
    // pages — `dataset/vim-2012/concept/1.1` lives at `…/1.1/index.html`.
    // One extra get on a miss is cheap; genuine misses fall through.
    obj = await env.ARTIFACTS.get(`${base}/index.html`); // clean URLs: /learn → /learn/index.html
    if (obj) contentType = "text/html; charset=utf-8";
  }
  if (!obj) {
    // The mount's SPA shell: real client-routed pages that have no static
    // HTML of their own (ask, entities/:id, edition diffs) render from it.
    // A page route (no file extension) is a real page and returns 200; a
    // missing file with an extension stays 404 — an absent js/css is a bug,
    // not a route.
    const mountRoot = mapped.key.split("/").slice(0, 2).join("/"); // site/vocab | site/cie
    const basename = mapped.key.split("/").pop() ?? "";
    const ext = basename.includes(".") ? (basename.split(".").pop() ?? "").toLowerCase() : "";
    const shell = await env.ARTIFACTS.get(`builds/${build.value}/${mountRoot}/404.html`);
    if (shell) {
      // A page route is a path whose final segment does not carry a KNOWN
      // file extension: concept ids like "1.1" and "r21-2007-46" are routes
      // (their dots are not extensions), while "app.abc123.js" is a file.
      const isPageRoute = !KNOWN_FILE_EXTENSIONS.has(ext);
      return new Response(shell.body, {
        status: isPageRoute ? 200 : 404,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" },
      });
    }
    return problem(404, "not_found", "No such route");
  }

  const headers: Record<string, string> = {
    "content-type": contentType,
    "cache-control": mapped.immutable ? "public, max-age=31536000, immutable" : "public, max-age=600",
    etag: `"site-${build.value}-${mapped.key}"`,
    "access-control-allow-origin": "*",
  };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(obj.body, { status: 200, headers });
}
