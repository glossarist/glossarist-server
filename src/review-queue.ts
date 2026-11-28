// Editorial workflow (issue #45, slice 4): the ReviewQueue Durable Object —
// per-register coordination for live proposal review. The production
// acceptance still flows through the D1 proposal API; the DO arbitrates
// concurrent writes and holds the vote tally. The rules are pure functions
// in review-queue-logic.ts (tested without the runtime).
import { DurableObject } from "cloudflare:workers";
import { tallyVotes, windowExpired, type ApprovalRule, type Tally, type Vote } from "./review-queue-logic.js";

/** The per-register DO: votes + window state, serialized by the runtime. */
export class ReviewQueueDurableObject extends DurableObject {
  async vote(proposalId: string, vote: Vote, rule: ApprovalRule): Promise<Tally> {
    const key = `votes:${proposalId}`;
    const votes = ((await this.ctx.storage.get<Vote[]>(key)) ?? []).filter((v) => v.voter !== vote.voter);
    votes.push(vote);
    await this.ctx.storage.put(key, votes);
    return tallyVotes(votes, rule);
  }

  async tally(proposalId: string, rule: ApprovalRule): Promise<Tally> {
    const votes = (await this.ctx.storage.get<Vote[]>(`votes:${proposalId}`)) ?? [];
    return tallyVotes(votes, rule);
  }

  async window(proposalId: string, openedAt: string, minDurationDays: number): Promise<{ expired: boolean }> {
    const key = `window:${proposalId}`;
    const existing = await this.ctx.storage.get<{ openedAt: string; minDurationDays: number }>(key);
    await this.ctx.storage.put(key, existing ?? { openedAt, minDurationDays });
    const effective = existing ?? { openedAt, minDurationDays };
    return { expired: windowExpired(effective.openedAt, effective.minDurationDays, new Date()) };
  }
}
