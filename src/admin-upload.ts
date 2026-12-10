// POST /admin/upload — batched R2 writes through the bucket binding.
//
// The site tree is ~45k objects. Uploading them one `wrangler r2 object put`
// per object costs ~1.5 s of CPU per fresh process — hours on an idle machine,
// days under load — and that recurs on every site release. Through the
// binding, one request carries many objects: the ingest sends NDJSON batches
// (base64 bodies, binary-safe) and this route puts them concurrently.
// Admin-token gated like the other admin routes; keys are confined to builds/.
import { json, problem } from "./http.js";
import type { Env } from "./types.js";

const MAX_ENTRIES = 2000;
const PUT_CONCURRENCY = 32;

type Entry = { key?: unknown; b64?: unknown };

export function parseUploadBatch(text: string): { key: string; bytes: Uint8Array }[] | string {
  const out: { key: string; bytes: Uint8Array }[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: Entry;
    try { e = JSON.parse(line) as Entry; } catch { return "malformed NDJSON line"; }
    const key = typeof e.key === "string" ? e.key : "";
    if (!key.startsWith("builds/") || key.includes("..") || key.includes("//")) return `key outside builds/: ${key.slice(0, 80) || "(empty)"}`;
    if (typeof e.b64 !== "string") return `missing b64 for ${key}`;
    const bytes = Uint8Array.from(atob(e.b64), (c) => c.charCodeAt(0));
    out.push({ key, bytes });
    if (out.length > MAX_ENTRIES) return `more than ${MAX_ENTRIES} entries in one batch`;
  }
  if (out.length === 0) return "empty batch";
  return out;
}

export async function adminUpload(req: Request, env: Env, url: URL): Promise<Response> {
  // The token travels in the Authorization header; `?token=` is still accepted for older callers,
  // but a query string is recorded in request logs.
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? url.searchParams.get("token");
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return problem(401, "unauthorized", "Admin token required");

  const parsed = parseUploadBatch(await req.text());
  if (typeof parsed === "string") return problem(400, "bad_batch", parsed);

  let done = 0, bytes = 0, next = 0;
  const worker = async () => {
    while (next < parsed.length) {
      const e = parsed[next++];
      await env.ARTIFACTS.put(e.key, e.bytes);
      bytes += e.bytes.length;
      done++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PUT_CONCURRENCY, parsed.length) }, worker));
  return json({ uploaded: done, bytes });
}
