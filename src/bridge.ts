// Proposal bridge (issue #45, slice 3): turns a proposal's publication into a
// merged PR against the dataset repository (git SSOT). Workers cannot spawn
// git, so the in-Worker bridge is GitHub-only (GH_TOKEN — owner-gated
// secret); local/self-hosted round-trips run through the glossarist-ruby#285
// CLI (scripts/local-bridge.mjs documents the same contract for node).
import type { Env } from "./types.js";

/** A dataset file the proposal's PR should write (rendered from its changes). */
export type BridgeFile = { path: string; content: string };
export type BridgeInput = { proposalId: string; register: string; title: string; changes: unknown[]; files?: BridgeFile[] };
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

/** UTF-8-safe base64 (btoa alone throws on non-Latin-1 concept content). */
function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** A mapped dataset repository: `owner/repo` (repository root) or
 *  `owner/repo#path/prefix` — the register's directory inside a shared
 *  dataset repository (e.g. `oimlsmart/vocab#datasets/vim-2012`: the
 *  rendered `concepts/<uuid>.yaml` files land under that prefix). */
type RepoTarget = { repo: string; prefix: string };

function parseRepoTarget(raw: string): RepoTarget {
  const hash = raw.indexOf("#");
  if (hash < 0) return { repo: raw.trim(), prefix: "" };
  return {
    repo: raw.slice(0, hash).trim(),
    prefix: raw.slice(hash + 1).trim().replace(/^\/+|\/+$/g, ""),
  };
}

/** GitHub PR bridge — requires GH_TOKEN plus the per-register repo mapping (GH_REPOS). */
export class GitHubBridge implements ProposalBridge {
  constructor(private readonly token: string, private readonly repoByRegister: Record<string, string>) {}
  private targetFor(register: string): RepoTarget {
    const raw = this.repoByRegister[register];
    if (!raw) throw new Error(`bridge: no GitHub repo mapped for register ${register}`);
    return parseRepoTarget(raw);
  }
  private repoFor(register: string): string {
    return this.targetFor(register).repo;
  }
  private api(repo: string, path: string, init: RequestInit): Promise<Response> {
    return fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/vnd.github+json", "user-agent": "glossarist-server", ...(init.headers ?? {}) },
    });
  }

  /**
   * Commit the rendered files to the proposal branch (git data API —
   * Workers cannot spawn git): branch off base, one commit with all files,
   * then open the PR. Without files, the branch is expected to be prepared
   * externally (the glossarist-ruby bridge CLI contract, #285) and only
   * the PR is opened.
   */
  private async prepareBranch(repo: string, branch: string, base: string, files: BridgeFile[], message: string): Promise<void> {
    const refRes = await this.api(repo, `/git/ref/heads/${base}`, { method: "GET" });
    if (!refRes.ok) throw new Error(`bridge: cannot read base branch ${base} (${refRes.status}: ${(await refRes.text()).slice(0, 200)})`);
    const ref = (await refRes.json()) as { object: { sha: string } };
    const baseSha = ref.object.sha;

    // Create the proposal branch; 422 means a retry reusing the existing one.
    const createRes = await this.api(repo, "/git/refs", {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
    });
    if (!createRes.ok && createRes.status !== 422) throw new Error(`bridge: branch create failed (${createRes.status})`);

    const blobShas: { sha: string }[] = [];
    for (const file of files) {
      const blobRes = await this.api(repo, "/git/blobs", {
        method: "POST",
        body: JSON.stringify({ content: toBase64(file.content), encoding: "base64" }),
      });
      if (!blobRes.ok) throw new Error(`bridge: blob create failed for ${file.path} (${blobRes.status})`);
      blobShas.push((await blobRes.json()) as { sha: string });
    }
    const treeRes = await this.api(repo, "/git/trees", {
      method: "POST",
      body: JSON.stringify({
        base_tree: baseSha,
        tree: files.map((file, i) => ({ path: file.path, mode: "100644", type: "blob", sha: blobShas[i]!.sha })),
      }),
    });
    if (!treeRes.ok) throw new Error(`bridge: tree create failed (${treeRes.status})`);
    const tree = (await treeRes.json()) as { sha: string };

    const commitRes = await this.api(repo, "/git/commits", {
      method: "POST",
      body: JSON.stringify({ message, tree: tree.sha, parents: [baseSha] }),
    });
    if (!commitRes.ok) throw new Error(`bridge: commit create failed (${commitRes.status})`);
    const commit = (await commitRes.json()) as { sha: string };

    const updateRes = await this.api(repo, `/git/refs/heads/${branch}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha, force: true }),
    });
    if (!updateRes.ok) throw new Error(`bridge: branch update failed (${updateRes.status})`);
  }

  async open(input: BridgeInput): Promise<BridgeOpen> {
    const target = this.targetFor(input.register);
    const repo = target.repo;
    const branch = `proposals/${input.proposalId}`;
    const files = (input.files ?? []).map((f) => ({
      path: target.prefix ? `${target.prefix}/${f.path}` : f.path,
      content: f.content,
    }));
    if (files.length > 0) {
      await this.prepareBranch(repo, branch, "main", files, `Proposal ${input.proposalId}: ${input.title}`);
    }
    // The change rendering (YAML diff on the branch) is the glossarist-ruby
    // bridge CLI's contract (#285); this call opens the PR for that branch.
    const body = files.length > 0
      ? JSON.stringify(input.changes, null, 2) + "\n\nRendered files:\n" + files.map((f) => `- \`${f.path}\``).join("\n")
      : JSON.stringify(input.changes, null, 2);
    const res = await this.api(repo, "/pulls", {
      method: "POST",
      body: JSON.stringify({ title: `[Proposal ${input.proposalId}] ${input.title}`, head: branch, base: "main", body }),
    });
    if (!res.ok) throw new Error(`bridge: GitHub PR open failed (${res.status})`);
    const pr = (await res.json()) as { html_url: string };
    return { prUrl: pr.html_url, prState: "open" };
  }
  async merge(input: { proposalId: string; register: string; branch: string }): Promise<BridgeMerge> {
    const repo = this.repoFor(input.register);
    // `branch` carries the proposal's pr_url (…/pull/<n>) from the proposal
    // row; the merge endpoint takes the pull NUMBER, not the proposal UUID.
    const prNumber = /\/pull\/(\d+)/.exec(input.branch)?.[1] ?? (/^\d+$/.test(input.branch) ? input.branch : input.proposalId);
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}/merge`, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/vnd.github+json", "user-agent": "glossarist-server" },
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
