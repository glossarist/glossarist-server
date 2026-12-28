// ML-DSA in production credentials (#217): the Workers Web Crypto ML-DSA
// parameter sets (ML-DSA-44/65/87) are behind the webcrypto_modern_algorithms
// compatibility flag. Every shipped deployment config (and the config the
// provisioner / local runner writes) must carry the flag, or the runtime
// probe (supportsMlDsa) answers false and /v1/keys stays key-1 only.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const FLAG = /"compatibility_flags"\s*:\s*\[\s*"webcrypto_modern_algorithms"\s*\]/;
const FLAG_OBJ = /compatibility_flags:\s*\[\s*"webcrypto_modern_algorithms"\s*\]/;

const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

describe("webcrypto_modern_algorithms compatibility flag (#217)", () => {
  for (const file of ["wrangler.jsonc", "wrangler.example.jsonc", "wrangler.staging.jsonc"]) {
    it(`${file} declares the flag`, () => {
      expect(read(file)).toMatch(FLAG);
    });
  }

  for (const file of ["scripts/new-deployment.mjs", "scripts/try-local.mjs"]) {
    it(`${file} writes the flag into the generated config`, () => {
      expect(read(file)).toMatch(FLAG_OBJ);
    });
  }
});
