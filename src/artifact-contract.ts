// Emitter↔reader artifact contract (glossarist-server #11).
//
// concept-browser stamps `schemaVersion: "1.0.0"` on every dataset's
// manifest.json, index.json and index-meta.json. This list is the set of
// artifact schema versions the server reader accepts; the ingest refuses a
// manifest carrying anything else, so an emitter bump fails loud instead of
// silently mis-reading the artifact. test/contract-drift.test.ts pins the
// two sides together.
export const SUPPORTED_ARTIFACT_SCHEMA_VERSIONS: ReadonlyArray<string> = ["1.0.0"];

export function isSupportedArtifactSchemaVersion(value: unknown): boolean {
  return typeof value === "string" && SUPPORTED_ARTIFACT_SCHEMA_VERSIONS.includes(value);
}
