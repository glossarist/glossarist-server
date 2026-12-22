// Federated cross-corpus search gateway (I2.1 first slice).
//
// One contract over the deployment's configured corpus search endpoints:
// descriptors ride the SEARCH_CORPORA wrangler var as a JSON array of
// {id, name, url, searchPath?}. Every selected corpus is queried in parallel
// through the egress allow-list with a bounded timeout; hits are normalized
// to UnifiedSearchResult, merged/deduped/ranked deterministically, and each
// corpus reports its own honest status — one failing corpus never fails the
// response. No corpora configured is an honest empty result with a note.
import type { Env } from "./types.js";
import { json, problem } from "./http.js";
import { egressFetch } from "./egress.js";
import { normalizeDesignation } from "./normalize-designation.js";

export interface SearchCorpusDescriptor {
  id: string;
  name: string;
  /** Base URL of the corpus service (https; its origin is the egress allow-list). */
  url: string;
  /** Search endpoint path relative to url; default /v1/search. */
  searchPath?: string;
}

export interface UnifiedSearchResult {
  corpus: string;
  id: string;
  title: string;
  url?: string;
  snippet?: string;
  citation?: string;
  score?: number;
}

export type CorpusSearchStatus = "ok" | "error" | "timeout" | "unconfigured";

export interface CorpusStatusEntry {
  id: string;
  status: CorpusSearchStatus;
  count: number;
  error?: string;
}

export interface SearchAllResult {
  query: string;
  corpora: CorpusStatusEntry[];
  results: UnifiedSearchResult[];
  count: number;
  /** Honesty note for configuration problems (missing/malformed SEARCH_CORPORA). */
  note?: string;
}

export interface SearchAllOptions {
  q: string;
  /** Restrict to these corpus ids (default: every configured corpus). */
  corpora?: string[];
  /** Max merged results (1-100; default 20). */
  limit?: number;
  /** Injected descriptors (tests); overrides env.SEARCH_CORPORA when present. */
  descriptors?: SearchCorpusDescriptor[];
  /** Per-corpus fetch deadline in ms (default 4000). */
  timeoutMs?: number;
}

export const DEFAULT_SEARCH_PATH = "/v1/search";
export const DEFAULT_SEARCH_TIMEOUT_MS = 4000;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 100;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function numberish(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function clampLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_SEARCH_LIMIT;
  return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(raw)));
}

function normalizeTimeout(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) return DEFAULT_SEARCH_TIMEOUT_MS;
  return Math.trunc(raw);
}

/** Parse SEARCH_CORPORA. Malformed input never throws: it yields no corpora
 *  plus an honest note. Invalid/duplicate descriptors are skipped with a note. */
export function parseSearchCorpora(raw: string | undefined): { descriptors: SearchCorpusDescriptor[]; note?: string } {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { descriptors: [], note: "no search corpora configured (SEARCH_CORPORA unset)" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { descriptors: [], note: "SEARCH_CORPORA is not valid JSON; no corpora searched" };
  }
  if (!Array.isArray(parsed)) {
    return { descriptors: [], note: "SEARCH_CORPORA must be a JSON array; no corpora searched" };
  }
  const descriptors: SearchCorpusDescriptor[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const entry of parsed) {
    if (!record(entry)) { skipped++; continue; }
    const id = text(entry.id);
    const name = text(entry.name);
    const url = text(entry.url);
    const searchPath = text(entry.searchPath);
    if (!id || !name || !url || seen.has(id)) { skipped++; continue; }
    seen.add(id);
    descriptors.push({ id, name, url, ...(searchPath ? { searchPath } : {}) });
  }
  const notes: string[] = [];
  if (parsed.length === 0) notes.push("SEARCH_CORPORA is empty; no corpora searched");
  if (skipped > 0) notes.push(`skipped ${skipped} invalid or duplicate SEARCH_CORPORA descriptor(s)`);
  return { descriptors, ...(notes.length ? { note: notes.join("; ") } : {}) };
}

/** Build the corpus endpoint with q and limit. Requires an https descriptor
 *  URL and keeps the endpoint on that same origin (a path cannot escape it). */
function buildEndpoint(descriptor: SearchCorpusDescriptor, q: string, limit: number): URL | null {
  let base: URL;
  try {
    base = new URL(descriptor.url);
  } catch {
    return null;
  }
  if (base.protocol !== "https:") return null;
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  base.search = "";
  base.hash = "";
  const rawPath = typeof descriptor.searchPath === "string" && descriptor.searchPath.trim() !== ""
    ? descriptor.searchPath.trim()
    : DEFAULT_SEARCH_PATH;
  let endpoint: URL;
  try {
    endpoint = new URL(rawPath, base);
  } catch {
    return null;
  }
  if (endpoint.protocol !== "https:" || endpoint.origin !== base.origin) return null;
  endpoint.searchParams.set("q", q);
  endpoint.searchParams.set("limit", String(limit));
  return endpoint;
}

function citationOf(row: Record<string, unknown>): string | undefined {
  const raw = row.citation;
  if (typeof raw === "string") {
    const c = text(raw);
    if (c) return c;
  } else if (record(raw)) {
    const register = text(raw.register);
    const identifier = text(raw.identifier);
    if (register) return identifier ? `${register} ${identifier}` : register;
    const c = text(raw.text) ?? text(raw.label) ?? text(raw.title) ?? text(raw.urn) ?? text(raw.id);
    if (c) return c;
  }
  const direct = text(row.urn) ?? text(row.ref) ?? text(row.reference) ?? text(row.num);
  if (direct) return direct;
  const register = text(row.register);
  const identifier = text(row.identifier);
  if (register) return identifier ? `${register} ${identifier}` : register;
  return undefined;
}

/** Normalize one corpus hit. Explicit generic fields win; vocab /v1/search
 *  rows ({register, uuid, designation, identifier}) fall back cleanly. */
function normalizeResult(corpus: string, raw: unknown): UnifiedSearchResult | null {
  if (!record(raw)) return null;
  const register = text(raw.register);
  const uuid = text(raw.uuid);
  const rawId = typeof raw.id === "number" && Number.isFinite(raw.id) ? String(raw.id) : text(raw.id);
  const id = rawId
    ?? text(raw.concept_id)
    ?? text(raw.slug)
    ?? text(raw.urn)
    ?? text(raw.uri)
    ?? (register && uuid ? `${register}:${uuid}` : uuid ?? text(raw.identifier));
  if (!id) return null;
  const title = text(raw.title)
    ?? text(raw.title_eng)
    ?? text(raw.title_fra)
    ?? text(raw.designation)
    ?? text(raw.label)
    ?? text(raw.name)
    ?? text(raw.term)
    ?? text(raw.identifier)
    ?? id;
  const url = text(raw.url) ?? text(raw.browser_url) ?? text(raw.href) ?? text(raw.link) ?? text(raw.permalink);
  const snippet = text(raw.snippet)
    ?? text(raw.excerpt)
    ?? text(raw.definition)
    ?? text(raw.summary)
    ?? text(raw.description)
    ?? text(raw.scope)
    ?? text(raw.subject_eng);
  const citation = citationOf(raw);
  const score = numberish(raw.score);
  const result: UnifiedSearchResult = { corpus, id, title };
  if (url) result.url = url;
  if (snippet) result.snippet = snippet;
  if (citation) result.citation = citation;
  if (score !== undefined) result.score = score;
  return result;
}

/** Accept an array body or the common envelope keys a corpus may use. */
function extractItems(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (!record(body)) return null;
  for (const key of [
    "results", "hits", "items", "data", "documents",
    "publications", "certificates", "terms", "resolutions", "meetings",
  ]) {
    const value = body[key];
    if (Array.isArray(value)) return value;
  }
  return null;
}

/** Deterministic per-corpus order: score descending (missing last), then the
 *  corpus's own returned order; duplicates (corpus+id) keep the best-ranked. */
function rankAndDedupe(results: UnifiedSearchResult[]): UnifiedSearchResult[] {
  const indexed = results.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    const sa = a.item.score ?? -Infinity;
    const sb = b.item.score ?? -Infinity;
    if (sa !== sb) return sb - sa;
    return a.index - b.index;
  });
  const seen = new Set<string>();
  const out: UnifiedSearchResult[] = [];
  for (const { item } of indexed) {
    const key = `${item.corpus}\u0000${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Merge per-corpus ranked lists: round-robin interleaving in descriptor
 *  order gives every corpus a fair deterministic tie-break; scored results
 *  rank ahead of unscored ones globally, ties broken by interleave rank. */
function mergeRanked(perCorpus: { id: string; results: UnifiedSearchResult[] }[], limit: number): UnifiedSearchResult[] {
  const queues = perCorpus.map((c) => ({ id: c.id, results: rankAndDedupe(c.results) }));
  const interleaved: { item: UnifiedSearchResult; rank: number }[] = [];
  let depth = 0;
  let progressed = queues.some((q) => q.results.length > 0);
  while (progressed) {
    progressed = false;
    for (const q of queues) {
      if (depth < q.results.length) {
        interleaved.push({ item: q.results[depth], rank: interleaved.length });
        progressed = true;
      }
    }
    depth++;
  }
  interleaved.sort((a, b) => {
    const sa = a.item.score ?? -Infinity;
    const sb = b.item.score ?? -Infinity;
    if (sa !== sb) return sb - sa;
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.item.corpus !== b.item.corpus) return a.item.corpus < b.item.corpus ? -1 : 1;
    if (a.item.id !== b.item.id) return a.item.id < b.item.id ? -1 : 1;
    return 0;
  });
  const seen = new Set<string>();
  const out: UnifiedSearchResult[] = [];
  for (const { item } of interleaved) {
    const key = `${item.corpus}\u0000${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

interface CorpusRun {
  entry: CorpusStatusEntry;
  results: UnifiedSearchResult[];
}

function failedCorpus(id: string, status: "error" | "timeout", error: string): CorpusRun {
  return { entry: { id, status, count: 0, error }, results: [] };
}

function isTimeoutError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const name = (e as { name?: string }).name;
  return name === "TimeoutError" || name === "AbortError";
}

type WorkOutcome =
  | { kind: "egress" }
  | { kind: "http"; status: number }
  | { kind: "body"; text: string };

type SearchAllEnv = Pick<Env, "SEARCH_CORPORA"> &
  Partial<Pick<Env, "DB" | "CANONICAL_ORIGIN">>;

async function runSelfVocabularyCorpus(
  env: SearchAllEnv,
  id: string,
  q: string,
  limit: number,
): Promise<CorpusRun | null> {
  if (!env.DB || !env.CANONICAL_ORIGIN) return null;
  const stripped = q.replace(/[%_]/g, "");
  const like = `%${stripped}%`;
  const normLike = `%${normalizeDesignation(stripped)}%`;
  try {
    const rows = await env.DB.prepare(
      `SELECT register, uuid, lang, designation, normative_status FROM designations
       WHERE (designation LIKE ? OR designation_norm LIKE ?)
       ORDER BY designation LIMIT ?`,
    ).bind(like, normLike, limit).all();
    const normalized: UnifiedSearchResult[] = [];
    for (const raw of rows.results) {
      const item = normalizeResult(id, raw);
      if (item) normalized.push(item);
    }
    const deduped = rankAndDedupe(normalized);
    return { entry: { id, status: "ok", count: deduped.length }, results: deduped };
  } catch (e) {
    return failedCorpus(id, "error", e instanceof Error ? e.message : String(e));
  }
}

async function runCorpus(
  descriptor: SearchCorpusDescriptor,
  q: string,
  limit: number,
  timeoutMs: number,
  env?: SearchAllEnv,
): Promise<CorpusRun> {
  const id = descriptor.id;
  if (env && (descriptor.searchPath ?? DEFAULT_SEARCH_PATH) === DEFAULT_SEARCH_PATH) {
    try {
      const descriptorOrigin = new URL(descriptor.url).origin;
      const canonicalOrigin = env.CANONICAL_ORIGIN ? new URL(env.CANONICAL_ORIGIN).origin : null;
      if (canonicalOrigin === descriptorOrigin) {
        const selfRun = await runSelfVocabularyCorpus(env, id, q, limit);
        if (selfRun) return selfRun;
      }
    } catch {
      // Fall through to the network path for malformed descriptor URLs.
    }
  }
  const endpoint = buildEndpoint(descriptor, q, limit);
  if (!endpoint) return failedCorpus(id, "error", "invalid corpus url (an https url on one origin is required)");
  const allowed = new Set([new URL(descriptor.url).origin]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const timeoutPromise = new Promise<"__timeout__">((resolve) => {
      timer = setTimeout(() => resolve("__timeout__"), timeoutMs);
    });
    const work = (async (): Promise<WorkOutcome> => {
      const res = await egressFetch(endpoint.toString(), allowed, {
        signal: timeoutSignal,
        headers: { accept: "application/json" },
      });
      if (res === null) return { kind: "egress" };
      if (!res.ok) return { kind: "http", status: res.status };
      return { kind: "body", text: await res.text() };
    })();
    const outcome = await Promise.race([work, timeoutPromise]);
    if (outcome === "__timeout__") return failedCorpus(id, "timeout", `timed out after ${timeoutMs}ms`);
    if (outcome.kind === "egress") return failedCorpus(id, "error", "blocked by egress policy (https corpus url required)");
    if (outcome.kind === "http") return failedCorpus(id, "error", `HTTP ${outcome.status}`);
    let body: unknown;
    try {
      body = JSON.parse(outcome.text);
    } catch {
      return failedCorpus(id, "error", "invalid JSON response");
    }
    const items = extractItems(body);
    if (!items) return failedCorpus(id, "error", "unrecognized response shape (no results array)");
    const normalized: UnifiedSearchResult[] = [];
    for (const raw of items) {
      const item = normalizeResult(id, raw);
      if (item) normalized.push(item);
    }
    const deduped = rankAndDedupe(normalized);
    return { entry: { id, status: "ok", count: deduped.length }, results: deduped };
  } catch (e) {
    if (isTimeoutError(e)) return failedCorpus(id, "timeout", `timed out after ${timeoutMs}ms`);
    const message = e instanceof Error && e.message ? e.message : String(e);
    return failedCorpus(id, "error", message);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function searchAll(
  env: SearchAllEnv,
  opts: SearchAllOptions,
): Promise<SearchAllResult> {
  const q = typeof opts?.q === "string" ? opts.q.trim() : "";
  if (!q) return { query: "", corpora: [], results: [], count: 0, note: "q is required" };
  const limit = clampLimit(opts.limit);
  const timeoutMs = normalizeTimeout(opts.timeoutMs);
  const notes: string[] = [];

  let descriptors: SearchCorpusDescriptor[];
  if (opts.descriptors) {
    descriptors = opts.descriptors;
  } else {
    const parsed = parseSearchCorpora(env?.SEARCH_CORPORA);
    descriptors = parsed.descriptors;
    if (parsed.note) notes.push(parsed.note);
  }

  const requested = (opts.corpora ?? []).map((id) => id.trim()).filter(Boolean);
  let selected: SearchCorpusDescriptor[];
  const unknown: string[] = [];
  if (requested.length > 0) {
    const wanted = new Set(requested);
    const known = new Set(descriptors.map((d) => d.id));
    selected = descriptors.filter((d) => wanted.has(d.id));
    for (const id of requested) {
      if (!known.has(id) && !unknown.includes(id)) unknown.push(id);
    }
  } else {
    selected = descriptors;
  }

  const runs = await Promise.all(selected.map((d) => runCorpus(d, q, limit, timeoutMs, env)));
  const corpora: CorpusStatusEntry[] = [
    ...runs.map((r) => r.entry),
    ...unknown.map((id): CorpusStatusEntry => ({
      id,
      status: "unconfigured",
      count: 0,
      error: "unknown corpus (not configured in SEARCH_CORPORA)",
    })),
  ];
  const results = mergeRanked(
    runs.map((r, index) => ({ id: selected[index].id, results: r.results })),
    limit,
  );
  const out: SearchAllResult = { query: q, corpora, results, count: results.length };
  if (notes.length > 0) out.note = notes.join("; ");
  return out;
}

/** GET /v1/search/all?q=…&corpora=a,b&limit=… — federated search endpoint. */
export async function searchAllEndpoint(_req: Request, env: Env, url: URL): Promise<Response> {
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (!q) return problem(400, "query_required", "The q query parameter is required");
  const corpora = url.searchParams.getAll("corpora")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const limitParam = url.searchParams.get("limit");
  const limit = limitParam === null ? undefined : Number(limitParam);
  const result = await searchAll(env, {
    q,
    corpora: corpora.length > 0 ? corpora : undefined,
    limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
  });
  return json(result);
}
