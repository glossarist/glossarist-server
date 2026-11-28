export interface Env {
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  VERSIONS: KVNamespace;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  ADMIN_TOKEN?: string;
  GH_TOKEN?: string;
  GH_REPOS?: string;
  BRIDGE_LOCAL_ROOT?: string;
}
export type RouteHandler = (req: Request, env: Env, url: URL) => Promise<Response> | Response;
export type Route = [method: string, pattern: RegExp, handler: RouteHandler];
