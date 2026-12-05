export interface Env {
  /** Workers Static Assets (wrangler `assets`), available in production. */
  ASSETS?: { fetch(input: RequestInfo | URL): Promise<Response> };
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
  /** #37 AI Search trial: instance binding + flag. Unset everywhere until the
   *  owner creates the AI Search instance (dash-created API token required);
   *  /v1/ask answers honestly (409/503) at each missing layer. */
  ASK_SEARCH?: {
    search(opts: {
      query?: string;
      messages?: { role: string; content: string }[];
      ai_search_options?: Record<string, unknown>;
    }): Promise<unknown>;
    chatCompletions(opts: {
      messages: { role: string; content: string }[];
      model?: string;
      ai_search_options?: Record<string, unknown>;
    }): Promise<unknown>;
  };
  ASK_ENABLED?: string;
  ASK_MODEL?: string;
  /** #48 credentials: the issuer identifier (this service's URL) and its private
   *  keys as a JSON secret {ed25519: JWK, mldsa?: JWK}. Unset → nothing is issued. */
  VC_ISSUER_ID?: string;
  VC_ISSUER_JWK?: string;
}
export type RouteHandler = (req: Request, env: Env, url: URL) => Promise<Response> | Response;
export type Route = [method: string, pattern: RegExp, handler: RouteHandler];
