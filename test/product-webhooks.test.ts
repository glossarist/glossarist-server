// Product webhooks (#215): signed delivery, replay protection, 24h
// exponential-backoff retries, outbox emission and the admin enqueue.
import { describe, expect, it } from "vitest";
import {
  adminProductEvent,
  emitProductEvent,
  parseProductWebhookSubscriptions,
  processDueWebhookDeliveries,
  signWebhook,
  verifyWebhookMessageSignature,
  verifyWebhookSignature,
  webhookContentDigest,
  webhookMessageSignature,
  webhookSignatureHeader,
  WEBHOOK_BACKOFF_SECONDS,
  type WebhookDeliveryRow,
} from "../src/product-webhooks.js";
import type { Env } from "../src/types.js";

const SECRET = "whsec_test";
const SUB_URL = "https://subscriber.example/hook";
const ADMIN_TOKEN = "admin-tok";

class MemDb {
  rows: WebhookDeliveryRow[] = [];
  prepare(sql: string) {
    let args: unknown[] = [];
    const stmt = {
      bind: (...bound: unknown[]) => { args = bound; return stmt; },
      run: async () => { this.run(sql, args); return { success: true as const }; },
      all: async () => ({ results: this.all(sql, args) }),
    };
    return stmt;
  }

  private find(id: string): WebhookDeliveryRow {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error(`no delivery ${id}`);
    return row;
  }

  private run(sql: string, args: unknown[]): void {
    if (sql.startsWith("INSERT INTO webhook_deliveries")) {
      const [id, subscription_id, event, payload, created_at, next_attempt_at] = args as string[];
      this.rows.push({
        id, subscription_id, event, payload, created_at, attempts: 0,
        next_attempt_at, delivered_at: null, last_status: null, last_error: null,
      });
      return;
    }
    if (sql.startsWith("UPDATE webhook_deliveries SET last_error = ?")) {
      const [last_error, attempts, id] = args as [string, number, string];
      Object.assign(this.find(id), { last_error, attempts, next_attempt_at: null });
      return;
    }
    if (sql.includes("delivered_at = ?")) {
      const [delivered_at, last_status, attempts, id] = args as [string, number, number, string];
      Object.assign(this.find(id), { delivered_at, last_status, attempts, last_error: null, next_attempt_at: null });
      return;
    }
    if (sql.includes("next_attempt_at = ?")) {
      const [last_status, last_error, attempts, next_attempt_at, id] = args as [number, string, number, string, string];
      Object.assign(this.find(id), { last_status, last_error, attempts, next_attempt_at });
      return;
    }
    if (sql.includes("next_attempt_at = NULL")) {
      const [last_status, last_error, attempts, id] = args as [number, string, number, string];
      Object.assign(this.find(id), { last_status, last_error, attempts, next_attempt_at: null });
      return;
    }
    throw new Error(`unexpected run: ${sql}`);
  }

  private all(sql: string, args: unknown[]): WebhookDeliveryRow[] {
    if (!sql.includes("FROM webhook_deliveries WHERE delivered_at IS NULL")) throw new Error(`unexpected all: ${sql}`);
    const now = String(args[0]);
    return this.rows
      .filter((r) => r.delivered_at === null && r.next_attempt_at !== null && r.next_attempt_at <= now)
      .sort((a, b) => String(a.next_attempt_at).localeCompare(String(b.next_attempt_at)));
  }
}

function makeEnv(db: MemDb | undefined, extra: Record<string, unknown> = {}): Env {
  return { DB: db as unknown as Env["DB"], ADMIN_TOKEN, ...extra } as unknown as Env;
}

function subscriptionEnv(db: MemDb): Env {
  return makeEnv(db, {
    CANONICAL_ORIGIN: "https://vocab.example.org",
    PRODUCT_WEBHOOKS: JSON.stringify([
      { id: "all", url: SUB_URL, secret: SECRET },
      { id: "proposals", url: SUB_URL, secret: SECRET, events: ["proposal.state-changed"] },
    ]),
  });
}

describe("webhook signatures (#215)", () => {
  const body = JSON.stringify({ proposalId: "p1", register: "r", from: "draft", to: "submit", at: "2026-12-19T00:00:00Z" });
  const now = 1_800_000_000;

  it("verifies a fresh signature", async () => {
    const signature = await signWebhook(SECRET, now, body);
    expect(await verifyWebhookSignature({ secret: SECRET, header: webhookSignatureHeader(now, signature), body, nowSeconds: now }))
      .toEqual({ ok: true });
  });

  it("rejects a tampered body", async () => {
    const signature = await signWebhook(SECRET, now, body);
    expect(await verifyWebhookSignature({ secret: SECRET, header: webhookSignatureHeader(now, signature), body: body + " ", nowSeconds: now }))
      .toEqual({ ok: false, reason: "signature mismatch" });
  });

  it("rejects a stale timestamp (replay window)", async () => {
    const stale = now - 301;
    const signature = await signWebhook(SECRET, stale, body);
    expect(await verifyWebhookSignature({ secret: SECRET, header: webhookSignatureHeader(stale, signature), body, nowSeconds: now }))
      .toEqual({ ok: false, reason: "timestamp outside tolerance" });
  });

  it("rejects a malformed header", async () => {
    expect(await verifyWebhookSignature({ secret: SECRET, header: "nonsense", body, nowSeconds: now }))
      .toEqual({ ok: false, reason: "malformed signature header" });
  });
});

describe("subscriptions (#215)", () => {
  it("parses valid entries and drops malformed ones honestly", () => {
    const env = makeEnv(undefined, {
      PRODUCT_WEBHOOKS: JSON.stringify([
        { id: "a", url: "https://x.example/hook", secret: "s", events: ["proposal.state-changed"] },
        { id: "b", url: "http://insecure.example/hook", secret: "s" },
        { id: "c", url: "https://x.example/hook", secret: "s" },
        null,
      ]),
    });
    const subs = parseProductWebhookSubscriptions(env);
    expect(subs.map((s) => s.id)).toEqual(["a", "c"]);
    expect(subs[0]?.events).toEqual(["proposal.state-changed"]);
    expect(subs[1]?.events).toBeUndefined();
  });
});

describe("outbox emission (#215)", () => {
  it("enqueues one delivery per matching subscriber, and none without subscriptions", async () => {
    const db = new MemDb();
    const env = subscriptionEnv(db);
    expect(await emitProductEvent(env, "proposal.state-changed", { proposalId: "p1" })).toBe(2);
    expect(db.rows).toHaveLength(2);
    expect(await emitProductEvent(env, "register.build-published", { buildId: "b1" })).toBe(1);
    expect(db.rows).toHaveLength(3);
    expect(await emitProductEvent(makeEnv(undefined), "catalog.updated", { buildId: "b1" })).toBe(0);
  });
});

describe("signed delivery, retries and the 24h window (#215)", () => {
  async function dueDelivery(): Promise<{ db: MemDb; env: Env }> {
    const db = new MemDb();
    const env = subscriptionEnv(db);
    await emitProductEvent(env, "proposal.state-changed", { proposalId: "p1" }, new Date("2026-12-19T00:00:00.000Z"));
    return { db, env };
  }

  it("delivers with the event, delivery-id and a verifiable timestamped signature; never twice", async () => {
    const { db, env } = await dueDelivery();
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const at = new Date("2026-12-19T00:00:01.000Z");

    const summary = await processDueWebhookDeliveries(env, at, fetchImpl);
    expect(summary).toEqual({ attempted: 2, delivered: 2, retried: 0, abandoned: 0 });
    expect(calls).toHaveLength(2);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["x-glossarist-event"]).toBe("proposal.state-changed");
    expect(headers["x-glossarist-delivery"]).toBe(db.rows[0]!.id);
    const body = String(calls[0]!.init.body);
    const verified = await verifyWebhookSignature({
      secret: SECRET,
      header: headers["x-glossarist-signature"],
      body,
      nowSeconds: Math.floor(at.getTime() / 1000),
    });
    expect(verified.ok).toBe(true);
    expect(headers["ce-specversion"]).toBe("1.0");
    expect(headers["ce-id"]).toBe(db.rows[0]!.id);
    expect(headers["ce-source"]).toBe("https://vocab.example.org");
    expect(headers["ce-type"]).toBe("proposal.state-changed");
    expect(headers["ce-time"]).toBe("2026-12-19T00:00:00.000Z");
    expect(headers["content-digest"]).toBe(await webhookContentDigest(body));
    expect(await verifyWebhookMessageSignature({
      secret: SECRET,
      signatureInput: headers["signature-input"],
      signature: headers["signature"],
      method: "POST",
      targetUri: calls[0]!.url,
      headers,
      body,
      nowSeconds: Math.floor(at.getTime() / 1000),
    })).toEqual({ ok: true });
    expect(db.rows.every((r) => r.delivered_at === at.toISOString() && r.attempts === 1)).toBe(true);

    const again = await processDueWebhookDeliveries(env, new Date("2026-12-19T01:00:00.000Z"), fetchImpl);
    expect(again.attempted).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it("rejects tampered, stale and wrong-secret RFC 9421 message signatures", async () => {
    const body = JSON.stringify({ proposalId: "p1" });
    const created = Math.floor(new Date("2026-12-19T00:00:01.000Z").getTime() / 1000);
    const headers: Record<string, string> = {
      "content-digest": await webhookContentDigest(body),
      "ce-id": "delivery-1",
      "ce-type": "proposal.state-changed",
    };
    const signature = await webhookMessageSignature({
      secret: SECRET,
      keyId: "all",
      method: "POST",
      targetUri: SUB_URL,
      headers,
      created,
      expires: created + 300,
    });
    headers["signature-input"] = signature["signature-input"];
    headers["signature"] = signature.signature;
    const verify = (overrides: Partial<Parameters<typeof verifyWebhookMessageSignature>[0]> = {}) =>
      verifyWebhookMessageSignature({
        secret: SECRET,
        signatureInput: headers["signature-input"],
        signature: headers["signature"],
        method: "POST",
        targetUri: SUB_URL,
        headers,
        body,
        nowSeconds: created,
        ...overrides,
      });

    expect(await verify()).toEqual({ ok: true });
    expect(await verify({ secret: "wrong-secret" })).toEqual({ ok: false, reason: "signature mismatch" });
    expect(await verify({ body: body + " " })).toEqual({ ok: false, reason: "content-digest mismatch" });
    expect(await verify({ headers: { ...headers, "ce-id": "tampered" } })).toEqual({ ok: false, reason: "signature mismatch" });
    expect(await verify({ nowSeconds: created + 301 })).toEqual({ ok: false, reason: "timestamp outside tolerance" });
    expect(await verify({ nowSeconds: created + 301, toleranceSeconds: 600 })).toEqual({ ok: false, reason: "signature expired" });
  });

  it("reschedules a failed delivery with exponential backoff", async () => {
    const { db, env } = await dueDelivery();
    const failing = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    const at = new Date("2026-12-19T00:00:01.000Z");
    const first = await processDueWebhookDeliveries(env, at, failing);
    expect(first).toEqual({ attempted: 2, delivered: 0, retried: 2, abandoned: 0 });
    expect(db.rows[0]!.attempts).toBe(1);
    expect(db.rows[0]!.last_status).toBe(500);
    expect(db.rows[0]!.next_attempt_at).toBe(new Date(at.getTime() + WEBHOOK_BACKOFF_SECONDS[0] * 1000).toISOString());

    const beforeDue = await processDueWebhookDeliveries(env, new Date(at.getTime() + 30_000), failing);
    expect(beforeDue.attempted).toBe(0);

    const secondAt = new Date(String(db.rows[0]!.next_attempt_at));
    const second = await processDueWebhookDeliveries(env, secondAt, failing);
    expect(second.retried).toBe(2);
    expect(db.rows[0]!.attempts).toBe(2);
    expect(db.rows[0]!.next_attempt_at).toBe(new Date(secondAt.getTime() + WEBHOOK_BACKOFF_SECONDS[1] * 1000).toISOString());
  });

  it("abandons a delivery after the 24h window", async () => {
    const { db, env } = await dueDelivery();
    const failing = (async () => new Response("nope", { status: 503 })) as typeof fetch;
    const afterWindow = new Date("2026-12-20T00:00:01.000Z");
    const summary = await processDueWebhookDeliveries(env, afterWindow, failing);
    expect(summary.abandoned).toBe(2);
    expect(db.rows.every((r) => r.next_attempt_at === null && r.delivered_at === null)).toBe(true);
  });
});

describe("admin enqueue (#215)", () => {
  it("requires the admin token, validates the event, and enqueues", async () => {
    const db = new MemDb();
    const env = subscriptionEnv(db);
    const post = (token: string | null, body: unknown) => adminProductEvent(new Request("https://x/admin/events", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }), env);

    expect((await post(null, { event: "register.build-published", payload: {} })).status).toBe(401);
    expect((await post(ADMIN_TOKEN, { event: "not.an.event", payload: {} })).status).toBe(400);
    expect((await post(ADMIN_TOKEN, { event: "register.build-published", payload: [] })).status).toBe(400);

    const ok = await post(ADMIN_TOKEN, { event: "register.build-published", payload: { buildId: "b1", publishedAt: "2026-12-19T00:00:00Z", registers: [] } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ accepted: true, event: "register.build-published", enqueued: 1 });
  });
});
