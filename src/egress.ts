// Outbound egress controls for the Worker's AI/ask path (#219).
//
// The ask and embedding paths reach the network through Cloudflare bindings
// only — env.AI (Workers AI), env.VECTORIZE, env.ARTIFACTS — which take no
// caller-supplied URL. The one URL fetch on this path is the concept-document
// fallback in ask.ts: it MUST stay on the deployment's own origin or a
// register's configured static host (the register's uri_base origin).
//
// Every model id passed to env.AI.run / AI Search is checked to be a Workers
// AI model (@cf/...), and the URL fetch is gated by egressUrlAllowed before a
// request leaves the Worker.
import type { Env } from "./types.js";
import { deployment } from "./deployment.js";

export function assertWorkersAiModel(model: string): string {
  if (typeof model !== "string" || !model.startsWith("@cf/")) {
    throw new Error(`egress_blocked: ${JSON.stringify(model)} is not a Workers AI model (@cf/...)`);
  }
  return model;
}

/** Origins the Worker's AI/ask path may fetch concept documents from: the
 *  deployment's canonical origin, the serving request's origin, and the
 *  static host each register declares (uri_base). https only. */
export function egressAllowedOrigins(
  env: Env,
  requestOrigin: string,
  registerUriBases: (string | null | undefined)[] = [],
): Set<string> {
  const allowed = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    try {
      const u = new URL(raw);
      if (u.protocol === "https:") allowed.add(u.origin);
    } catch { /* an unparseable base grants nothing */ }
  };
  add(deployment(env).canonicalOrigin);
  add(requestOrigin);
  for (const base of registerUriBases) add(base);
  return allowed;
}

export function egressUrlAllowed(url: string, allowed: Set<string>): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && allowed.has(u.origin);
  } catch {
    return false;
  }
}

/** Fetch a concept document only from an allow-listed origin; null otherwise
 *  (the caller falls back to designation-only citation, stated not hidden). */
export async function egressFetch(url: string, allowed: Set<string>, init: RequestInit): Promise<Response | null> {
  if (!egressUrlAllowed(url, allowed)) return null;
  return fetch(url, init);
}
