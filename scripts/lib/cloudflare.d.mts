export interface CloudflareAccount {
  name: string;
  id: string;
}
export function parseWhoamiAccounts(text: string): CloudflareAccount[];
export function parseDeployedUrl(text: string): string | null;
export function detectCloudflareAccount(opts?: {
  env?: Record<string, string | undefined>;
  runWhoami?: () => string;
}): {
  id: string | null;
  name?: string;
  source: "env" | "whoami" | "ambiguous" | "unauthenticated";
  accounts: CloudflareAccount[];
};
export function requireAccountId(): string;
