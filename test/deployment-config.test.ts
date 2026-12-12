// The ingest's deployment-config logic, pure: wrangler-config parsing into
// the manifest, and the switch's parity gate. These tests are the contract
// for scripts/lib/deployment-config.mjs — the field names follow the
// wrangler schema, and the gate names exactly what a half-built switch
// would miss.
import { describe, expect, it } from "vitest";
import { parseWranglerConfig, parityGate } from "../scripts/lib/deployment-config.mjs";

const WRANGLER = `{
  // A production deployment: comments and trailing commas must not break parsing.
  "name": "example-vocab",
  "compatibility_date": "2026-11-01",
  "vars": {
    "SITE_MOUNTS": "vocab,cie",
    "BROWSER_MOUNT": "vocab",
    "CANONICAL_ORIGIN": "https://vocab.example.org",
  },
  "d1_databases": [{ "binding": "DB", "database_name": "example-glossarist", "database_id": "aaaa-bbbb" }],
  "kv_namespaces": [{ "binding": "VERSIONS", "id": "kv-namespace-id" }],
  "r2_buckets": [{ "binding": "ARTIFACTS", "bucket_name": "example-artifacts" }],
  "routes": [{ "pattern": "vocab.example.org", "custom_domain": true }],
}`;

describe("parseWranglerConfig", () => {
  it("reads the manifest from a JSONC wrangler config", () => {
    const dep = parseWranglerConfig(WRANGLER);
    expect(dep.mounts).toEqual(["vocab", "cie"]);
    expect(dep.browserMount).toBe("vocab");
    expect(dep.canonicalOrigin).toBe("https://vocab.example.org");
    expect(dep.db).toBe("example-glossarist");
    expect(dep.kvNamespace).toBe("kv-namespace-id");
    expect(dep.bucket).toBe("example-artifacts");
  });

  it("reads the field names of the wrangler schema — database_name and id", () => {
    // The exact shape the provisioner writes and wrangler deploys with.
    const dep = parseWranglerConfig(WRANGLER);
    expect(dep.db).not.toBeNull();
    expect(dep.kvNamespace).not.toBeNull();
  });

  it("defaults the browser mount to the first declared mount", () => {
    const dep = parseWranglerConfig(JSON.stringify({ vars: { SITE_MOUNTS: "alpha, beta" } }));
    expect(dep.mounts).toEqual(["alpha", "beta"]);
    expect(dep.browserMount).toBe("alpha");
  });

  it("returns an empty manifest for a config without vars or bindings", () => {
    const dep = parseWranglerConfig("{}");
    expect(dep).toEqual({ mounts: [], browserMount: "", canonicalOrigin: null, db: null, kvNamespace: null, bucket: null });
  });

  it("does not let a URL's double slash be eaten as a comment", () => {
    const dep = parseWranglerConfig('{"vars":{"CANONICAL_ORIGIN":"https://vocab.example.org"}}');
    expect(dep.mounts).toEqual([]);
    expect(dep.canonicalOrigin).toBe("https://vocab.example.org");
  });
});

describe("parityGate", () => {
  const OLD = "b-old", NEW = "b-new";
  const has = (...keys: string[]) => {
    const set = new Set(keys);
    return (key: string) => set.has(key);
  };

  it("passes when the new build carries every declared mount the old one carried, and the ontologies", () => {
    const r2has = has(
      `builds/${OLD}/site/vocab/index.html`, `builds/${NEW}/site/vocab/index.html`,
      `builds/${OLD}/ontologies/gloss.ttl`, `builds/${NEW}/ontologies/gloss.ttl`,
    );
    expect(parityGate({ oldBuildId: OLD, newBuildId: NEW, mounts: ["vocab"], r2has })).toEqual([]);
  });

  it("names a mount the old build served but the new one lacks", () => {
    const r2has = has(`builds/${OLD}/site/vocab/index.html`, `builds/${OLD}/ontologies/gloss.ttl`, `builds/${NEW}/ontologies/gloss.ttl`);
    const missing = parityGate({ oldBuildId: OLD, newBuildId: NEW, mounts: ["vocab"], r2has });
    expect(missing).toContain("site/vocab/index.html");
  });

  it("names the ontologies the old build published but the new one lacks — the 2026-12-11 miss", () => {
    const r2has = has(
      `builds/${OLD}/site/vocab/index.html`, `builds/${NEW}/site/vocab/index.html`,
      `builds/${OLD}/ontologies/gloss.ttl`,
    );
    const missing = parityGate({ oldBuildId: OLD, newBuildId: NEW, mounts: ["vocab"], r2has });
    expect(missing).toEqual(["ontologies/gloss.ttl"]);
  });

  it("requires every declared mount to exist in the new build, old or not", () => {
    const r2has = has(`builds/${NEW}/site/vocab/index.html`);
    const missing = parityGate({ oldBuildId: null, newBuildId: NEW, mounts: ["vocab", "cie"], r2has });
    expect(missing).toEqual(["site/cie/index.html (declared mount absent from the new build)"]);
  });

  it("passes a first deployment that carries its declared mounts", () => {
    const r2has = has(`builds/${NEW}/site/vocab/index.html`);
    expect(parityGate({ oldBuildId: null, newBuildId: NEW, mounts: ["vocab"], r2has })).toEqual([]);
  });
});
