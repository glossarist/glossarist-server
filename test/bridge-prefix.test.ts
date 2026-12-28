// The GitHub PR bridge's per-register repo mapping (GH_REPOS):
// `owner/repo` (repository root) or `owner/repo#path/prefix` — the register's
// directory inside a shared dataset repository (e.g. oimlsmart/vocab, whose
// datasets live at datasets/<register>/concepts/). The fetch seam is a
// hand-written in-memory GitHub API stub; assertions are on the tree the
// bridge sends and the PR body it opens.
import { afterEach, describe, expect, it } from "vitest";
import { GitHubBridge } from "../src/bridge.js";

type Call = { url: string; method: string; body: unknown; headers?: Record<string, string> };

function fakeGitHub() {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const ok = (obj: unknown) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "GET" && /\/git\/ref\/heads\//.test(url)) return ok({ object: { sha: "base-sha" } });
    if (method === "POST" && url.endsWith("/git/refs")) return ok({});
    if (method === "POST" && url.endsWith("/git/blobs")) return ok({ sha: "blob-sha" });
    if (method === "POST" && url.endsWith("/git/trees")) return ok({ sha: "tree-sha" });
    if (method === "POST" && url.endsWith("/git/commits")) return ok({ sha: "commit-sha" });
    if (method === "PATCH" && /\/git\/refs\/heads\//.test(url)) return ok({});
    if (method === "POST" && url.endsWith("/pulls")) return ok({ html_url: "https://github.com/o/r/pull/1" });
    if (method === "PUT" && /\/pulls\/\d+\/merge$/.test(url)) return ok({ sha: "merge-sha" });
    throw new Error(`fakeGitHub: unexpected ${method} ${url}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const file = { path: "concepts/1.1.yaml", content: "---\nid: 1.1\n" };
const input = { proposalId: "p1", register: "vim-2012", title: "Related", changes: [{ op: "update", uuid: "1.1" }], files: [file] };

describe("GitHubBridge GH_REPOS mapping", () => {
  let fake: ReturnType<typeof fakeGitHub> | null = null;
  afterEach(() => { fake?.restore(); fake = null; });

  it("prepends the #prefix to rendered file paths (shared dataset repo layout)", async () => {
    fake = fakeGitHub();
    const bridge = new GitHubBridge("tok", { "vim-2012": "oimlsmart/vocab#datasets/vim-2012" });
    const opened = await bridge.open(input);
    expect(opened.prUrl).toBe("https://github.com/o/r/pull/1");

    const tree = fake.calls.find((c) => c.method === "POST" && c.url.endsWith("/git/trees"));
    expect(tree?.url).toBe("https://api.github.com/repos/oimlsmart/vocab/git/trees");
    expect((tree?.body as { tree: { path: string }[] }).tree.map((t) => t.path)).toEqual(["datasets/vim-2012/concepts/1.1.yaml"]);
    expect(tree?.headers?.["user-agent"]).toBe("glossarist-server");

    const pr = fake.calls.find((c) => c.method === "POST" && c.url.endsWith("/pulls"));
    expect((pr?.body as { body: string }).body).toContain("- `datasets/vim-2012/concepts/1.1.yaml`");
  });

  it("keeps the path unchanged when the mapping has no #prefix", async () => {
    fake = fakeGitHub();
    const bridge = new GitHubBridge("tok", { "vim-2012": "owner/repo" });
    await bridge.open(input);
    const tree = fake.calls.find((c) => c.method === "POST" && c.url.endsWith("/git/trees"));
    expect(tree?.url).toBe("https://api.github.com/repos/owner/repo/git/trees");
    expect((tree?.body as { tree: { path: string }[] }).tree.map((t) => t.path)).toEqual(["concepts/1.1.yaml"]);
  });

  it("refuses an unmapped register honestly", async () => {
    fake = fakeGitHub();
    const bridge = new GitHubBridge("tok", {});
    await expect(bridge.open(input)).rejects.toThrow(/no GitHub repo mapped for register vim-2012/);
  });

  it("merges the pull number parsed from the pr_url (not the proposal UUID)", async () => {
    fake = fakeGitHub();
    const bridge = new GitHubBridge("tok", { "vim-2012": "oimlsmart/vocab#datasets/vim-2012" });
    const merged = await bridge.merge({
      proposalId: "f871b2df-8e32-4a5b-8a7a-d340629e8f41",
      register: "vim-2012",
      branch: "https://github.com/oimlsmart/vocab/pull/123",
    });
    expect(merged.sha).toBe("merge-sha");
    const put = fake.calls.find((c) => c.method === "PUT");
    expect(put?.url).toBe("https://api.github.com/repos/oimlsmart/vocab/pulls/123/merge");
  });
});
