// OAuth Protected Resource Metadata (RFC 9728) for the MCP endpoint (#22).
// With OIDC_ISSUER configured, both well-known locations serve the resource
// document pointing at the configured authorization server; without it the
// route answers an honest 404 oauth_not_configured.
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

const ISSUER = "https://id.example.org";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return { CANONICAL_ORIGIN: "https://vocab.example.org", ...overrides } as unknown as Env;
}

function get(path: string, env: Env): Promise<Response> {
  const url = new URL(`https://worker.example.org${path}`);
  return dispatch(new Request(url, { method: "GET" }), env, url);
}

describe("OAuth Protected Resource Metadata (#22)", () => {
  for (const path of [
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource",
  ]) {
    it(`serves RFC 9728 metadata at ${path} when OIDC_ISSUER is configured`, async () => {
      const res = await get(path, makeEnv({ OIDC_ISSUER: ISSUER }));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toMatchObject({
        resource: "https://vocab.example.org/mcp",
        resource_name: "Glossarist MCP",
        authorization_servers: [ISSUER],
        bearer_methods_supported: ["header"],
        resource_documentation: "https://vocab.example.org/docs",
      });
    });
  }

  it("uses the request origin when no canonical origin is declared", async () => {
    const res = await get(
      "/.well-known/oauth-protected-resource/mcp",
      makeEnv({ OIDC_ISSUER: ISSUER, CANONICAL_ORIGIN: undefined }),
    );
    expect(res.status).toBe(200);
    expect((await res.json() as { resource: string }).resource).toBe("https://worker.example.org/mcp");
  });

  it("answers an honest 404 oauth_not_configured when OIDC_ISSUER is unset", async () => {
    const res = await get("/.well-known/oauth-protected-resource/mcp", makeEnv());
    expect(res.status).toBe(404);
    expect((await res.json() as { type: string }).type).toMatch(/oauth_not_configured$/);
  });
});
