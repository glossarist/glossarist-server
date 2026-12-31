// Editorial workflow (issue #45, slice 5): the stale-proposal sweep
// workflow. Runs on a schedule (cron) or on demand (admin-gated or
// OIDC registerOwner-gated POST /v1/sweep): finds under-review proposals
// whose control-body window has expired per the register's workflow config,
// and reports them. Email dispatch goes through the Cloudflare Email
// Service binding (`EMAIL`) when the deployment configures the sender
// (SWEEP_EMAIL_FROM) and recipients (SWEEP_EMAIL_TO); every unset piece is
// reported honestly in the response's `email` field — nothing is sent
// without all of them.
import { windowExpired } from "./review-queue-logic.js";
import { getWorkflowConfig, type WorkflowSpec } from "./workflow.js";
import { authenticateEditorial, authorizeRole, subjectHoldsRole } from "./auth/oidc.js";
import { json } from "./http.js";
import type { Env } from "./types.js";

export type UnderReviewRow = { id: string; register: string; title: string; updated_at: string; min_duration_days: number | null };

export type SweepItem = { id: string; register: string; title: string; daysUnderReview: number; expired: boolean };

export const DEFAULT_REVIEW_WINDOW_DAYS = 14;

/** Control-body review window from the register's FERIN spec (x-glossarist.minReviewWindowDays), else the default. */
export function minWindowFromSpec(spec: WorkflowSpec | null): number {
  const days = spec?.["x-glossarist"]?.minReviewWindowDays;
  return typeof days === "number" && Number.isFinite(days) && days > 0 ? days : DEFAULT_REVIEW_WINDOW_DAYS;
}

/** Pure selection: which under-review proposals have expired windows. */
export function selectStale(rows: UnderReviewRow[], now = new Date()): SweepItem[] {
  return rows.map((r) => ({
    id: r.id,
    register: r.register,
    title: r.title,
    daysUnderReview: Math.floor((now.getTime() - new Date(r.updated_at).getTime()) / 86400000),
    expired: windowExpired(r.updated_at, r.min_duration_days ?? 14, now),
  })).filter((s) => s.expired);
}

export function renderNotification(items: SweepItem[]): string {
  if (items.length === 0) return "No proposals past their review window.";
  return [
    "Proposals past their control-body review window:",
    ...items.map((s) => `- [${s.register}] ${s.title} (${s.id}) — ${s.daysUnderReview} day(s) under review`),
  ].join("\n");
}

/** The sweep itself: under-review rows from D1, windows from the FERIN config. */
export async function runSweep(env: Env, now = new Date()): Promise<{ items: SweepItem[]; report: string }> {
  const { results } = await env.DB.prepare(
    "SELECT id, register, title, updated_at FROM proposals WHERE state = 'under-review'",
  ).all<{ id: string; register: string; title: string; updated_at: string }>();
  const rows: UnderReviewRow[] = [];
  for (const r of results ?? []) {
    const spec = await getWorkflowConfig(env, r.register);
    rows.push({ ...r, min_duration_days: minWindowFromSpec(spec) });
  }
  const items = selectStale(rows, now);
  return { items, report: renderNotification(items) };
}

/** D1 meta key recording the UTC day the scheduled sweep last emailed its report. */
export const SWEEP_EMAIL_DAY_KEY = "sweep_email_day";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Send the stale-proposal report by email through the Cloudflare Email
 * Service binding (`EMAIL`). Requires the deployment's sender
 * (`SWEEP_EMAIL_FROM`, an address on the account's onboarded sending domain)
 * and recipients (`SWEEP_EMAIL_TO`, comma-separated). Returns an honest
 * status line for the sweep response: nothing is sent without a stale item
 * and all three settings. With `daily: true` (the cron schedule) the report
 * is emailed at most once per UTC day (D1 meta `sweep_email_day`), so a
 * five-minute cron does not repeat the same reminder.
 */
export async function notifySweep(
  env: Env,
  items: SweepItem[],
  report: string,
  opts: { daily?: boolean; now?: Date } = {},
): Promise<string> {
  if (items.length === 0) return "skipped (no stale proposals)";
  const from = env.SWEEP_EMAIL_FROM?.trim() ?? "";
  const to = (env.SWEEP_EMAIL_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const missing = [
    env.EMAIL ? null : "EMAIL binding",
    from ? null : "SWEEP_EMAIL_FROM",
    to.length > 0 ? null : "SWEEP_EMAIL_TO",
  ].filter((m): m is string => m !== null);
  if (missing.length > 0) return `not-configured (${missing.join(", ")} unset)`;
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  if (opts.daily) {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(SWEEP_EMAIL_DAY_KEY).first() as { value: string } | null;
    if (row?.value === day) return `skipped (already sent today, ${day})`;
  }
  try {
    const sent = await env.EMAIL!.send({
      from,
      to,
      subject: `Glossarist sweep: ${items.length} proposal(s) past the review window`,
      text: report,
      html: `<pre>${escapeHtml(report)}</pre>`,
    });
    if (opts.daily) {
      await env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)").bind(SWEEP_EMAIL_DAY_KEY, day).run();
    }
    const messageId = typeof sent?.messageId === "string" ? sent.messageId : null;
    return messageId ? `sent (messageId=${messageId})` : "sent";
  } catch (e) {
    return `failed (${String((e as Error).message).slice(0, 160)})`;
  }
}

/** POST /v1/sweep — on-demand sweep, registerOwner action: the admin token
 *  (backward compat) or an OIDC subject declared registerOwner in ANY
 *  workflow-configured register (the sweep spans every register, so the
 *  gate is the union of the declared registerOwner subjects; report-only —
 *  it mutates nothing). */
export async function sweepEndpoint(req: Request, env: Env): Promise<Response> {
  const auth = await authenticateEditorial(req, env, "Admin token or declared registerOwner required");
  if (!auth.ok) return auth.response;
  const caller = auth.caller;
  if (caller.via === "oidc") {
    const subject = caller.subject;
    const rows = await env.DB.prepare("SELECT register, spec FROM workflow_config").all<{ spec: string }>();
    const holder = (rows.results ?? [])
      .map((r) => JSON.parse(r.spec) as WorkflowSpec)
      .find((spec) => subjectHoldsRole(spec, "registerOwner", subject)) ?? null;
    const denied = authorizeRole(caller, "registerOwner", holder,
      "the sweep spans every configured register — a subject declared as registerOwner in any register's x-glossarist.identities may run it");
    if (denied) return denied;
  }
  const { items, report } = await runSweep(env);
  const email = await notifySweep(env, items, report);
  return json({ sweptAt: new Date().toISOString(), stale: items, report, email });
}
