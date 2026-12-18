// Cloudflare Notifications webhook receiver (#34, replay protection #10):
// authenticates the cf-webhook-auth shared secret and refuses a replayed
// delivery by body-hash over a 15-minute window.
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

function makeEnv(secret: string | undefined): Env {
  const store = new Map<string, string>();
  const kv = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => { store.set(key, value); },
  };
  return { VERSIONS: kv, CF_ISSUES_WEBHOOK_SECRET: secret } as unknown as Env;
}

async function post(env: Env, body: string, header?: string) {
  const req = new Request("https://local/hooks/cloudflare-issues", {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "cf-webhook-auth": header } : {}) },
    body,
  });
  return dispatch(req, env, new URL("https://local/hooks/cloudflare-issues"));
}

describe("POST /hooks/cloudflare-issues", () => {
  it("503s honestly when the webhook secret is not configured", async () => {
    const res = await post(makeEnv(undefined), '{"text":"x"}', "anything");
    expect(res.status).toBe(503);
    expect((await res.json() as { type: string }).type).toMatch(/webhook_unconfigured$/);
  });

  it("401s when cf-webhook-auth is missing or wrong", async () => {
    const env = makeEnv("s3cret");
    expect((await post(env, '{"text":"x"}')).status).toBe(401);
    expect((await post(env, '{"text":"x"}', "wrong")).status).toBe(401);
    expect((await post(env, '{"text":"x"}', "s3cret")).status).toBe(200);
  });

  it("400s on a non-JSON or non-object payload", async () => {
    const env = makeEnv("s3cret");
    expect((await post(env, "not json", "s3cret")).status).toBe(400);
    expect((await post(env, "[]", "s3cret")).status).toBe(400);
  });

  it("accepts a first delivery and refuses the replay with 409 replayed_webhook", async () => {
    const env = makeEnv("s3cret");
    const body = JSON.stringify({ text: "Issue detected: glossarist-server-staging — 500" });
    const first = await post(env, body, "s3cret");
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { received: boolean; delivery: string };
    expect(firstBody.received).toBe(true);
    expect(firstBody.delivery).toMatch(/^[0-9a-f]{64}$/);

    const replay = await post(env, body, "s3cret");
    expect(replay.status).toBe(409);
    expect((await replay.json() as { type: string }).type).toMatch(/replayed_webhook$/);

    // a different delivery (different body) still goes through
    expect((await post(env, JSON.stringify({ text: "another issue" }), "s3cret")).status).toBe(200);
  });
});
