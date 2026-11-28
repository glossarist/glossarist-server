// Local git bridge for proposal round-trips outside Workers (issue #45
// slice 3; used by glossarist-ruby#285 tooling and self-hosted flows).
// Same contract as src/bridge.ts: open() prepares a proposal branch with the
// rendered changes; merge() fast-forwards main to it. Workers cannot spawn
// git — that is why this lives in scripts/.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

export class LocalGitBridge {
  constructor(cloneRoot) {
    this.cloneRoot = cloneRoot;
  }
  git(cwd, args) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }
  open({ proposalId, register, title, changes }) {
    const repo = resolve(this.cloneRoot, register);
    if (!existsSync(repo)) throw new Error(`bridge: no local clone for register ${register}`);
    const branch = `proposals/${proposalId}`;
    this.git(repo, ["checkout", "-B", branch]);
    const dir = join(repo, "proposals");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${proposalId}.json`), JSON.stringify({ title, changes }, null, 2));
    this.git(repo, ["add", join("proposals", `${proposalId}.json`)]);
    this.git(repo, ["commit", "-m", `Proposal ${proposalId}: ${title}`]);
    return { prUrl: `local:${repo}@${branch}`, prState: "open" };
  }
  merge({ proposalId }) {
    const repo = resolve(this.cloneRoot, register || this.cloneRoot);
    const branch = `proposals/${proposalId}`;
    this.git(repo, ["checkout", "main"]);
    this.git(repo, ["merge", "--no-ff", "-m", `Merge proposal ${proposalId}`, branch]);
    return { sha: this.git(repo, ["rev-parse", "HEAD"]) };
  }
}
