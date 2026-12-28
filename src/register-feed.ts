// GET /v1/registers/{id}/feed — the register's Atom 1.0 change feed, served
// from the ingested build (concept-browser #340/#341, server #243).
//
// concept-browser emits `data/<register>/feed.xml` at build time — one entry
// per edition when the deployment models edition lineage, otherwise a single
// entry for the current edition; `updated` is the build time; bulk formats
// are enclosures; `atom:id` values come from the register's uriBase — and the
// ingest uploads the whole site tree to R2, so the feed already sits in the
// bucket under builds/<build_id>/site/<mount>/data/<register>/feed.xml: the
// same immutable build prefix the static site serves from (src/site.ts).
// This module reads that object and never synthesizes a feed — a build that
// predates the emitter answers the `feed-not-available` problem naming the
// build id.
import type { Env } from "./types.js";
import { json, problem } from "./http.js";
import { deployment, sitePrefix } from "./deployment.js";

export const FEED_MEDIA_TYPE = "application/atom+xml; charset=utf-8";

/** The file the emitter writes inside a register's data directory. */
const FEED_FILE = "feed.xml";

// ---------------------------------------------------------------------------
// The Atom 1.0 shape the emitter produces, parsed without a dependency: a
// fixed, well-formed subset (default Atom namespace, escaped text, `<link …/>`
// elements). Not a general XML parser — anything beyond the emitted shape is
// reported as absent rather than guessed.
// ---------------------------------------------------------------------------

export interface FeedEnclosure {
  href: string | null;
  type: string | null;
  length: number | null;
}

export interface FeedEntry {
  /** The edition's stable URI (from the register's uriBase). */
  id: string | null;
  title: string | null;
  /** RFC 3339 timestamp of the edition's last recorded change. */
  updated: string | null;
  /** The edition's dataset page (the entry's rel="alternate" link). */
  alternate: string | null;
  summary: string | null;
  enclosures: FeedEnclosure[];
}

export interface ParsedFeed {
  id: string | null;
  title: string | null;
  /** The feed's atom:updated — the build time, as stamped by the emitter. */
  updated: string | null;
  /** The register's dataset page (the feed's rel="alternate" link). */
  alternate: string | null;
  entries: FeedEntry[];
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decode the XML entities the emitter escapes (`escapeXml` in atom-feed.ts). */
function unescapeXml(text: string): string {
  return text.replace(/&(?:(amp|lt|gt|quot|apos)|#[xX]([0-9a-fA-F]+)|#(\d+));/g, (whole, named?: string, hex?: string, dec?: string) => {
    if (named) return NAMED_ENTITIES[named] ?? whole;
    const code = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function attrsOf(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of source.matchAll(/([A-Za-z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[m[1]!] = unescapeXml(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/** The text content of the first `<tag>` element in `xml`, or null. */
function elementText(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? unescapeXml(m[1]!).trim() : null;
}

interface AtomLink {
  rel: string | null;
  type: string | null;
  href: string | null;
  length: number | null;
}

function linksOf(xml: string): AtomLink[] {
  const links: AtomLink[] = [];
  for (const m of xml.matchAll(/<link\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]!);
    links.push({
      rel: a.rel ?? null,
      type: a.type ?? null,
      href: a.href ?? null,
      length: a.length && /^\d+$/.test(a.length) ? Number(a.length) : null,
    });
  }
  return links;
}

/** Parse the emitter's `feed.xml` into its feed-level fields and entries. */
export function parseAtomFeed(xml: string): ParsedFeed {
  // Feed-level elements live before the first <entry>; splitting there keeps
  // an entry's <title>/<updated> from shadowing the feed's own.
  const firstEntry = xml.search(/<entry\b/i);
  const head = firstEntry === -1 ? xml : xml.slice(0, firstEntry);
  const entries = firstEntry === -1 ? [] : xml.slice(firstEntry).split(/<entry\b/i).slice(1).map((body) => {
    const links = linksOf(body);
    return {
      id: elementText(body, "id"),
      title: elementText(body, "title"),
      updated: elementText(body, "updated"),
      alternate: links.find((l) => l.rel === "alternate")?.href ?? null,
      summary: elementText(body, "summary"),
      enclosures: links.filter((l) => l.rel === "enclosure").map((l) => ({ href: l.href, type: l.type, length: l.length })),
    };
  });
  return {
    id: elementText(head, "id"),
    title: elementText(head, "title"),
    updated: elementText(head, "updated"),
    alternate: linksOf(head).find((l) => l.rel === "alternate")?.href ?? null,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Reading the ingested build
// ---------------------------------------------------------------------------

/** The R2 objects a register's feed can live at, in serving order: the
 *  browser mount first (the primary browser tree), then the remaining
 *  declared mounts — a multi-tenant deployment's secondary mount carries its
 *  own registers' feeds. */
export function feedObjectKeys(env: Env, register: string, build: string): { mount: string; key: string }[] {
  const { mounts, browserMount } = deployment(env);
  const ordered = [...new Set([browserMount, ...mounts].filter(Boolean))];
  return ordered.map((mount) => ({ mount, key: `builds/${build}/${sitePrefix(mount)}/data/${register}/${FEED_FILE}` }));
}

export type RegisterFeed =
  | { kind: "feed"; xml: string; parsed: ParsedFeed; build: string; mount: string; lastModified: string | null }
  | { kind: "unknown_register" }
  | { kind: "not_ingested" }
  | { kind: "feed_not_available"; build: string };

function httpDate(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    const d = c instanceof Date ? c : typeof c === "string" ? new Date(c) : null;
    if (d && !Number.isNaN(d.getTime())) return d.toUTCString();
  }
  return null;
}

/** Read one register's feed out of the current build (R2), or say honestly
 *  why there is none. The single loader behind the REST route, the MCP
 *  register_feed tool and the discovery presence checks. */
export async function loadRegisterFeed(env: Env, register: string): Promise<RegisterFeed> {
  const row = await env.DB.prepare("SELECT id FROM registers WHERE id = ?").bind(register).first() as { id: string } | null;
  if (!row) return { kind: "unknown_register" };
  const meta = await env.DB.prepare("SELECT key, value FROM meta WHERE key IN ('build_id', 'generated_at')").all();
  const m = Object.fromEntries(((meta.results ?? []) as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  if (!m.build_id) return { kind: "not_ingested" };
  for (const { mount, key } of feedObjectKeys(env, register, m.build_id)) {
    const obj = await env.ARTIFACTS.get(key);
    if (!obj) continue;
    const xml = await obj.text();
    return {
      kind: "feed",
      xml,
      parsed: parseAtomFeed(xml),
      build: m.build_id,
      mount,
      // Last-Modified: when the object was written to the bucket; the build's
      // generated_at stands in when a bucket double carries no write time.
      lastModified: httpDate(obj.uploaded, m.generated_at),
    };
  }
  return { kind: "feed_not_available", build: m.build_id };
}

/** Which of the given registers the ingested build carries a feed for (in
 *  the order given) — /dcat and /llms.txt advertise only feeds that exist,
 *  checked against the bucket so an older ingested build is reported as it
 *  is, never as it should be. */
export async function registersWithFeed(env: Env, registers: string[], build?: string | null): Promise<string[]> {
  if (registers.length === 0) return [];
  let buildId = build ?? null;
  if (!buildId) {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
    buildId = row?.value ?? null;
  }
  if (!buildId) return [];
  const present = await Promise.all(registers.map(async (register) => {
    for (const { key } of feedObjectKeys(env, register, buildId!)) {
      if (await env.ARTIFACTS.head(key)) return register;
    }
    return null;
  }));
  return present.filter((id): id is string => id !== null);
}

/** The JSON projection of the feed (Accept: application/json; the MCP
 *  register_feed tool returns the same document). */
export function feedDocument(register: string, feed: Extract<RegisterFeed, { kind: "feed" }>): Record<string, unknown> {
  return {
    register,
    build: feed.build,
    updated: feed.parsed.updated,
    entries: feed.parsed.entries.map((e) => ({
      id: e.id,
      title: e.title,
      updated: e.updated,
      alternate: e.alternate,
      enclosures: e.enclosures,
    })),
  };
}

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

export type FeedFormat = "atom" | "json";

const ATOM_TYPES = new Set(["application/atom+xml", "application/xml", "text/xml"]);

/** Content negotiation for the feed: Atom is the native form (also reached
 *  through the generic XML types — what a browser sends — and through a
 *  wildcard Accept), application/json the parsed projection. An explicitly
 *  named type always wins over a wildcard. Anything else is refused (406),
 *  like the rest of the API. */
export function feedFormat(accept: string | null | undefined): FeedFormat | null {
  const types = (accept ?? "")
    .split(",")
    .map((part) => part.split(";")[0]!.trim().toLowerCase())
    .filter(Boolean);
  if (types.some((t) => ATOM_TYPES.has(t))) return "atom";
  if (types.includes("application/json")) return "json";
  if (types.length === 0 || types.includes("*/*") || types.includes("application/*") || types.includes("text/*")) return "atom";
  return null;
}

/** GET /v1/registers/{id}/feed */
export async function registerFeedEndpoint(req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.pathname.split("/")[3] ?? "";
  const loaded = await loadRegisterFeed(env, register);
  if (loaded.kind === "unknown_register") return problem(404, "unknown_register", "Unknown register", register);
  if (loaded.kind === "not_ingested") return problem(503, "not_ingested", "No build ingested yet");
  if (loaded.kind === "feed_not_available") {
    // Never a synthesized feed: the build genuinely does not carry one.
    return problem(
      404,
      "feed-not-available",
      "This build carries no Atom feed for the register",
      `build ${loaded.build} has no data/${register}/${FEED_FILE} — the build predates the concept-browser feed emitter, or the register has no feed; re-ingest a build that emits one`,
    );
  }
  const format = feedFormat(req.headers.get("accept"));
  if (!format) {
    return problem(
      406,
      "format_not_offered",
      "This feed is offered as application/atom+xml (also application/xml, text/xml) or application/json",
      `Accept: ${req.headers.get("accept") ?? ""}`,
    );
  }
  // The feed's own rel="alternate" names the register's dataset page; when a
  // feed omits it, the deployment's page for the mount that carried the feed.
  const alternate = loaded.parsed.alternate ?? `${url.origin}/${loaded.mount}/dataset/${register}`;
  const headers: Record<string, string> = {
    vary: "accept",
    "cache-control": "public, max-age=600",
    "access-control-allow-origin": "*",
    link: `<${alternate}>; rel="alternate"`,
    ...(loaded.lastModified ? { "last-modified": loaded.lastModified } : {}),
  };
  if (format === "json") return json(feedDocument(register, loaded), 200, headers);
  // Served exactly as the build emitted it — never re-serialized.
  return new Response(loaded.xml, { status: 200, headers: { ...headers, "content-type": FEED_MEDIA_TYPE } });
}
