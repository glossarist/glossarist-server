// POST /hooks/cloudflare-issues — receiver for Cloudflare Notifications
// webhooks about Workers Observability Issues (glossarist-server#34).
//
// Authentication: Cloudflare sends the destination's configured secret in the
// `cf-webhook-auth` header — compared with a constant-time equality; any other
// caller gets 401. Replay protection (#10): Cloudflare's generic webhook has
// no per-request signature or timestamp, so a delivery is deduplicated by the
// SHA-256 of its exact body over a 15-minute window (KV `VERSIONS`): a repeat
// of the same delivery is refused with 409 replayed_webhook and never
// processed twice. The payload is an opaque JSON document (`{text, ...}`); it
// is logged verbatim (bounded) and acknowledged, never re-modeled.
import { json, problem } from "./http.js";
import type { Env } from "./types.js";

export const REPLAY_WINDOW_SECONDS = 15 * 60;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function cloudflareIssuesWebhook(req: Request, env: Env): Promise<Response> {
  const expected = env.CF_ISSUES_WEBHOOK_SECRET;
  if (!expected) return problem(503, "webhook_unconfigured", "The Cloudflare issues webhook is not configured on this deployment", "set CF_ISSUES_WEBHOOK_SECRET to the destination's secret");
  const presented = req.headers.get("cf-webhook-auth") ?? "";
  if (!presented || !timingSafeEqual(presented, expected)) {
    return problem(401, "unauthorized", "Invalid cf-webhook-auth secret");
  }

  const body = await req.text();
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return problem(400, "invalid_json", "Request body must be JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return problem(400, "invalid_json", "Request body must be a JSON object");
  }

  // Replay protection: the body hash is the delivery id. First delivery
  // claims it for the window; a repeat is refused and not processed.
  const deliveryId = await sha256Hex(body);
  if (env.VERSIONS) {
    const key = `cf-issues:${deliveryId}`;
    const seen = await env.VERSIONS.get(key);
    if (seen) return problem(409, "replayed_webhook", "Duplicate webhook delivery (replay window)", `first received ${seen}`);
    await env.VERSIONS.put(key, new Date().toISOString(), { expirationTtl: REPLAY_WINDOW_SECONDS });
  }

  console.log(JSON.stringify({
    event: "cloudflare_issues_webhook",
    delivery: deliveryId,
    text: typeof payload.text === "string" ? payload.text.slice(0, 500) : null,
  }));
  return json({ received: true, delivery: deliveryId });
}
