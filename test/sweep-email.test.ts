// Sweep notification email (#212): notifySweep sends the stale-proposal
// report through the Cloudflare Email Service binding when EMAIL +
// SWEEP_EMAIL_FROM + SWEEP_EMAIL_TO are configured, throttles the cron
// schedule to one report per UTC day, and reports every unset piece
// honestly. In-memory D1 + binding seams; no network.
import { describe, expect, it } from "vitest";
import { notifySweep, SWEEP_EMAIL_DAY_KEY, sweepEndpoint, type SweepItem } from "../src/sweep.js";
import type { Env } from "../src/types.js";

type Row = Record<string, unknown>;

class MemDb {
  meta = new Map<string, string>();
  proposals: Row[] = [];
  workflow = new Map<string, string>();
  prepare(sql: string) {
    const args: unknown[] = [];
    const run = async () => {
      if (sql.startsWith("INSERT OR REPLACE INTO meta")) this.meta.set(String(args[0]), String(args[1]));
      return { success: true };
    };
    const first = async (): Promise<Row | null> => {
      if (sql.startsWith("SELECT value FROM meta")) {
        const v = this.meta.get(String(args[0]));
        return v === undefined ? null : { value: v };
      }
      if (sql.startsWith("SELECT spec FROM workflow_config")) {
        const v = this.workflow.get(String(args[0]));
        return v === undefined ? null : { spec: v };
      }
      return null;
    };
    const all = async (): Promise<{ results: Row[] }> => {
      if (sql.includes("FROM proposals WHERE state = 'under-review'")) return { results: this.proposals };
      if (sql.startsWith("SELECT register, spec FROM workflow_config")) {
        return { results: [...this.workflow.entries()].map(([register, spec]) => ({ register, spec })) };
      }
      return { results: [] };
    };
    const bound = (...a: unknown[]) => { args.length = 0; args.push(...a); return { run, first, all }; };
    return { bind: bound, run, first, all };
  }
}

class MemEmail {
  sent: { from: string; to: string | string[]; subject: string; text?: string; html?: string }[] = [];
  fail: string | null = null;
  async send(message: { from: string; to: string | string[]; subject: string; text?: string; html?: string }) {
    if (this.fail) throw new Error(this.fail);
    this.sent.push(message);
    return { messageId: `msg-${this.sent.length}` };
  }
}

const ITEM: SweepItem = { id: "p1", register: "vim-2012", title: "Related: safety ↔ 1.03", daysUnderReview: 20, expired: true };
const REPORT = "Proposals past their control-body review window:\n- [vim-2012] Related: safety ↔ 1.03 (p1) — 20 day(s) under review";

function makeEnv(opts: { email?: boolean; from?: string; to?: string } = {}) {
  const db = new MemDb();
  const email = new MemEmail();
  const env = {
    DB: db as unknown as Env["DB"],
    ADMIN_TOKEN: "admin-tok",
    ...(opts.email ? { EMAIL: email as unknown as Env["EMAIL"] } : {}),
    ...(opts.from !== undefined ? { SWEEP_EMAIL_FROM: opts.from } : {}),
    ...(opts.to !== undefined ? { SWEEP_EMAIL_TO: opts.to } : {}),
  } as unknown as Env;
  return { env, db, email };
}

describe("notifySweep — sweep notification email", () => {
  it("skips honestly when there are no stale proposals (nothing sent)", async () => {
    const { env, email } = makeEnv({ email: true, from: "sweep@oimlsmart.org", to: "ops@oimlsmart.org" });
    expect(await notifySweep(env, [], "No proposals past their review window.")).toBe("skipped (no stale proposals)");
    expect(email.sent).toHaveLength(0);
  });

  it("reports every unset piece honestly and sends nothing", async () => {
    expect(await notifySweep(makeEnv().env, [ITEM], REPORT))
      .toBe("not-configured (EMAIL binding, SWEEP_EMAIL_FROM, SWEEP_EMAIL_TO unset)");
    const noTo = makeEnv({ email: true, from: "sweep@oimlsmart.org" });
    expect(await notifySweep(noTo.env, [ITEM], REPORT)).toBe("not-configured (SWEEP_EMAIL_TO unset)");
    const noFrom = makeEnv({ email: true, to: "ops@oimlsmart.org" });
    expect(await notifySweep(noFrom.env, [ITEM], REPORT)).toBe("not-configured (SWEEP_EMAIL_FROM unset)");
    expect(noTo.email.sent).toHaveLength(0);
    expect(noFrom.email.sent).toHaveLength(0);
  });

  it("sends through the EMAIL binding with the configured sender and recipients", async () => {
    const { env, email } = makeEnv({ email: true, from: "sweep@oimlsmart.org", to: "ops@oimlsmart.org, editor@oimlsmart.org" });
    expect(await notifySweep(env, [ITEM], REPORT)).toBe("sent (messageId=msg-1)");
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]).toMatchObject({
      from: "sweep@oimlsmart.org",
      to: ["ops@oimlsmart.org", "editor@oimlsmart.org"],
      subject: "Glossarist sweep: 1 proposal(s) past the review window",
      text: REPORT,
    });
    expect(email.sent[0]!.html).toContain("<pre>Proposals past their control-body review window:");
  });

  it("throttles the daily (cron) send to once per UTC day and resets the next day", async () => {
    const { env, email, db } = makeEnv({ email: true, from: "sweep@oimlsmart.org", to: "ops@oimlsmart.org" });
    const day1 = new Date("2026-12-31T06:00:00Z");
    expect(await notifySweep(env, [ITEM], REPORT, { daily: true, now: day1 })).toBe("sent (messageId=msg-1)");
    expect(db.meta.get(SWEEP_EMAIL_DAY_KEY)).toBe("2026-12-31");
    expect(await notifySweep(env, [ITEM], REPORT, { daily: true, now: new Date("2026-12-31T18:00:00Z") }))
      .toBe("skipped (already sent today, 2026-12-31)");
    expect(email.sent).toHaveLength(1);
    expect(await notifySweep(env, [ITEM], REPORT, { daily: true, now: new Date("2027-01-01T00:05:00Z") })).toBe("sent (messageId=msg-2)");
    expect(db.meta.get(SWEEP_EMAIL_DAY_KEY)).toBe("2027-01-01");
  });

  it("reports a binding failure honestly (and does not mark the day sent)", async () => {
    const { env, email, db } = makeEnv({ email: true, from: "sweep@oimlsmart.org", to: "ops@oimlsmart.org" });
    email.fail = "sender domain not verified";
    expect(await notifySweep(env, [ITEM], REPORT, { daily: true, now: new Date("2026-12-31T06:00:00Z") }))
      .toBe("failed (sender domain not verified)");
    expect(db.meta.get(SWEEP_EMAIL_DAY_KEY)).toBeUndefined();
  });
});

describe("POST /v1/sweep — email status in the response", () => {
  it("reports not-configured until the sender/recipients are set, sent once configured", async () => {
    const { env, db, email } = makeEnv();
    db.proposals.push({ id: "p1", register: "vim-2012", title: "t", updated_at: "2026-01-01T00:00:00Z" });
    db.workflow.set("vim-2012", JSON.stringify({ "x-glossarist": { minReviewWindowDays: 14 } }));
    const req = () => new Request("https://x/v1/sweep", { method: "POST", headers: { authorization: "Bearer admin-tok" } });

    const before = await sweepEndpoint(req(), env);
    expect(before.status).toBe(200);
    const beforeBody = await before.json() as { email: string; stale: unknown[] };
    expect(beforeBody.stale).toHaveLength(1);
    expect(beforeBody.email).toBe("not-configured (EMAIL binding, SWEEP_EMAIL_FROM, SWEEP_EMAIL_TO unset)");

    const configured = env as unknown as Record<string, unknown>;
    configured.EMAIL = email;
    configured.SWEEP_EMAIL_FROM = "sweep@oimlsmart.org";
    configured.SWEEP_EMAIL_TO = "ops@oimlsmart.org";
    const after = await sweepEndpoint(req(), env);
    const afterBody = await after.json() as { email: string };
    expect(afterBody.email).toBe("sent (messageId=msg-1)");
    expect(email.sent).toHaveLength(1);
  });
});
