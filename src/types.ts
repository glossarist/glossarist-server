export interface Env {
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  VERSIONS: KVNamespace;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  ADMIN_TOKEN?: string;
  /** The OIDC issuer (e.g. https://id.oimlsmart.org). Optional: set → OIDC
   *  bearer tokens accepted at the editorial gates (subjects declared in
   *  each register's x-glossarist.identities); unset → admin-token-only. */
  OIDC_ISSUER?: string;
  GH_TOKEN?: string;
  GH_REPOS?: string;
  BRIDGE_LOCAL_ROOT?: string;
}
export type RouteHandler = (req: Request, env: Env, url: URL) => Promise<Response> | Response;
export type Route = [method: string, pattern: RegExp, handler: RouteHandler];
