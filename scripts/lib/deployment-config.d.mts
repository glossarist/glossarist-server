/** Types for scripts/lib/deployment-config.mjs. */
export interface DeploymentManifest {
  mounts: string[];
  browserMount: string;
  canonicalOrigin: string | null;
  db: string | null;
  kvNamespace: string | null;
  bucket: string | null;
}
export function parseWranglerConfig(text: string): DeploymentManifest;
export function parityGate(args: {
  oldBuildId: string | null;
  newBuildId: string;
  mounts: string[];
  r2has: (key: string) => boolean;
}): string[];
