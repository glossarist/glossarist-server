import type { Env, Route } from "./types.js";
import { conceptVersionStatusFromStatus } from "./iso19135.js";
import type { Iso19135ConceptVersionStatus } from "./iso19135.js";
import { json, problem, withConditional } from "./http.js";
import { pickFormat, contentTypeFor } from "./negotiate.js";
import { sparqlEndpoint } from "./sparql.js";
import { mcpEndpoint } from "./mcp.js";
import { llmsTxt } from "./llms-txt.js";
import { llmsFullTxt } from "./llms-full-txt.js";
import { workflowEndpoint } from "./workflow.js";
import { sweepEndpoint } from "./sweep.js";
import { itemClassesEndpoint, itemsEndpoint } from "./items-endpoints.js";
import { createProposal, listProposals, getProposal, transitionProposal } from "./proposals.js";
import { dcatEndpoint } from "./dcat.js";
import { provEndpoint } from "./prov.js";
import { ontologiesIndex, ontologyDoc } from "./ontologies.js";
import { conformanceEndpoint } from "./conformance.js";
import { openapiEndpoint } from "./openapi.js";
import { adminEmbed, semanticSearch } from "./semantic.js";
import { askEndpoint } from "./ask.js";
import { searchAllEndpoint } from "./search-all.js";
import { adminUpload } from "./admin-upload.js";
import { keysEndpoint, issueEntryCredential, issueEntityCredential, recordAttestation, verifyItem, listEntities, getEntity } from "./credentials.js";
import { normalizeDesignation } from "./normalize-designation.js";
import { naturalSortKey } from "./natural-sort.js";
import { staticSite } from "./site.js";
import { homePage } from "./home.js";
import { docsEndpoint } from "./docs.js";
import { cloudflareIssuesWebhook } from "./webhooks.js";
import { changelogEndpoint } from "./changelog.js";
import { protectedResourceMetadataEndpoint } from "./oauth-protected-resource.js";
import { adminProductEvent } from "./product-webhooks.js";
import { conceptRelations } from "./concept-relations.js";
import { conceptLineage } from "./concept-lineage.js";
import { registerFeedEndpoint } from "./register-feed.js";
import { alignmentCandidatesEndpoint } from "./alignment.js";

/** GET /profile — the GLOSS SKOS profile (W3C Profiles Vocabulary), served
 *  from the site's public tree as Turtle. The file is the one published in
 *  glossarist/docs (spec/profiles/profile.ttl), copied at build time. */
async function profile(req: Request, env: Env, url: URL): Promise<Response> {
  if (!env.ASSETS) return problem(503, "profile_unavailable", "The profile is served from the static assets in production");
  const asset = await env.ASSETS.fetch(new URL("/profile.ttl", url.origin));
  if (!asset.ok) return problem(503, "profile_unavailable", "The profile document is not available in this build");
  return new Response(asset.body, {
    status: 200,
    headers: {
      "content-type": "text/turtle; charset=utf-8",
      vary: "accept",
      "cache-control": "public, max-age=600",
      "access-control-allow-origin": "*",
    },
  });
}

// Paths that must always answer with Problem Details JSON, never the HTML
// site's 404 page. Everything else falls through to the R2-backed static site.
const API_PATH = /^\/(v1|sparql|mcp|id|dcat|prov|ontologies|conformance|admin|healthz|\.well-known)(\/|$)|^\/(openapi\.json|llms\.txt|llms-full\.txt)$/;

// Content types for per-concept artifacts served by the tenant's static host.
const ARTIFACT_EXT: Record<string, string> = {
  jsonld: ".jsonld",
  turtle: ".ttl",
  tbx: ".tbx",
  json: ".json",
};

async function registers(_req: Request, env: Env): Promise<Response> {
  const rows = await env.DB.prepare(
    "SELECT id, title, subtitle, uri_base, languages, concept_count, edition, series, domain FROM registers ORDER BY series, edition",
  ).all();
  return json({ registers: rows.results });
}

async function registerOne(_req: Request, env: Env, url: URL): Promise<Response> {
  const id = url.pathname.split("/")[3];
  const row = await env.DB.prepare(
    "SELECT id, title, subtitle, uri_base, languages, concept_count, edition, series, domain FROM registers WHERE id = ?",
  ).bind(id).first();
  if (!row) return problem(404, "unknown_register", "Unknown register", id);
  const ferin = await env.DB.prepare(
    "SELECT key, value FROM meta WHERE key IN ('build_id', 'generated_at', 'lineage_coverage')",
  ).all();
  return json({ ...row, meta: Object.fromEntries(ferin.results.map((r) => [r.key, r.value])) });
}

async function concepts(req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.pathname.split("/")[3];
  const lang = url.searchParams.get("lang");
  const status = url.searchParams.get("status");
  const cursor = url.searchParams.get("cursor");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 200);

  const where: string[] = ["c.register = ?"];
  const binds: string[] = [register];
  if (lang) { where.push("EXISTS (SELECT 1 FROM designations d WHERE d.register = c.register AND d.uuid = c.uuid AND d.lang = ?)"); binds.push(lang); }
  if (status) { where.push("c.status = ?"); binds.push(status); }
  if (cursor) {
    const key = naturalSortKey(cursor);
    where.push("(c.uuid_sort > ? OR (c.uuid_sort = ? AND c.uuid > ?))");
    binds.push(key, key, cursor);
  }

  const rows = await env.DB.prepare(
    `SELECT c.uuid, c.identifier, c.status, c.title_eng FROM concepts c WHERE ${where.join(" AND ")} ORDER BY c.uuid_sort, c.uuid LIMIT ?`,
  ).bind(...binds, limit + 1).all();
  const results = rows.results as Record<string, unknown>[];
  const hasMore = results.length > limit;
  const page = hasMore ? results.slice(0, limit) : results;
  const nextCursor = hasMore ? String(page[page.length - 1].uuid) : null;

  let next: string | null = null;
  if (nextCursor) {
    const p = new URL(url.toString());
    p.searchParams.set("cursor", nextCursor);
    next = p.pathname + p.search;
  }
  return json({ register, concepts: page, next_cursor: nextCursor, next });
}

async function concept(req: Request, env: Env, url: URL): Promise<Response> {
  const uuid = url.pathname.split("/")[3];
  const register = url.searchParams.get("register");
  if (!register) return problem(400, "register_required", "The register query parameter is required");

  const row = await env.DB.prepare(
    "SELECT uuid, identifier, status, title_eng FROM concepts WHERE register = ? AND uuid = ?",
  ).bind(register, uuid).first();
  if (!row) return problem(404, "unknown_concept", "Unknown concept", `${register}/${uuid}`);

  const designations = await env.DB.prepare(
    "SELECT lang, designation FROM designations WHERE register = ? AND uuid = ? ORDER BY lang",
  ).bind(register, uuid).all();
  const relations = await conceptRelations(env, register, uuid);
  const sources = await env.DB.prepare(
    "SELECT urn, clause, kind FROM concept_sources WHERE register = ? AND uuid = ?",
  ).bind(register, uuid).all();
  const lineage = (await conceptLineage(env, register, uuid)).map(({ from_uuid, to_uuid, kind }) => ({ from_uuid, to_uuid, kind }));

  const reg = await env.DB.prepare("SELECT uri_base, domain FROM registers WHERE id = ?").bind(register).first();
  const format = pickFormat(req.headers.get("accept"));
  if (format !== "json" && format !== "jsonld") {
    // RDF/TBX forms are 303 pointers to the published lossless artifacts.
    const ext = ARTIFACT_EXT[format];
    const base = (reg?.uri_base as string | null) ?? "";
    if (base) return new Response(null, { status: 303, headers: { location: `${base}/data/${register}/concepts/${uuid}${ext}` } });
  }

  const persistedStatus = await currentConceptVersionStatus(env, register, uuid);
  return json({
    register,
    ...row,
    concept_version_status: persistedStatus ?? conceptVersionStatusFromStatus(row.status),
    designations: Object.fromEntries(
      (designations.results as { lang: string; designation: string }[]).map((d) => [d.lang, d.designation]),
    ),
    relations,
    sources: sources.results,
    lineage: { entries: lineage, coverage_note: "edition supersession is recorded only where the dataset models it" },
    artifacts: reg?.uri_base
      ? { jsonld: `${reg.uri_base}/data/${register}/concepts/${uuid}.jsonld`, ttl: `${reg.uri_base}/data/${register}/concepts/${uuid}.ttl`, tbx: `${reg.uri_base}/data/${register}/concepts/${uuid}.tbx` }
      : undefined,
  });
}

/** The persisted current ISO 19135:2025 concept version status (#277): the
 *  highest-version row in concept_version_statuses (written by the ingest,
 *  carrying the four dimensions and temporal applicability). Null when no
 *  row exists — the caller falls back to the derived mapping. Tolerates a
 *  database without the table (worker deployed ahead of the schema apply). */
async function currentConceptVersionStatus(
  env: Env, register: string, uuid: string,
): Promise<Iso19135ConceptVersionStatus | null> {
  try {
    const r = await env.DB.prepare(
      "SELECT validity, publication, redaction, deletion, valid_from, valid_to, version FROM concept_version_statuses WHERE register = ? AND uuid = ? ORDER BY version DESC LIMIT 1",
    ).bind(register, uuid).first() as Record<string, unknown> | null;
    if (!r) return null;
    const out: Iso19135ConceptVersionStatus = {};
    if (typeof r.validity === "string") out.validity = r.validity as Iso19135ConceptVersionStatus["validity"];
    if (typeof r.publication === "string") out.publication = r.publication as Iso19135ConceptVersionStatus["publication"];
    if (typeof r.redaction === "string") out.redaction = r.redaction as Iso19135ConceptVersionStatus["redaction"];
    if (typeof r.deletion === "string") out.deletion = r.deletion as Iso19135ConceptVersionStatus["deletion"];
    if (typeof r.valid_from === "string") out.validFrom = r.valid_from;
    if (typeof r.valid_to === "string") out.validTo = r.valid_to;
    if (typeof r.version === "number") out.version = r.version;
    return out;
  } catch {
    return null;
  }
}

async function relationsFor(req: Request, env: Env, url: URL): Promise<Response> {
  const uuid = url.pathname.split("/")[3];
  const register = url.searchParams.get("register");
  if (!register) return problem(400, "register_required", "The register query parameter is required");
  const direction = url.searchParams.get("direction") ?? "either";
  const allowed = direction === "outgoing" || direction === "incoming" ? direction : "either";
  const relations = await conceptRelations(env, register, uuid, allowed);
  return json({ register, uuid, direction, relations });
}

async function lineageFor(req: Request, env: Env, url: URL): Promise<Response> {
  const uuid = url.pathname.split("/")[3];
  const register = url.searchParams.get("register") ?? "";
  const lineage = await conceptLineage(env, register, uuid);
  const meta = await env.DB.prepare("SELECT value FROM meta WHERE key = 'lineage_coverage'").first() as { value: string } | null;
  const empty = lineage.length === 0;
  const note = empty
    ? "empty lineage is reported honestly: edition supersession appears here only where the dataset models it"
    : "lineage edges are read from the datasets' own modeled supersedes/equivalent edges; to_uuid is \"<register>:<concept id>\" naming the concept in the other edition";
  return json({ register, uuid, lineage, lineage_coverage: meta?.value ?? "0", note });
}

async function search(req: Request, env: Env, url: URL): Promise<Response> {
  if (url.searchParams.get("semantic") === "true") return semanticSearch(req, env, url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (!q) return problem(400, "query_required", "The q query parameter is required");
  const lang = url.searchParams.get("lang");
  const register = url.searchParams.get("register");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 25), 100);
  const stripped = q.replace(/[%_]/g, "");
  // Dual arm (#113 item 3): byte-wise LIKE keeps exact/case-folded-ASCII hits;
  // the norm arm folds the query the same way the ingest folded designations,
  // so ASCII queries reach accented rows ("ampere" → "ampère"). NULL norms
  // (unmigrated rows) match nothing on that arm — byte-wise stays the floor.
  const like = `%${stripped}%`;
  const normLike = `%${normalizeDesignation(stripped)}%`;
  const rows = await env.DB.prepare(
    `SELECT register, uuid, lang, designation, normative_status FROM designations
     WHERE (designation LIKE ? OR designation_norm LIKE ?) ${lang ? "AND lang = ?" : ""} ${register ? "AND register = ?" : ""} ORDER BY designation LIMIT ?`,
  ).bind(...(lang ? [like, normLike, lang] : [like, normLike]), ...(register ? [register] : []), limit).all();
  // Recognized entities (the second item class) are searchable alongside
  // designations — an additive field; glossary hits are unchanged.
  const strippedE = q.replace(/[%_]/g, "");
  const entities = await env.DB.prepare(
    `SELECT register, uuid, name, kind, identifier FROM entity_names WHERE (name LIKE ? OR identifier LIKE ?) ${register ? "AND register = ?" : ""} ORDER BY name LIMIT 10`,
  ).bind(...[`%${strippedE}%`, `%${strippedE}%`, ...(register ? [register] : [])]).all();
  return json({ query: q, hits: rows.results, entities: entities.results });
}

async function suggest(req: Request, env: Env, url: URL): Promise<Response> {
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (!q) return json({ suggestions: [] });
  const rows = await env.DB.prepare(
    "SELECT DISTINCT designation FROM designations WHERE designation LIKE ? ORDER BY designation LIMIT 10",
  ).bind(`${q.replace(/[%_]/g, "")}%`).all();
  return json({ suggestions: (rows.results as { designation: string }[]).map((r) => r.designation) });
}

async function editions(req: Request, env: Env, url: URL): Promise<Response> {
  const series = url.searchParams.get("lineage");
  const rows = series
    ? await env.DB.prepare("SELECT id, title, edition, series, uri_base, concept_count FROM registers WHERE series = ? ORDER BY edition").bind(series).all()
    : await env.DB.prepare("SELECT id, title, edition, series, uri_base, concept_count FROM registers ORDER BY series, edition").all();
  const bySeries: Record<string, unknown[]> = {};
  for (const r of rows.results as Record<string, unknown>[]) {
    const k = String(r.series ?? r.id);
    (bySeries[k] ??= []).push(r);
  }
  return json({ series: bySeries });
}

async function sourcesFor(req: Request, env: Env, url: URL): Promise<Response> {
  const urn = decodeURIComponent(url.pathname.split("/").slice(3).join("/"));
  const register = url.searchParams.get("register");
  const rows = await env.DB.prepare(
    `SELECT register, urn, record FROM sources WHERE urn = ? ${register ? "AND register = ?" : ""}`,
  ).bind(...(register ? [urn, register] : [urn])).all();
  if (rows.results.length === 0) return problem(404, "unknown_source", "No bibliography record for that URN", urn);
  return json({ urn, records: (rows.results as { register: string; record: string }[]).map((r) => ({ register: r.register, record: JSON.parse(r.record) })) });
}

async function exportsFor(req: Request, env: Env, url: URL): Promise<Response> {
  const parts = url.pathname.split("/");
  const register = parts[3];
  const format = parts[5];
  const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
  if (!build) return problem(503, "not_ingested", "No build ingested yet");
  const names: Record<string, string> = { jsonld: `${register}.jsonld`, turtle: `${register}.ttl`, csv: `${register}.csv`, gcr: `${register}.gcr` };
  const name = names[format];
  if (!name) return problem(404, "unknown_format", "Supported: jsonld, turtle, csv, gcr");
  const obj = await env.ARTIFACTS.get(`builds/${build.value}/${register}/${name}`);
  if (!obj) return problem(404, "not_found", "Export not present in this build");
  const types: Record<string, string> = { jsonld: "application/ld+json", turtle: "text/turtle", csv: "text/csv", gcr: "application/zip" };
  return new Response(obj.body, { headers: { "content-type": types[format], "content-disposition": `attachment; filename="${name}"` } });
}

async function iriRoute(req: Request, env: Env, url: URL): Promise<Response> {
  const [, , register, , uuid] = url.pathname.split("/");
  const format = pickFormat(req.headers.get("accept"));
  const row = await env.DB.prepare("SELECT uri_base FROM registers WHERE id = ?").bind(register).first() as { uri_base: string } | null;
  if (!row) return problem(404, "unknown_register", "Unknown register", register);
  if (format === "json") {
    return concept(new Request(`https://local/v1/concepts/${uuid}?register=${register}`, { headers: req.headers }), env, new URL(`https://local/v1/concepts/${uuid}?register=${register}`));
  }
  const ext = ARTIFACT_EXT[format] ?? ".jsonld";
  return new Response(null, { status: 303, headers: { location: `${row.uri_base}/data/${register}/concepts/${uuid}${ext}` } });
}

export const routes: Route[] = [
  ["GET", /^\/$/, homePage],
  ["GET", /^\/healthz$/, () => json({ ok: true })],
  ["GET", /^\/changelog$/, changelogEndpoint],
  ["GET", /^\/\.well-known\/oauth-protected-resource$/, protectedResourceMetadataEndpoint],
  ["GET", /^\/\.well-known\/oauth-protected-resource\/mcp$/, protectedResourceMetadataEndpoint],
  ["GET", /^\/sparql$/, sparqlEndpoint],
  ["POST", /^\/sparql$/, sparqlEndpoint],
  ["POST", /^\/mcp$/, mcpEndpoint],
  ["GET", /^\/dcat$/, dcatEndpoint],
  ["GET", /^\/prov$/, provEndpoint],
  ["GET", /^\/ontologies$/, ontologiesIndex],
  ["GET", /^\/conformance$/, conformanceEndpoint],
  ["GET", /^\/profile$/, profile],
  ["GET", /^\/admin\/embed$/, adminEmbed],
  ["POST", /^\/admin\/upload$/, adminUpload],
  ["POST", /^\/admin\/events$/, adminProductEvent],
  ["GET", /^\/ontologies\/[^/]+$/, ontologyDoc],
  ["GET", /^\/llms\.txt$/, llmsTxt],
  ["GET", /^\/llms-full\.txt$/, llmsFullTxt],
  ["GET", /^\/openapi\.json$/, openapiEndpoint],
  ["GET", /^\/docs$/, docsEndpoint],
  ["GET", /^\/v1\/registers$/, registers],
  ["GET", /^\/v1\/registers\/[^/]+$/, registerOne],
  ["GET", /^\/v1\/registers\/[^/]+\/workflow$/, workflowEndpoint],
  ["PUT", /^\/v1\/registers\/[^/]+\/workflow$/, workflowEndpoint],
  ["GET", /^\/v1\/registers\/[^/]+\/feed$/, registerFeedEndpoint],
  ["POST", /^\/v1\/proposals$/, createProposal],
  ["GET", /^\/v1\/proposals$/, listProposals],
  ["GET", /^\/v1\/proposals\/[^/]+$/, getProposal],
  ["POST", /^\/v1\/proposals\/[^/]+\/[^/]+$/, transitionProposal],
  ["POST", /^\/v1\/sweep$/, sweepEndpoint],
  ["GET", /^\/v1\/item-classes$/, itemClassesEndpoint],
  ["GET", /^\/v1\/items$/, itemsEndpoint],
  ["GET", /^\/v1\/registers\/[^/]+\/concepts$/, concepts],
  ["GET", /^\/v1\/registers\/[^/]+\/exports\/[a-z]+$/, exportsFor],
  ["GET", /^\/v1\/concepts\/[^/]+$/, concept],
  ["GET", /^\/v1\/concepts\/[^/]+\/relations$/, relationsFor],
  ["GET", /^\/v1\/concepts\/[^/]+\/lineage$/, lineageFor],
  ["GET", /^\/v1\/search\/all$/, searchAllEndpoint],
  ["GET", /^\/v1\/search$/, search],
  ["GET", /^\/v1\/alignment\/candidates$/, alignmentCandidatesEndpoint],
  ["GET", /^\/v1\/suggest$/, suggest],
  ["GET", /^\/v1\/ask$/, askEndpoint],
  ["GET", /^\/v1\/keys$/, keysEndpoint],
  ["GET", /^\/v1\/entities$/, listEntities],
  ["GET", /^\/v1\/entities\/[^/]+$/, getEntity],
  ["POST", /^\/v1\/registers\/[^/]+\/credentials\/entry$/, issueEntryCredential],
  ["POST", /^\/v1\/registers\/[^/]+\/credentials\/entity$/, issueEntityCredential],
  ["POST", /^\/v1\/registers\/[^/]+\/attestations$/, recordAttestation],
  ["POST", /^\/v1\/registers\/[^/]+\/verify$/, verifyItem],
  ["GET", /^\/v1\/editions$/, editions],
  ["GET", /^\/v1\/sources\/.+$/, sourcesFor],
  ["GET", /^\/id\/[^/]+\/concept\/[^/]+$/, iriRoute],
  ["POST", /^\/hooks\/cloudflare-issues$/, (req, env) => cloudflareIssuesWebhook(req, env)],
];

export function dispatch(req: Request, env: Env, url: URL): Promise<Response> {
  const method = req.method === "HEAD" ? "GET" : req.method;
  const route = routes.find(([m, re]) => m === method && re.test(url.pathname));
  if (!route) {
    if (API_PATH.test(url.pathname)) return Promise.resolve(problem(404, "not_found", "No such route"));
    return staticSite(req, env, url);
  }
  return Promise.resolve(route[2](req, env, url)).then((res) => withConditional(res, req));
}
