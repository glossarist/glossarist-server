// The deployment-config logic of the ingest, pure and unit-tested:
// wrangler-config (JSONC) parsing into the manifest, and the switch's
// parity gate. scripts/ingest.mjs imports these; nothing here touches the
// network or the filesystem beyond the text it is given.

/**
 * Parse a wrangler config's text (JSONC: line and block comments, trailing
 * commas) into the deployment manifest the ingest needs.
 * Field names follow the wrangler schema: d1_databases[].database_name,
 * kv_namespaces[].id, r2_buckets[].bucket_name.
 */
export function parseWranglerConfig(text) {
  const jsonc = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")
    .replace(/,\s*([}\]])/g, "$1");
  const cfg = JSON.parse(jsonc);
  const vars = cfg.vars ?? {};
  const mounts = String(vars.SITE_MOUNTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return {
    mounts,
    browserMount: String(vars.BROWSER_MOUNT ?? "").trim() || mounts[0] || "",
    canonicalOrigin: String(vars.CANONICAL_ORIGIN ?? "").trim().replace(/\/+$/, "") || null,
    db: cfg.d1_databases?.[0]?.database_name ?? null,
    kvNamespace: cfg.kv_namespaces?.[0]?.id ?? null,
    bucket: cfg.r2_buckets?.[0]?.bucket_name ?? null,
  };
}

/**
 * The switch's parity gate. Given the old build id (null on a first
 * deployment), the declared mounts, and an `r2has(key)` presence probe,
 * return the list of missing artifacts; an empty list means the switch may
 * proceed. Rules: everything the currently served build carries for the
 * declared mounts and the ontologies must be present in the new build, and
 * every declared mount must exist in the new build at all.
 */
export function parityGate({ oldBuildId, newBuildId, mounts, r2has }) {
  const missing = [];
  if (oldBuildId) {
    for (const m of mounts) {
      if (r2has(`builds/${oldBuildId}/site/${m}/index.html`) && !r2has(`builds/${newBuildId}/site/${m}/index.html`)) {
        missing.push(`site/${m}/index.html`);
      }
    }
    if (r2has(`builds/${oldBuildId}/ontologies/gloss.ttl`) && !r2has(`builds/${newBuildId}/ontologies/gloss.ttl`)) {
      missing.push("ontologies/gloss.ttl");
    }
  }
  for (const m of mounts) {
    if (!r2has(`builds/${newBuildId}/site/${m}/index.html`)) missing.push(`site/${m}/index.html (declared mount absent from the new build)`);
  }
  return missing;
}
