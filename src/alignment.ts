// Semantic cross-register alignment candidates (#244) — the server-side
// companion of glossarist-ruby#325 slice 1's alignment finder
// (Glossarist::Alignment::CandidateFinder). For a bounded sample of concepts
// in register a, a semantic (Vectorize) search runs against the target
// register b and the result is merged with the label-match arm (the same
// designation normalization as the Ruby LabelNormalizer: NFKC, case,
// punctuation and whitespace folded; parenthetical qualifiers folded at
// score 0.9). A label match outranks a vector-only match. Candidates carry
// the Ruby finder's fields plus `score` (Ruby's label score 1.0/0.9 for
// label matches, the Vectorize cosine similarity for vector-only matches),
// `source` ("label" | "vector" | "both"), the paste-ready related entries
// and the ready POST /v1/proposals payloads (src/alignment-proposal.ts).
//
// Read-only and bounded: at most ALIGNMENT_SAMPLE_CAP source concepts per
// request (cursor = source offset), ALIGNMENT_VECTOR_TOP_K vector matches
// per sampled concept, `limit` caps the returned candidates, the target
// label scan is capped (ALIGNMENT_LABEL_SCAN_CAP), and a daily budget
// (meta alignment_daily, ALIGNMENT_DAILY_BUDGET) rate-limits the route like
// /v1/ask. Nothing is written anywhere except the D1 budget counter — an
// accepted candidate becomes a `related` entry only through POST /v1/proposals.
import type { Env } from "./types.js";
import { json, problem } from "./http.js";
import { embedQueries } from "./semantic.js";
import { embeddingText, plainDefinition } from "./definition-text.js";
import { alignmentProposal, type AlignmentProposalPayload } from "./alignment-proposal.js";

export const ALIGNMENT_SAMPLE_CAP = 25;
export const ALIGNMENT_DEFAULT_LIMIT = 20;
export const ALIGNMENT_MAX_LIMIT = 50;
export const ALIGNMENT_VECTOR_TOP_K = 5;
export const ALIGNMENT_LABEL_SCAN_CAP = 10_000;
export const ALIGNMENT_TARGET_DEF_CAP = 500;
export const EXACT_MATCH_THRESHOLD = 0.6;
export const FULL_MATCH_SCORE = 1.0;
export const FOLDED_MATCH_SCORE = 0.9;
// Approximate (per-isolate race), the same mechanism /v1/ask uses: reset
// daily, counted in D1 meta, ALIGNMENT_DAILY_BUDGET overridable.
export const ALIGNMENT_DAILY_BUDGET = Number(process.env.ALIGNMENT_DAILY_BUDGET ?? 300);
const BUDGET_KEY = "alignment_daily";
const IN_CHUNK = 50;

// ---------------------------------------------------------------------------
// Designation normalization — the TypeScript port of the Ruby
// Alignment::LabelNormalizer (NFKC, lowercase, punctuation → space, collapse
// whitespace; `fold` additionally drops parenthetical qualifiers with a
// linear scan, never a regex).
// ---------------------------------------------------------------------------

export function normalizeLabel(term: string | null | undefined): string {
  if (term === null || term === undefined) return "";
  return String(term)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function stripParentheticals(text: string): string {
  let depth = 0;
  let out = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") { if (depth > 0) depth--; }
    else if (depth === 0) out += ch;
  }
  return out;
}

export function foldLabel(term: string | null | undefined): string {
  if (term === null || term === undefined) return "";
  return normalizeLabel(stripParentheticals(String(term)));
}

/** Variant keys for a designation, most specific first; empty strings dropped. */
export function labelVariants(term: string | null | undefined): string[] {
  const variants = [normalizeLabel(term), foldLabel(term)].filter((v) => v !== "");
  return [...new Set(variants)];
}

export function definitionTokens(text: string | null | undefined): string[] {
  const normalized = normalizeLabel(plainDefinition(text));
  if (!normalized) return [];
  return [...new Set(normalized.split(" "))];
}

/** Token Jaccard over two definitions (`definition_similarity`, 0..1). */
export function definitionSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const tokensA = definitionTokens(a);
  const tokensB = definitionTokens(b);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const token of setA) if (setB.has(token)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

// ---------------------------------------------------------------------------
// Report shapes — the Ruby finder's field names (snake_case), plus `source`,
// the related entries and the proposal payloads.
// ---------------------------------------------------------------------------

export type AlignmentSource = "label" | "vector" | "both";
export type AlignmentMatchType = "exact_match" | "close_match";

export interface AlignmentRelatedEntry {
  type: AlignmentMatchType;
  content: Record<string, string>;
  ref: { source: string; id: string };
}

export interface AlignmentCandidateFields {
  concept_a_uuid: string;
  concept_a_id: string | null;
  concept_b_uuid: string;
  concept_b_id: string | null;
  language: string;
  term: string;
  term_a: string;
  term_b: string;
  score: number;
  definition_similarity: number;
  suggested_type: AlignmentMatchType;
  ambiguous: boolean;
  source: AlignmentSource;
}

export interface AlignmentCandidate extends AlignmentCandidateFields {
  /** Paste-ready related entry FOR concept A, pointing at B (references the target register). */
  related_entry_a: AlignmentRelatedEntry;
  /** Paste-ready related entry FOR concept B, pointing at A (references the source register). */
  related_entry_b: AlignmentRelatedEntry;
  /** Ready POST /v1/proposals body adding the related entry to concept A —
   *  present only when the concept's served wire document was found. */
  proposal_a?: AlignmentProposalPayload;
  /** Ready POST /v1/proposals body adding the related entry to concept B —
   *  present only when the concept's served wire document was found. */
  proposal_b?: AlignmentProposalPayload;
}

export interface AlignmentReport {
  register: string;
  target: string;
  languages: string[];
  concept_count_a: number;
  concept_count_b: number;
  candidates: AlignmentCandidate[];
  next_cursor: string | null;
  sampled: number;
  limit: number;
  /** Hard cap on source concepts sampled per request. */
  sample_cap: number;
  /** Candidates found for this sample before the `limit` slice. */
  candidates_total: number;
  /** Honest notes: capped candidate list, capped label scan, capped definition lookup. */
  notes: string[];
}

export interface AlignmentParams {
  register: string;
  target: string;
  lang?: string | null;
  limit?: number | string | null;
  cursor?: number | string | null;
  minScore?: number | string | null;
}

export type AlignmentOutcome =
  | { kind: "report"; report: AlignmentReport }
  | { kind: "error"; status: number; code: string; title: string; detail?: string };

// ---------------------------------------------------------------------------
// Small D1 helpers
// ---------------------------------------------------------------------------

type ConceptRow = { uuid: string; identifier: string | null };
type DesignationRow = { uuid: string; lang: string; designation: string | null; identifier?: string | null };
type DefinitionRow = { uuid: string; lang: string; definition: string | null };
type VectorMatch = { id: string; score: number; metadata?: Record<string, unknown> };

function chunks<T>(items: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function fetchDesignations(env: Env, register: string, uuids: string[], lang?: string): Promise<DesignationRow[]> {
  const out: DesignationRow[] = [];
  for (const part of chunks(uuids)) {
    const rows = await env.DB.prepare(
      `SELECT uuid, lang, designation FROM designations
        WHERE register = ? AND uuid IN (${part.map(() => "?").join(",")}) ${lang ? "AND lang = ?" : ""}
        ORDER BY uuid, lang`,
    ).bind(register, ...part, ...(lang ? [lang] : [])).all() as { results?: DesignationRow[] };
    out.push(...(rows.results ?? []));
  }
  return out;
}

async function fetchDefinitions(env: Env, register: string, uuids: string[], lang?: string): Promise<DefinitionRow[]> {
  const out: DefinitionRow[] = [];
  for (const part of chunks(uuids)) {
    const rows = await env.DB.prepare(
      `SELECT uuid, lang, definition FROM definitions
        WHERE register = ? AND uuid IN (${part.map(() => "?").join(",")})
          AND definition IS NOT NULL AND definition != '' ${lang ? "AND lang = ?" : ""}
        ORDER BY uuid, lang`,
    ).bind(register, ...part, ...(lang ? [lang] : [])).all() as { results?: DefinitionRow[] };
    out.push(...(rows.results ?? []));
  }
  return out;
}

async function takeAlignmentBudget(env: Env): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(BUDGET_KEY).first() as { value: string } | null;
  let used = 0;
  try {
    const parsed = JSON.parse(row?.value ?? "{}") as { day?: string; n?: number };
    if (parsed.day === today) used = parsed.n ?? 0;
  } catch { /* fresh day */ }
  if (used >= ALIGNMENT_DAILY_BUDGET) return false;
  await env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)").bind(BUDGET_KEY, JSON.stringify({ day: today, n: used + 1 })).run();
  return true;
}

// ---------------------------------------------------------------------------
// Label index — { lang → { variant key → entries } }, the Ruby finder's
// index shape (one entry per concept per key, first designation wins).
// ---------------------------------------------------------------------------

interface LabelEntry {
  uuid: string;
  identifier: string | null;
  term: string;
  lang: string;
  level: number;
}

type LabelIndex = Map<string, Map<string, LabelEntry[]>>;

function addToIndex(index: LabelIndex, row: { uuid: string; identifier: string | null; lang: string; designation: string }): void {
  const variants = labelVariants(row.designation);
  variants.forEach((key, level) => {
    let byKey = index.get(row.lang);
    if (!byKey) index.set(row.lang, (byKey = new Map()));
    let entries = byKey.get(key);
    if (!entries) byKey.set(key, (entries = []));
    if (entries.some((e) => e.uuid === row.uuid)) return;
    entries.push({ uuid: row.uuid, identifier: row.identifier, term: row.designation, lang: row.lang, level });
  });
}

/** Distinct concepts carrying the label's variants in `lang` (homonym count). */
function labelConceptCount(index: LabelIndex, lang: string, term: string): number {
  const byKey = index.get(lang);
  if (!byKey) return 0;
  const seen = new Set<string>();
  for (const key of labelVariants(term)) {
    for (const entry of byKey.get(key) ?? []) seen.add(entry.uuid);
  }
  return seen.size;
}

// ---------------------------------------------------------------------------
// The core: bounded sample → vector arm + label arm → merged, sorted report.
// ---------------------------------------------------------------------------

function parseLimit(raw: AlignmentParams["limit"]): number | null {
  if (raw === undefined || raw === null || raw === "") return ALIGNMENT_DEFAULT_LIMIT;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(Math.trunc(n), 1), ALIGNMENT_MAX_LIMIT);
}

function parseCursor(raw: AlignmentParams["cursor"]): number | null {
  if (raw === undefined || raw === null || raw === "") return 0;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  return Number(text);
}

function parseMinScore(raw: AlignmentParams["minScore"]): number | null {
  if (raw === undefined || raw === null || raw === "") return 0;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

function parseLang(raw: AlignmentParams["lang"]): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

interface DraftCandidate {
  candidate: AlignmentCandidateFields;
  /** Languages the two designations are written in (term_a / term_b). */
  termLangA: string;
  termLangB: string;
}

export function compareAlignmentCandidates(a: AlignmentCandidateFields, b: AlignmentCandidateFields): number {
  // A label match (label | both) outranks a vector-only match; within each
  // arm the stronger score first, then the Ruby finder's deterministic
  // language → term → concept-a → concept-b order.
  const rank = (c: AlignmentCandidateFields) => (c.source === "vector" ? 1 : 0);
  const arm = rank(a) - rank(b);
  if (arm !== 0) return arm;
  if (a.score !== b.score) return b.score - a.score;
  for (const field of ["language", "term", "concept_a_uuid", "concept_b_uuid"] as const) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  return 0;
}

/**
 * The concept's served wire document (`gl:` JSON-LD) from the build's site
 * tree: `builds/<build_id>/site/<mount>/data/<register>/concepts/<uuid>.json`
 * — the same document the editor loads (`data/<register>/concepts/<uuid>.json`).
 * Tries every declared mount (SITE_MOUNTS, else BROWSER_MOUNT); returns null
 * when the artifact is absent (the caller then omits the proposal payload —
 * a minimal seed would render a lossy concept file, #256).
 */
async function conceptWireFor(env: Env, register: string, uuid: string): Promise<Record<string, unknown> | null> {
  if (!env.ARTIFACTS) return null;
  try {
    const build = await env.DB.prepare("SELECT value FROM meta WHERE key = 'build_id'").first() as { value: string } | null;
    const buildId = build?.value;
    if (!buildId) return null;
    const mounts = (env.SITE_MOUNTS ?? env.BROWSER_MOUNT ?? "vocab")
      .split(",").map((s) => s.trim()).filter(Boolean);
    for (const mount of mounts) {
      const key = `builds/${buildId}/site/${mount}/data/${register}/concepts/${encodeURIComponent(uuid)}.json`;
      const obj = await env.ARTIFACTS.get(key);
      if (!obj) continue;
      const doc = await obj.json();
      if (doc && typeof doc === "object" && !Array.isArray(doc)) return doc as Record<string, unknown>;
    }
  } catch { /* wire unavailable — the candidate omits its proposal payload */ }
  return null;
}

export async function alignmentCandidates(env: Env, params: AlignmentParams): Promise<AlignmentOutcome> {
  const register = String(params.register ?? "").trim();
  const target = String(params.target ?? "").trim();
  if (!register) {
    return { kind: "error", status: 400, code: "register_required", title: "The register query parameter is required" };
  }
  if (!target) {
    return {
      kind: "error", status: 400, code: "target_required",
      title: "The target query parameter is required",
      detail: "the target register id (b) the sampled concepts of register (a) are aligned against",
    };
  }
  const limit = parseLimit(params.limit);
  if (limit === null) {
    return { kind: "error", status: 400, code: "invalid_limit", title: "The limit query parameter must be a positive number", detail: `hard maximum ${ALIGNMENT_MAX_LIMIT}` };
  }
  const cursor = parseCursor(params.cursor);
  if (cursor === null) {
    return { kind: "error", status: 400, code: "invalid_cursor", title: "The cursor query parameter must be a non-negative integer offset (from next_cursor)" };
  }
  const minScore = parseMinScore(params.minScore);
  if (minScore === null) {
    return { kind: "error", status: 400, code: "invalid_min_score", title: "The min_score query parameter must be a number" };
  }
  const lang = parseLang(params.lang);

  const registerRow = await env.DB.prepare("SELECT id FROM registers WHERE id = ?").bind(register).first() as { id: string } | null;
  if (!registerRow) return { kind: "error", status: 404, code: "unknown_register", title: "Unknown register", detail: register };
  const targetRow = await env.DB.prepare("SELECT id FROM registers WHERE id = ?").bind(target).first() as { id: string } | null;
  if (!targetRow) return { kind: "error", status: 404, code: "unknown_register", title: "Unknown register", detail: target };

  if (!(await takeAlignmentBudget(env))) {
    return {
      kind: "error", status: 429, code: "alignment_budget",
      title: "The daily alignment budget is used up",
      detail: `ALIGNMENT_DAILY_BUDGET=${ALIGNMENT_DAILY_BUDGET} requests per day; the counter resets daily`,
    };
  }

  const [countA, countB] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM concepts WHERE register = ?").bind(register).first() as Promise<{ n: number } | null>,
    env.DB.prepare("SELECT COUNT(*) AS n FROM concepts WHERE register = ?").bind(target).first() as Promise<{ n: number } | null>,
  ]);

  // The bounded, deterministic source sample: natural-id order, cursor =
  // source offset (the number of source concepts already sampled).
  const sampleRows = await env.DB.prepare(
    "SELECT uuid, identifier FROM concepts WHERE register = ? ORDER BY uuid_sort, uuid LIMIT ? OFFSET ?",
  ).bind(register, ALIGNMENT_SAMPLE_CAP + 1, cursor).all() as { results?: ConceptRow[] };
  const allSample = sampleRows.results ?? [];
  const hasMore = allSample.length > ALIGNMENT_SAMPLE_CAP;
  const sample = hasMore ? allSample.slice(0, ALIGNMENT_SAMPLE_CAP) : allSample;
  const sampled = sample.length;
  const nextCursor = hasMore ? String(cursor + sampled) : null;

  const notes: string[] = [];
  const drafts = new Map<string, DraftCandidate>();
  const draftKey = (aUuid: string, bUuid: string, language: string) => JSON.stringify([aUuid, bUuid, language]);

  if (sampled > 0) {
    const sourceUuids = sample.map((r) => r.uuid);
    const identifierOf = new Map(sample.map((r) => [r.uuid, r.identifier ?? null]));

    const [sourceDesigRows, sourceDefRows] = await Promise.all([
      fetchDesignations(env, register, sourceUuids, lang),
      fetchDefinitions(env, register, sourceUuids, lang),
    ]);

    // { uuid → { lang → designation / definition } }
    const desigA = new Map<string, Map<string, string>>();
    for (const row of sourceDesigRows) {
      if (!row.designation) continue;
      let byLang = desigA.get(row.uuid);
      if (!byLang) desigA.set(row.uuid, (byLang = new Map()));
      byLang.set(row.lang, row.designation);
    }
    const defA = new Map<string, Map<string, string>>();
    for (const row of sourceDefRows) {
      if (!row.definition) continue;
      let byLang = defA.get(row.uuid);
      if (!byLang) defA.set(row.uuid, (byLang = new Map()));
      byLang.set(row.lang, row.definition);
    }
    const defTokenCache = new Map<string, string[]>();
    // Scope is the register: the same (uuid, lang) exists in both registers
    // (clause ids like "1.1" collide across editions).
    const tokensFor = (scope: string, defs: Map<string, Map<string, string>>, uuid: string, language: string): string[] => {
      const key = JSON.stringify([scope, uuid, language]);
      const cached = defTokenCache.get(key);
      if (cached) return cached;
      const tokens = definitionTokens(defs.get(uuid)?.get(language));
      defTokenCache.set(key, tokens);
      return tokens;
    };
    const jaccardOfTokens = (a: string[], b: string[]): number => {
      if (a.length === 0 || b.length === 0) return 0;
      const setA = new Set(a);
      const setB = new Set(b);
      let intersection = 0;
      for (const token of setA) if (setB.has(token)) intersection++;
      const union = setA.size + setB.size - intersection;
      return union === 0 ? 0 : intersection / union;
    };

    // Source label index (the Ruby finder's index over the bounded sample).
    const indexA: LabelIndex = new Map();
    for (const row of sourceDesigRows) {
      if (!row.designation) continue;
      addToIndex(indexA, { uuid: row.uuid, identifier: identifierOf.get(row.uuid) ?? null, lang: row.lang, designation: row.designation });
    }

    // --- Vector arm -------------------------------------------------------
    // One query text per sampled concept: designation + definition in `lang`
    // when given, else eng, else the concept's first language.
    const queryPlans: { uuid: string; language: string; term: string; text: string }[] = [];
    for (const row of sample) {
      const byLang = desigA.get(row.uuid);
      if (!byLang || byLang.size === 0) continue;
      const available = [...byLang.keys()].sort();
      const language = lang && byLang.has(lang) ? lang : byLang.has("eng") ? "eng" : available[0]!;
      const term = byLang.get(language)!;
      const definition = defA.get(row.uuid)?.get(language) ?? defA.get(row.uuid)?.get("eng") ?? [...(defA.get(row.uuid)?.values() ?? [])][0];
      queryPlans.push({ uuid: row.uuid, language, term, text: embeddingText(term, definition) });
    }

    interface VectorHit {
      aUuid: string;
      aLang: string;
      aTerm: string;
      bUuid: string;
      bId: string | null;
      bLang: string;
      bTerm: string;
      score: number;
    }
    const vectorHits: VectorHit[] = [];
    if (queryPlans.length > 0) {
      const vectors = await embedQueries(env, queryPlans.map((p) => p.text));
      const perPlan = await Promise.all(queryPlans.map(async (plan, i) => {
        const queried = await env.VECTORIZE.query(vectors[i]!, {
          topK: ALIGNMENT_VECTOR_TOP_K,
          returnMetadata: "all",
          ...(lang ? { namespace: lang } : {}),
          filter: { register: target },
        });
        const hits: VectorHit[] = [];
        for (const match of (queried.matches ?? []) as VectorMatch[]) {
          const md = match.metadata ?? {};
          if (md.register !== target) continue; // the filter scopes the index; never trust it blindly
          const bUuid = typeof md.uuid === "string" ? md.uuid : "";
          const bTerm = typeof md.designation === "string" ? md.designation : "";
          if (!bUuid || !bTerm) continue;
          const bLang = typeof md.lang === "string" && md.lang !== "" ? md.lang : plan.language;
          hits.push({
            aUuid: plan.uuid,
            aLang: plan.language,
            aTerm: plan.term,
            bUuid,
            bId: typeof md.identifier === "string" && md.identifier !== "" ? md.identifier : null,
            bLang,
            bTerm,
            score: Number(match.score),
          });
        }
        return hits;
      }));
      for (const hits of perPlan) vectorHits.push(...hits);
    }

    // --- Label arm: bounded scan of the target register's designations ----
    const sourceLangs = [...new Set(sourceDesigRows.map((r) => r.lang))].sort();
    const scanLangs = lang ? [lang] : sourceLangs;
    const indexB: LabelIndex = new Map();
    let labelScanTruncated = false;
    if (scanLangs.length > 0) {
      const rows = await env.DB.prepare(
        `SELECT d.uuid AS uuid, d.lang AS lang, d.designation AS designation, c.identifier AS identifier
           FROM designations d
           LEFT JOIN concepts c ON c.register = d.register AND c.uuid = d.uuid
          WHERE d.register = ? AND d.designation IS NOT NULL AND d.designation != ''
            AND d.lang IN (${scanLangs.map(() => "?").join(",")})
          ORDER BY d.lang, d.designation, d.uuid LIMIT ?`,
      ).bind(target, ...scanLangs, ALIGNMENT_LABEL_SCAN_CAP + 1).all() as { results?: DesignationRow[] };
      const scanned = rows.results ?? [];
      labelScanTruncated = scanned.length > ALIGNMENT_LABEL_SCAN_CAP;
      const kept = labelScanTruncated ? scanned.slice(0, ALIGNMENT_LABEL_SCAN_CAP) : scanned;
      for (const row of kept) {
        if (!row.designation) continue;
        addToIndex(indexB, { uuid: row.uuid, identifier: row.identifier ?? null, lang: row.lang, designation: row.designation });
      }
    }
    if (labelScanTruncated) {
      notes.push(`target label scan capped at ${ALIGNMENT_LABEL_SCAN_CAP} designations — label matches beyond the cap are not included`);
    }

    // --- Target definitions (shared by both arms) -------------------------
    const labelMatchedTargetUuids = new Set<string>();
    const sharedLabels: { language: string; key: string; entriesA: LabelEntry[]; entriesB: LabelEntry[] }[] = [];
    for (const [language, keysA] of indexA) {
      const keysB = indexB.get(language);
      if (!keysB) continue;
      for (const [key, entriesA] of keysA) {
        const entriesB = keysB.get(key);
        if (!entriesB || entriesB.length === 0) continue;
        sharedLabels.push({ language, key, entriesA, entriesB });
        for (const entry of entriesB) labelMatchedTargetUuids.add(entry.uuid);
      }
    }
    const targetUuids = [...new Set([...labelMatchedTargetUuids, ...vectorHits.map((h) => h.bUuid)])];
    let targetDefCapHit = false;
    const keptTargetUuids = targetUuids.slice(0, ALIGNMENT_TARGET_DEF_CAP);
    if (targetUuids.length > keptTargetUuids.length) targetDefCapHit = true;
    const defB = new Map<string, Map<string, string>>();
    if (keptTargetUuids.length > 0) {
      const targetDefRows = await fetchDefinitions(env, target, keptTargetUuids);
      for (const row of targetDefRows) {
        if (!row.definition) continue;
        let byLang = defB.get(row.uuid);
        if (!byLang) defB.set(row.uuid, (byLang = new Map()));
        byLang.set(row.lang, row.definition);
      }
    }
    if (targetDefCapHit) {
      notes.push(`target definition lookup capped at ${ALIGNMENT_TARGET_DEF_CAP} concepts — definition_similarity is 0 where a definition was not read`);
    }

    // Label candidates (merged per concept pair + language, the stronger key wins).
    for (const { language, key, entriesA, entriesB } of sharedLabels) {
      for (const entryA of entriesA) {
        for (const entryB of entriesB) {
          if (register === target && entryA.uuid === entryB.uuid) continue;
          const similarity = round4(jaccardOfTokens(tokensFor(register, defA, entryA.uuid, language), tokensFor(target, defB, entryB.uuid, language)));
          const score = Math.max(entryA.level, entryB.level) === 0 ? FULL_MATCH_SCORE : FOLDED_MATCH_SCORE;
          const draft: DraftCandidate = {
            candidate: {
              concept_a_uuid: entryA.uuid,
              concept_a_id: entryA.identifier,
              concept_b_uuid: entryB.uuid,
              concept_b_id: entryB.identifier,
              language,
              term: key,
              term_a: entryA.term,
              term_b: entryB.term,
              score,
              definition_similarity: similarity,
              suggested_type: similarity >= EXACT_MATCH_THRESHOLD ? "exact_match" : "close_match",
              ambiguous: entriesA.length > 1 || entriesB.length > 1,
              source: "label",
            },
            termLangA: language,
            termLangB: language,
          };
          const k = draftKey(entryA.uuid, entryB.uuid, language);
          const existing = drafts.get(k);
          if (!existing || (existing.candidate.score < score)) drafts.set(k, draft);
        }
      }
    }

    // Vector candidates (merged into the label arm on the same pair + language).
    for (const hit of vectorHits) {
      if (register === target && hit.aUuid === hit.bUuid) continue;
      const score = round4(hit.score);
      const k = draftKey(hit.aUuid, hit.bUuid, hit.bLang);
      const existing = drafts.get(k);
      if (existing && existing.candidate.source !== "vector") {
        existing.candidate.source = "both";
        continue;
      }
      const sourceLangsFor = desigA.get(hit.aUuid);
      const termA = sourceLangsFor?.get(hit.bLang) ?? hit.aTerm;
      const termLangA = sourceLangsFor?.has(hit.bLang) ? hit.bLang : hit.aLang;
      // Definition similarity compares the definitions in a shared language
      // (the pair's language first, then eng); none → 0 (honest, not guessed).
      const candidatesLang = [...new Set([hit.bLang, termLangA, "eng"])];
      let similarity = 0;
      for (const defLang of candidatesLang) {
        const tokensA = tokensFor(register, defA, hit.aUuid, defLang);
        const tokensB = tokensFor(target, defB, hit.bUuid, defLang);
        if (tokensA.length > 0 && tokensB.length > 0) {
          similarity = round4(jaccardOfTokens(tokensA, tokensB));
          break;
        }
      }
      const ambiguous = labelConceptCount(indexA, termLangA, termA) > 1 || labelConceptCount(indexB, hit.bLang, hit.bTerm) > 1;
      const draft: DraftCandidate = {
        candidate: {
          concept_a_uuid: hit.aUuid,
          concept_a_id: identifierOf.get(hit.aUuid) ?? null,
          concept_b_uuid: hit.bUuid,
          concept_b_id: hit.bId,
          language: hit.bLang,
          term: normalizeLabel(termA) || normalizeLabel(hit.bTerm),
          term_a: termA,
          term_b: hit.bTerm,
          score,
          definition_similarity: similarity,
          suggested_type: similarity >= EXACT_MATCH_THRESHOLD ? "exact_match" : "close_match",
          ambiguous,
          source: "vector",
        },
        termLangA,
        termLangB: hit.bLang,
      };
      if (existing && existing.candidate.source === "vector" && existing.candidate.score >= score) continue;
      drafts.set(k, draft);
    }
  }

  // min_score filter, deterministic order, `limit` slice.
  const filtered = [...drafts.values()].filter((d) => d.candidate.score >= minScore);
  filtered.sort((x, y) => compareAlignmentCandidates(x.candidate, y.candidate));
  const total = filtered.length;
  const page = filtered.slice(0, limit);
  if (total > page.length) {
    notes.push(`${total - page.length} candidate(s) beyond limit=${limit} for this sample were not returned; page through with cursor`);
  }

  const candidates: AlignmentCandidate[] = [];
  let missingWire = 0;
  for (const { candidate, termLangA, termLangB } of page) {
    const entry: AlignmentCandidate = {
      ...candidate,
      related_entry_a: {
        type: candidate.suggested_type,
        content: { [termLangB]: candidate.term_b },
        ref: { source: target, id: candidate.concept_b_uuid },
      },
      related_entry_b: {
        type: candidate.suggested_type,
        content: { [termLangA]: candidate.term_a },
        ref: { source: register, id: candidate.concept_a_uuid },
      },
    };
    // The proposal payload starts from the concept's served wire document
    // (#256) — without it the payload would be a lossy seed, so it is omitted.
    const wireA = await conceptWireFor(env, register, candidate.concept_a_uuid);
    const wireB = await conceptWireFor(env, target, candidate.concept_b_uuid);
    if (wireA) entry.proposal_a = alignmentProposal(candidate, "a", { register, target }, { a: termLangA, b: termLangB }, wireA);
    else missingWire++;
    if (wireB) entry.proposal_b = alignmentProposal(candidate, "b", { register, target }, { a: termLangA, b: termLangB }, wireB);
    else missingWire++;
    candidates.push(entry);
  }
  if (missingWire > 0) {
    notes.push(`${missingWire} proposal payload(s) omitted: the concept's served wire document was not found in the build`);
  }

  const report: AlignmentReport = {
    register,
    target,
    languages: [...new Set(candidates.map((c) => c.language))].sort(),
    concept_count_a: Number(countA?.n ?? 0),
    concept_count_b: Number(countB?.n ?? 0),
    candidates,
    next_cursor: nextCursor,
    sampled,
    limit,
    sample_cap: ALIGNMENT_SAMPLE_CAP,
    candidates_total: total,
    notes,
  };
  return { kind: "report", report };
}

// ---------------------------------------------------------------------------
// GET /v1/alignment/candidates — sampled, paginated, rate-limited.
// ---------------------------------------------------------------------------

export async function alignmentCandidatesEndpoint(_req: Request, env: Env, url: URL): Promise<Response> {
  const q = url.searchParams;
  try {
    const outcome = await alignmentCandidates(env, {
      register: q.get("register") ?? "",
      target: q.get("target") ?? "",
      lang: q.get("lang"),
      limit: q.get("limit"),
      cursor: q.get("cursor"),
      minScore: q.get("min_score"),
    });
    if (outcome.kind === "error") return problem(outcome.status, outcome.code, outcome.title, outcome.detail);
    return json(outcome.report);
  } catch (e) {
    return problem(502, "alignment_failed", "Alignment candidate search failed", String((e as Error).message).slice(0, 200));
  }
}
