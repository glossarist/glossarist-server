// OAuth Protected Resource Metadata (RFC 9728) for the MCP endpoint (#22).
//
// MCP clients discover the authorization server for a protected resource from
// this document. The resource is the deployment's `/mcp` endpoint; the
// authorization server is the deployment's configured OIDC issuer
// (`OIDC_ISSUER`) — the same one the editorial write gates already accept.
//
// Served at both RFC 9728 locations:
//   /.well-known/oauth-protected-resource/mcp   (path-aware form for /mcp)
//   /.well-known/oauth-protected-resource       (root form)
//
// With OIDC_ISSUER unset the document is not published: the route answers an
// honest 404 `oauth_not_configured` (the MCP read tools require no auth).
import { json, problem } from "./http.js";
import { stableOrigin } from "./deployment.js";
import type { Env } from "./types.js";

export const PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

export function protectedResourceMetadata(env: Env, url: URL): Record<string, unknown> | null {
  const issuer = env.OIDC_ISSUER?.trim();
  if (!issuer) return null;
  const origin = stableOrigin(env, url);
  return {
    resource: `${origin}/mcp`,
    resource_name: "Glossarist MCP",
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
    resource_documentation: `${origin}/docs`,
  };
}

export async function protectedResourceMetadataEndpoint(_req: Request, env: Env, url: URL): Promise<Response> {
  const doc = protectedResourceMetadata(env, url);
  if (!doc) {
    return problem(404, "oauth_not_configured", "OAuth protected-resource metadata is not published on this deployment", "set OIDC_ISSUER to the authorization server's issuer URL");
  }
  return json(doc);
}
