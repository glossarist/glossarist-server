// Contract-drift guard: the served /openapi.json must describe the whole live
// API surface, and it must not describe routes that do not exist.
//
//   1. Every (method, path) in the route table exported by src/routes.ts —
//      the authoritative list — must appear in openapiDocument() with that
//      method.
//   2. Every OpenAPI path must correspond to a route, except explicitly
//      allow-listed paths served outside the route table (static assets).
//   3. The editorial write gates must carry the adminToken security scheme
//      and an honest 401 response.
//
// Pure import-based check: routes.ts is imported directly (proven safe in
// plain vitest — no worker runtime needed) and openapiDocument() is a pure
// function. No network. This is the guard that keeps the JSI-assessor-
// visible contract from silently falling behind the API again.
import { describe, expect, it } from "vitest";
import { openapiDocument } from "../src/openapi.js";
import { routes } from "../src/routes.js";

/** Routes served from the static asset directory, not the route table. */
const ALLOWED_OPENAPI_EXTRA_PATHS = ["/asyncapi.json"];

/**
 * Route regex → canonical path: literal segments stay, every wildcard
 * (char class, .+, capture group) becomes a star segment "*". E.g.
 *   ^\/v1\/proposals\/[^/]+\/(submit|accept|reject|withdraw)$
 *     → /v1/proposals/star/star
 */
function canonicalRoutePath(regexSource: string): string {
  const unescaped = regexSource
    .replace(/^\^/, "").replace(/\$$/, "") // strip the anchors
    .replace(/\\\//g, "/").replace(/\\\./g, ".") // unescape \/ and \.
    // Tokens embedding a literal "/" must collapse before the split:
    .replace(/\[\^\/\][+*]?/g, "*") // [^/]+ / [^/]*
    .replace(/\.[+*][?+*]?/g, "*"); // .+ / .+? / .* — "any" run
  const segments = unescaped
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => (/^[A-Za-z0-9._~-]+$/.test(segment) ? segment : "*"));
  return `/${segments.join("/")}`;
}

/** OpenAPI path template → the same canonical shape (each {param} → star). */
function canonicalOpenApiPath(path: string): string {
  const segments = path
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => (/^\{[^}]+\}$/.test(segment) ? "*" : segment));
  return `/${segments.join("/")}`;
}

const doc = openapiDocument("https://test.local") as {
  paths: Record<string, Record<string, unknown>>;
};
const routeTable = routes.map(([method, pattern]) => ({ method, path: canonicalRoutePath(pattern.source) }));
/** OpenAPI paths indexed by the same canonical shape the route table uses. */
const openApiByCanonicalPath = new Map<string, Record<string, unknown>>();
for (const [path, item] of Object.entries(doc.paths)) {
  const key = canonicalOpenApiPath(path);
  const existing = openApiByCanonicalPath.get(key) ?? {};
  openApiByCanonicalPath.set(key, { ...existing, ...item });
}

describe("openapi completeness (route-table drift guard)", () => {
  it("parses the whole route table", () => {
    // 35 route tuples as of this guard's introduction (dispatch maps HEAD to
    // GET, so no HEAD tuples exist). If this count drops, routes were
    // removed; if it grows, the new routes must be documented below.
    expect(routeTable.length).toBe(35);
    expect(routeTable.every((r) => r.path.startsWith("/"))).toBe(true);
  });

  it("documents every route-table method+path in the OpenAPI document", () => {
    const missing = routeTable.filter(({ method, path }) => {
      const operation = openApiByCanonicalPath.get(path)?.[method.toLowerCase()];
      return !operation;
    });
    expect(missing).toEqual([]);
  });

  it("has no OpenAPI paths without a live route (static-asset exceptions allow-listed)", () => {
    const routePaths = new Set(routeTable.map((r) => r.path));
    const extra = Object.keys(doc.paths)
      .map((p) => canonicalOpenApiPath(p))
      .filter((p) => !routePaths.has(p) && !ALLOWED_OPENAPI_EXTRA_PATHS.includes(p));
    expect(extra).toEqual([]);
  });

  it("documents the editorial gates as admin-token security + a 401 response", () => {
    for (const [path, methods] of [["/v1/registers/{id}/workflow", ["put"]], ["/v1/proposals", ["post"]], ["/v1/proposals/{id}/{transition}", ["post"]], ["/v1/sweep", ["post"]]] as const) {
      for (const method of methods) {
        const operation = doc.paths[path]![method] as { security?: unknown[]; responses?: Record<string, unknown> };
        expect(operation.security, `${method} ${path} must carry security`).toEqual([{ adminToken: [] }]);
        expect(operation.responses?.["401"], `${method} ${path} must document 401`).toBeTruthy();
      }
    }
  });
});
