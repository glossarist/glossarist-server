export interface Env {
  /** Workers Static Assets (wrangler `assets`), available in production. */
  ASSETS?: { fetch(input: RequestInfo | URL): Promise<Response> };
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  VERSIONS: KVNamespace;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  ADMIN_TOKEN?: string;
  /** Deployment manifest (wrangler vars — one value set per deployment, never
   *  in source). SITE_MOUNTS: comma-separated static-site mount segments, in
   *  serving order (e.g. "vocab,cie"); each is served at /<segment>/ from
   *  builds/<build_id>/site/<segment>/. Unset → no static sites are served. */
  SITE_MOUNTS?: string;
  /** The primary browser mount: ask retrieval's R2 concept documents, the
   *  item-classes' browser-surface URL templates, and the root fallback.
   *  Unset → the first SITE_MOUNTS entry. */
  BROWSER_MOUNT?: string;
  /** The origin minted into stable federation IRIs (DCAT dataset/service IRIs,
   *  credential issuer ids) even when a document is served from a fallback
   *  host. Unset → the serving request's origin is used. */
  CANONICAL_ORIGIN?: string;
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
  /** #34: the Cloudflare Notifications webhook destination's secret (sent in the cf-webhook-auth header). */
  CF_ISSUES_WEBHOOK_SECRET?: string;
  /** #215: product-webhook subscriptions as a JSON array [{id, url, secret, events?}]. Unset → no product webhooks. */
  PRODUCT_WEBHOOKS?: string;
  /** Unified search gateway (I2.1): cross-corpus descriptors as a JSON array
   *  of [{id, name, url, searchPath?}]. Unset → /v1/search/all and MCP
   *  search_all answer with no corpora configured. */
  SEARCH_CORPORA?: string;
  /** Cloudflare Email Service sending binding (wrangler `send_email`). The
   *  stale-proposal sweep emails its report through it when SWEEP_EMAIL_FROM
   *  and SWEEP_EMAIL_TO are set too; otherwise the sweep answers with an
   *  honest not-configured status. */
  EMAIL?: {
    send(message: {
      from: string;
      to: string | string[];
      subject: string;
      text?: string;
      html?: string;
    }): Promise<{ messageId?: string }>;
  };
  /** Sweep notification sender address — an address on the account's
   *  onboarded Email Sending domain (e.g. sweep@oimlsmart.org). */
  SWEEP_EMAIL_FROM?: string;
  /** Sweep notification recipients, comma-separated. Unset → no email. */
  SWEEP_EMAIL_TO?: string;
}
export type RouteHandler = (req: Request, env: Env, url: URL) => Promise<Response> | Response;
export type Route = [method: string, pattern: RegExp, handler: RouteHandler];
