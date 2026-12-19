// Product webhooks (#215): signed, replay-protected event delivery.
//
// Events:
//   proposal.state-changed   — emitted on every ISO 19135 proposal transition
//   register.build-published — emitted by the ingest after the serving switch
//   catalog.updated          — emitted when the DCAT catalogue content changes
//
// Subscriptions are deployment configuration: the PRODUCT_WEBHOOKS secret is
// a JSON array of {id, url, secret, events?} (events absent = all events).
// Delivery is outbox-based: emitProductEvent() records one row per matching
// subscriber in webhook_deliveries; the scheduled handler drives due rows via
// processDueWebhookDeliveries() with exponential backoff for up to 24h.
//
// Every request carries:
//   X-Glossarist-Event: <event name>
//   X-Glossarist-Delivery: <delivery id>    (idempotency key)
//   X-Glossarist-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
// Receivers MUST reject a timestamp outside a ±300 s window
// (verifyWebhookSignature) and deduplicate on X-Glossarist-Delivery.
import { json, problem } from "./http.js";
import type { Env } from "./types.js";

export const PRODUCT_EVENTS = [
  "proposal.state-changed",
  "register.build-published",
  "catalog.updated",
] as const;
export type ProductEvent = (typeof PRODUCT_EVENTS)[number];

export interface ProductWebhookSubscription {
  id: string;
  url: string;
  secret: string;
  events?: readonly string[];
}

export interface WebhookDeliveryRow {
  id: string;
  subscription_id: string;
  event: string;
  payload: string;
  created_at: string;
  attempts: number;
  next_attempt_at: string | null;
  delivered_at: string | null;
  last_status: number | null;
  last_error: string | null;
}

export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
export const WEBHOOK_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_BACKOFF_SECONDS = [60, 300, 900, 3600, 14400, 43200] as const;

/** Parse the deployment's PRODUCT_WEBHOOKS secret; malformed entries are dropped honestly. */
export function parseProductWebhookSubscriptions(env: Env): ProductWebhookSubscription[] {
  if (!env.PRODUCT_WEBHOOKS) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(env.PRODUCT_WEBHOOKS);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: ProductWebhookSubscription[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const s = item as Record<string, unknown>;
    if (typeof s.id !== "string" || !s.id) continue;
    if (typeof s.url !== "string" || !/^https:\/\//.test(s.url)) continue;
    if (typeof s.secret !== "string" || !s.secret) continue;
    const events = Array.isArray(s.events) && s.events.every((e) => typeof e === "string")
      ? (s.events as string[])
      : undefined;
    out.push({ id: s.id, url: s.url, secret: s.secret, ...(events ? { events } : {}) });
  }
  return out;
}

const encoder = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

/** HMAC-SHA256 over "<timestamp>.<raw body>" — the signature covers the timestamp too. */
export async function signWebhook(secret: string, timestampSeconds: number, body: string): Promise<string> {
  return hmacSha256Hex(secret, `${timestampSeconds}.${body}`);
}

export function webhookSignatureHeader(timestampSeconds: number, signatureHex: string): string {
  return `t=${timestampSeconds},v1=${signatureHex}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Receiver-side check: signature validity + timestamp window (replay protection). */
export async function verifyWebhookSignature(args: {
  secret: string;
  header: string | null | undefined;
  body: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<{ ok: boolean; reason?: string }> {
  const parts = Object.fromEntries((args.header ?? "").split(",").map((p) => p.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || !v1) return { ok: false, reason: "malformed signature header" };
  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (args.toleranceSeconds ?? WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS)) {
    return { ok: false, reason: "timestamp outside tolerance" };
  }
  const expected = await signWebhook(args.secret, t, args.body);
  if (!constantTimeEqual(expected, v1)) return { ok: false, reason: "signature mismatch" };
  return { ok: true };
}

/** Record one outbox row per matching subscriber. Never throws into the caller. */
export async function emitProductEvent(
  env: Env,
  event: ProductEvent,
  payload: Record<string, unknown>,
  now: Date = new Date(),
): Promise<number> {
  const subscribers = parseProductWebhookSubscriptions(env)
    .filter((s) => !s.events || s.events.includes(event));
  if (subscribers.length === 0) return 0;
  const nowIso = now.toISOString();
  const body = JSON.stringify(payload);
  let enqueued = 0;
  for (const sub of subscribers) {
    try {
      await env.DB.prepare(
        "INSERT INTO webhook_deliveries(id, subscription_id, event, payload, created_at, attempts, next_attempt_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
      ).bind(crypto.randomUUID(), sub.id, event, body, nowIso, nowIso).run();
      enqueued++;
    } catch (e) {
      console.error(`webhook enqueue failed [${event} → ${sub.id}]: ${(e as Error).message}`);
    }
  }
  return enqueued;
}

function nextAttemptAt(attempts: number, now: Date, deadlineMs: number): string | null {
  if (now.getTime() >= deadlineMs) return null;
  const delaySec = WEBHOOK_BACKOFF_SECONDS[Math.min(Math.max(attempts - 1, 0), WEBHOOK_BACKOFF_SECONDS.length - 1)];
  return new Date(Math.min(now.getTime() + delaySec * 1000, deadlineMs)).toISOString();
}

export interface WebhookDeliverySummary {
  attempted: number;
  delivered: number;
  retried: number;
  abandoned: number;
}

/** Deliver due outbox rows once; failures reschedule with exponential backoff up to 24h. */
export async function processDueWebhookDeliveries(
  env: Env,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookDeliverySummary> {
  const summary: WebhookDeliverySummary = { attempted: 0, delivered: 0, retried: 0, abandoned: 0 };
  const due = await env.DB.prepare(
    "SELECT id, subscription_id, event, payload, created_at, attempts, next_attempt_at, delivered_at, last_status, last_error FROM webhook_deliveries WHERE delivered_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 50",
  ).bind(now.toISOString()).all() as { results: WebhookDeliveryRow[] };
  const subs = new Map(parseProductWebhookSubscriptions(env).map((s) => [s.id, s]));

  for (const row of due.results ?? []) {
    summary.attempted++;
    const sub = subs.get(row.subscription_id);
    const attempts = (row.attempts ?? 0) + 1;
    const nowIso = now.toISOString();
    if (!sub) {
      await env.DB.prepare(
        "UPDATE webhook_deliveries SET last_error = ?, attempts = ?, next_attempt_at = NULL WHERE id = ?",
      ).bind("subscription removed from PRODUCT_WEBHOOKS", attempts, row.id).run();
      summary.abandoned++;
      continue;
    }

    const timestamp = Math.floor(now.getTime() / 1000);
    const signature = await signWebhook(sub.secret, timestamp, row.payload);
    let status = 0;
    let errorText: string | null = null;
    try {
      const res = await fetchImpl(sub.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "glossarist-server-webhooks/1.0",
          "x-glossarist-event": row.event,
          "x-glossarist-delivery": row.id,
          "x-glossarist-signature": webhookSignatureHeader(timestamp, signature),
        },
        body: row.payload,
        signal: AbortSignal.timeout(5000),
      });
      status = res.status;
      if (status < 200 || status >= 300) errorText = `HTTP ${status}`;
    } catch (e) {
      errorText = String((e as Error).message ?? e).slice(0, 300);
    }

    if (!errorText) {
      await env.DB.prepare(
        "UPDATE webhook_deliveries SET delivered_at = ?, last_status = ?, attempts = ?, last_error = NULL, next_attempt_at = NULL WHERE id = ?",
      ).bind(nowIso, status, attempts, row.id).run();
      summary.delivered++;
      continue;
    }

    const deadline = new Date(row.created_at).getTime() + WEBHOOK_RETRY_WINDOW_MS;
    const next = nextAttemptAt(attempts, now, deadline);
    if (next === null) {
      await env.DB.prepare(
        "UPDATE webhook_deliveries SET last_status = ?, last_error = ?, attempts = ?, next_attempt_at = NULL WHERE id = ?",
      ).bind(status, errorText, attempts, row.id).run();
      summary.abandoned++;
    } else {
      await env.DB.prepare(
        "UPDATE webhook_deliveries SET last_status = ?, last_error = ?, attempts = ?, next_attempt_at = ? WHERE id = ?",
      ).bind(status, errorText, attempts, next, row.id).run();
      summary.retried++;
    }
  }
  return summary;
}

/** POST /admin/events — admin-token-gated enqueue for out-of-band events (the ingest's build publication). */
export async function adminProductEvent(req: Request, env: Env): Promise<Response> {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return problem(401, "unauthorized", "Admin token required");
  let body: { event?: unknown; payload?: unknown };
  try {
    body = await req.json() as { event?: unknown; payload?: unknown };
  } catch {
    return problem(400, "invalid_json", "Request body must be JSON");
  }
  if (typeof body.event !== "string" || !(PRODUCT_EVENTS as readonly string[]).includes(body.event)) {
    return problem(400, "invalid_event", "Unknown product event", `events: ${PRODUCT_EVENTS.join(", ")}`);
  }
  if (!body.payload || typeof body.payload !== "object" || Array.isArray(body.payload)) {
    return problem(400, "invalid_payload", "payload must be a JSON object");
  }
  const enqueued = await emitProductEvent(env, body.event as ProductEvent, body.payload as Record<string, unknown>);
  return json({ accepted: true, event: body.event, enqueued });
}
