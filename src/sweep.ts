// Editorial workflow (issue #45, slice 5): the stale-proposal sweep
// workflow. Runs on a schedule (cron) or on demand (admin-gated or
// OIDC registerOwner-gated POST /v1/sweep): finds under-review proposals
// whose control-body window has expired per the register's workflow config,
// and reports them (email dispatch wires in when the Email binding is
// configured — the send step is stubbed and honest about it).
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
  return json({ sweptAt: new Date().toISOString(), stale: items, report, email: "not-configured (Email Service binding is owner-gated)" });
}
