import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

describe("GET /changelog", () => {
  it("serves the API stability policy and a release list", async () => {
    const env = {} as unknown as Env;
    const res = await dispatch(new Request("https://local/changelog"), env, new URL("https://local/changelog"));
    expect(res.status).toBe(200);
    const body = await res.json() as { api: string; policy: string; releases: { version: string; date: string; changes: { kind: string; note: string }[] }[] };
    expect(body.api).toBe("/v1");
    expect(body.policy).toMatch(/additive/i);
    expect(body.releases.length).toBeGreaterThan(0);
    expect(body.releases[0]!.changes.length).toBeGreaterThan(0);
  });
});
