// Read-only accessors over the current build's site tree in R2 (ARTIFACTS):
// the served concept wire document (`concepts/<uuid>.json`, the gl: JSON-LD
// the editor and alignment route read), its dataset source copy
// (`concepts/<uuid>.yaml` — the concept-browser build emits the source
// dataset file verbatim next to the JSON), and the register manifest
// (`manifest.json`, whose `datasetUri` is the register's publication URN).
// Every declared mount (SITE_MOUNTS) is tried in order. A missing or
// unreadable object is absent data — never an error.
import type { Env } from "./types.js";
import { deployment, sitePrefix } from "./deployment.js";

async function servedText(env: Env, register: string, relativePath: string): Promise<string | null> {
  if (!env.ARTIFACTS) return null;
  try {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
    const buildId = row?.value;
    if (!buildId) return null;
    const { mounts, browserMount } = deployment(env);
    const candidates = mounts.length > 0 ? mounts : browserMount ? [browserMount] : [];
    for (const mount of candidates) {
      const key = `builds/${buildId}/${sitePrefix(mount)}/data/${register}/${relativePath}`;
      const obj = await env.ARTIFACTS.get(key);
      if (obj) return await obj.text();
    }
  } catch { /* unreadable — treated as absent */ }
  return null;
}

/** The concept's served wire document (gl: JSON-LD), or null when absent. */
export async function servedConceptWire(env: Env, register: string, uuid: string): Promise<Record<string, unknown> | null> {
  const text = await servedText(env, register, `concepts/${encodeURIComponent(uuid)}.json`);
  if (text === null) return null;
  try {
    const doc = JSON.parse(text) as unknown;
    return doc !== null && typeof doc === "object" && !Array.isArray(doc) ? doc as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The concept's dataset YAML source from the served build, or null when absent. */
export async function servedConceptYaml(env: Env, register: string, uuid: string): Promise<string | null> {
  return servedText(env, register, `concepts/${encodeURIComponent(uuid)}.yaml`);
}

/** The register's dataset URI (publication URN, e.g. `urn:oiml:pub:v:2:2012`)
 *  from the served manifest, or null when the manifest does not declare one. */
export async function servedRegisterDatasetUri(env: Env, register: string): Promise<string | null> {
  const text = await servedText(env, register, "manifest.json");
  if (text === null) return null;
  try {
    const manifest = JSON.parse(text) as { datasetUri?: unknown };
    return typeof manifest.datasetUri === "string" && manifest.datasetUri.trim() !== ""
      ? manifest.datasetUri.trim()
      : null;
  } catch {
    return null;
  }
}
