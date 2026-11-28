import { describe, expect, it } from "vitest";
import { tallyVotes, windowExpired } from "../src/review-queue-logic.js";
import { selectStale, renderNotification, minWindowFromSpec, DEFAULT_REVIEW_WINDOW_DAYS } from "../src/sweep.js";

describe("tallyVotes (slice 4)", () => {
  const v = (voter: string, approve: boolean) => ({ voter, approve, at: "2026-11-28T00:00:00Z" });
  it("majority rule accepts on more approvals than rejections", () => {
    const t = tallyVotes([v("a", true), v("b", true), v("c", false)]);
    expect(t.accepted).toBe(true);
    expect(t.approve).toBe(2);
    expect(t.reject).toBe(1);
  });
  it("last vote per voter wins", () => {
    const t = tallyVotes([v("a", true), v("a", false)]);
    expect(t.voters).toBe(1);
    expect(t.reject).toBe(1);
    expect(t.accepted).toBe(false);
  });
  it("unanimous rejects any no-vote; single accepts one approval", () => {
    expect(tallyVotes([v("a", true), v("b", false)], "unanimous").accepted).toBe(false);
    expect(tallyVotes([v("a", true)], "unanimous").accepted).toBe(true);
    expect(tallyVotes([v("a", true)], "single").accepted).toBe(true);
  });
  it("no votes means not accepted under any rule", () => {
    expect(tallyVotes([], "majority").accepted).toBe(false);
    expect(tallyVotes([], "unanimous").accepted).toBe(false);
  });
});

describe("windowExpired (slice 4)", () => {
  it("expires after the configured duration", () => {
    const opened = "2026-11-01T00:00:00Z";
    expect(windowExpired(opened, 14, new Date("2026-11-20T00:00:00Z"))).toBe(true);
    expect(windowExpired(opened, 30, new Date("2026-11-20T00:00:00Z"))).toBe(false);
  });
  it("never expires on an unparseable timestamp (honest false)", () => {
    expect(windowExpired("not-a-date", 14)).toBe(false);
  });
});

describe("minWindowFromSpec (slice 5)", () => {
  it("reads x-glossarist.minReviewWindowDays when present and positive", () => {
    expect(minWindowFromSpec({ "x-glossarist": { minReviewWindowDays: 30 } })).toBe(30);
  });
  it("falls back to the default for absent, non-numeric, or non-positive values", () => {
    expect(minWindowFromSpec(null)).toBe(DEFAULT_REVIEW_WINDOW_DAYS);
    expect(minWindowFromSpec({})).toBe(DEFAULT_REVIEW_WINDOW_DAYS);
    expect(minWindowFromSpec({ "x-glossarist": { minReviewWindowDays: 0 } })).toBe(DEFAULT_REVIEW_WINDOW_DAYS);
    expect(minWindowFromSpec({ "x-glossarist": { minReviewWindowDays: "weeks" as unknown as number } })).toBe(DEFAULT_REVIEW_WINDOW_DAYS);
  });
});

describe("stale sweep (slice 5 scaffold)", () => {
  it("selects only expired under-review proposals", () => {
    const rows = [
      { id: "p1", register: "vim-2012", title: "old", updated_at: "2026-10-01T00:00:00Z", min_duration_days: 14 },
      { id: "p2", register: "vim-2012", title: "recent", updated_at: "2026-11-27T00:00:00Z", min_duration_days: 14 },
    ];
    const stale = selectStale(rows, new Date("2026-11-28T00:00:00Z"));
    expect(stale.map((s) => s.id)).toEqual(["p1"]);
    expect(stale[0]!.daysUnderReview).toBeGreaterThan(20);
  });
  it("renders a notification or the honest empty line", () => {
    expect(renderNotification([])).toMatch(/No proposals/);
    expect(renderNotification([{ id: "p1", register: "r", title: "t", daysUnderReview: 30, expired: true }])).toMatch(/30 day/);
  });
});
