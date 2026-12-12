// The deployment manifest, resolved from wrangler vars (see types.ts).
// One value set per deployment; the shared source carries no client
// topology. Every consumer of a mount, the browser mount, or a stable
// origin resolves through here — never a literal.
import type { Env } from "./types.js";

export interface Deployment {
  /** Static-site mount segments, in serving order (may be empty). */
  mounts: string[];
  /** The primary browser mount: ask retrieval, browser-surface URL
   *  templates, the root fallback. Empty when no mounts are declared. */
  browserMount: string;
  /** The origin for stable federation IRIs, or null to use the serving
   *  request's origin. */
  canonicalOrigin: string | null;
}

export function deployment(env: Env): Deployment {
  const mounts = (env.SITE_MOUNTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const browserMount = env.BROWSER_MOUNT?.trim() || mounts[0] || "";
  const canonicalOrigin = env.CANONICAL_ORIGIN?.trim() || null;
  return { mounts, browserMount, canonicalOrigin };
}

/** The R2 prefix of a mount's site tree under a build. */
export function sitePrefix(mount: string): string {
  return `site/${mount}`;
}

/** The origin minted into stable IRIs: the canonical origin when declared,
 *  else the origin the request arrived on. */
export function stableOrigin(env: Env, url: URL): string {
  return deployment(env).canonicalOrigin ?? url.origin;
}
