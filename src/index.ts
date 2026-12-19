import { dispatch } from "./routes.js";
import { ReviewQueueDurableObject } from "./review-queue.js";
import { runSweep } from "./sweep.js";
import { processDueWebhookDeliveries } from "./product-webhooks.js";

export { ReviewQueueDurableObject };
import { cors, problem } from "./http.js";
import type { Env } from "./types.js";

export default {
  async fetch(req: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    try {
      return cors(await dispatch(req, env, url));
    } catch (e) {
      return problem(500, "internal", "Internal error", (e as Error).message);
    }
  },

  // The stale-proposal sweep (#45 slice 5): cron-driven; the report is
  // logged until the Email Service binding is configured (owner-gated).
  // The same cron drives the product-webhook outbox (#215): one delivery
  // pass per tick, with exponential-backoff retries for up to 24h.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runSweep(env)
        .then(({ report }) => console.log("[sweep]", report))
        .catch((e) => console.error("[sweep] failed:", (e as Error).message)),
    );
    ctx.waitUntil(
      processDueWebhookDeliveries(env)
        .then((s) => { if (s.attempted > 0) console.log("[webhooks]", s); })
        .catch((e) => console.error("[webhooks] failed:", (e as Error).message)),
    );
  },
} satisfies ExportedHandler<Env>;
