// Editorial workflow (issue #45, slice 4): pure vote-window + tally rules —
// runtime-free so plain vitest can exercise them; the DO class lives in
// review-queue.ts (it imports cloudflare:workers).

export type ApprovalRule = "majority" | "unanimous" | "single";
export type Vote = { voter: string; approve: boolean; at: string };
export type Tally = { approve: number; reject: number; accepted: boolean; rule: ApprovalRule; voters: number };

export function tallyVotes(votes: Vote[], rule: ApprovalRule = "majority"): Tally {
  const seen = new Map<string, Vote>(); // one vote per voter, last wins
  for (const v of votes) seen.set(v.voter, v);
  const final = [...seen.values()];
  const approve = final.filter((v) => v.approve).length;
  const reject = final.length - approve;
  let accepted = false;
  if (rule === "single") accepted = approve >= 1;
  else if (rule === "unanimous") accepted = final.length > 0 && reject === 0;
  else accepted = final.length > 0 && approve > reject; // majority
  return { approve, reject, accepted, rule, voters: final.length };
}

export function windowExpired(openedAt: string, minDurationDays: number, now = new Date()): boolean {
  const opened = new Date(openedAt).getTime();
  if (Number.isNaN(opened)) return false;
  return now.getTime() - opened >= minDurationDays * 24 * 60 * 60 * 1000;
}
