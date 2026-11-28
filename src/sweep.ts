// Editorial workflow (issue #45, slice 5): the stale-proposal sweep
// workflow. Runs on a schedule (cron) or on demand (admin-gated
// POST /v1/sweep): finds under-review proposals whose control-body window
// has expired per the register's workflow config, and reports them (email
// dispatch wires in when the Email binding is configured — the send step
// is stubbed and honest about it).
import { windowExpired } from "./review-queue-logic.js";
import { getWorkflowConfig, type WorkflowSpec } from "./workflow.js";
import { json, problem } from "./http.js";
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

/** POST /v1/sweep — on-demand sweep, admin-token gated (registerOwner action). */
export async function sweepEndpoint(req: Request, env: Env): Promise<Response> {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return problem(401, "unauthorized", "Admin token required (registerOwner action; OAuth role binding arrives in a later slice)");
  const { items, report } = await runSweep(env);
  return json({ sweptAt: new Date().toISOString(), stale: items, report, email: "not-configured (Email Service binding is owner-gated)" });
}
