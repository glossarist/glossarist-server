// The transition path parameter is the register's own state-machine name
// (e.g. the FERIN profile's submitted / under-review / accepted), not a
// closed verb list: the router sends any segment to transitionProposal,
// which validates legality against the register's x-glossarist.stateMachine
// (409 invalid_transition for a name the current state does not declare).
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import type { Env } from "../src/types.js";

const env = {
  ADMIN_TOKEN: "admin-tok",
  DB: {
    prepare() {
      return {
        bind() { return this; },
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ success: true }),
      };
    },
  },
} as unknown as Env;

describe("proposal transition route", () => {
  it("routes a profile-named transition (submitted / under-review / accepted) to the transition handler", async () => {
    for (const transition of ["submitted", "under-review", "accepted"]) {
      const url = new URL(`https://x/v1/proposals/p1/${transition}`);
      const res = await dispatch(new Request(url, { method: "POST", headers: { authorization: "Bearer admin-tok" } }), env, url);
      expect(res.status).toBe(404);
      const body = await res.json() as { type: string };
      // reached transitionProposal (unknown_proposal), not the router's not_found
      expect(body.type).toBe("https://glossarist.org/problems/unknown_proposal");
    }
  });
});
