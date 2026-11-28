// Proposal bridge (issue #45, slice 3): turns a proposal's publication into a
// merged PR against the dataset repository (git SSOT). Workers cannot spawn
// git, so the in-Worker bridge is GitHub-only (GH_TOKEN — owner-gated
// secret); local/self-hosted round-trips run through the glossarist-ruby#285
// CLI (scripts/local-bridge.mjs documents the same contract for node).
import type { Env } from "./types.js";

export type BridgeInput = { proposalId: string; register: string; title: string; changes: unknown[] };
export type BridgeOpen = { prUrl: string; prState: "open" };
export type BridgeMerge = { sha: string };

export interface ProposalBridge {
  open(input: BridgeInput): Promise<BridgeOpen>;
  merge(input: { proposalId: string; register: string; branch: string }): Promise<BridgeMerge>;
}

/** No bridge configured: submit/accept answer honestly with 503. */
export class DeferredBridge implements ProposalBridge {
  async open(): Promise<BridgeOpen> {
    throw new Error("bridge_unavailable");
  }
  async merge(): Promise<BridgeMerge> {
    throw new Error("bridge_unavailable");
  }
}

/** GitHub PR bridge — requires GH_TOKEN plus the per-register repo mapping (GH_REPOS). */
export class GitHubBridge implements ProposalBridge {
  constructor(private readonly token: string, private readonly repoByRegister: Record<string, string>) {}
  private repoFor(register: string): string {
    const repo = this.repoByRegister[register];
    if (!repo) throw new Error(`bridge: no GitHub repo mapped for register ${register}`);
    return repo;
  }
  async open(input: BridgeInput): Promise<BridgeOpen> {
    const repo = this.repoFor(input.register);
    const branch = `proposals/${input.proposalId}`;
    // The change rendering (YAML diff on the branch) is the glossarist-ruby
    // bridge CLI's contract (#285); this call opens the PR for that branch.
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/vnd.github+json" },
      body: JSON.stringify({ title: `[Proposal ${input.proposalId}] ${input.title}`, head: branch, base: "main", body: JSON.stringify(input.changes, null, 2) }),
    });
    if (!res.ok) throw new Error(`bridge: GitHub PR open failed (${res.status})`);
    const pr = (await res.json()) as { html_url: string };
    return { prUrl: pr.html_url, prState: "open" };
  }
  async merge(input: { proposalId: string; register: string; branch: string }): Promise<BridgeMerge> {
    const repo = this.repoFor(input.register);
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls/${input.proposalId}/merge`, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/vnd.github+json" },
      body: JSON.stringify({ merge_method: "squash" }),
    });
    if (!res.ok) throw new Error(`bridge: GitHub merge failed (${res.status})`);
    const pr = (await res.json()) as { sha: string };
    return { sha: pr.sha };
  }
}

export function selectBridge(env: Env): ProposalBridge {
  if (env.GH_TOKEN) {
    let mapping: Record<string, string> = {};
    try { mapping = JSON.parse(env.GH_REPOS ?? "{}") as Record<string, string>; } catch { mapping = {}; }
    return new GitHubBridge(env.GH_TOKEN, mapping);
  }
  return new DeferredBridge();
}
