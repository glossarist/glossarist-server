// Editorial workflow (issue #45, slice 2): the proposal core. Proposals wrap
// one atomic content change; publication = the merged PR (git SSOT). The
// state machine is read from the register's FERIN workflow config
// (x-glossarist.stateMachine); every transition appends an event. Gates:
// the admin token (backward compat) or an OIDC subject declared in the
// register's x-glossarist.identities for the required role — proposer for
// creation, the state's byRole for transitions (issue #45 OAuth role
// binding). The bridge runs as a defer — the GitHub bridge (slice 3) fills
// pr_url at submit time.
import { getWorkflowConfig, isPaneronStandard, type Role as WorkflowRole, type WorkflowSpec } from "./workflow.js";
import { authenticateEditorial, authorizeRole, subjectHoldsRole } from "./auth/oidc.js";
import type { EditorialCaller } from "./auth/oidc.js";
import {
  PANERON_AMENDMENT_TYPES,
  PANERON_PROPOSAL_TYPES,
  PANERON_PUBLISH_STATES,
  findPaneronTransition,
  isPaneronAmendmentType,
  isPaneronProposalType,
  paneronTransitionsFrom,
  paneronWorkflowRoles,
  type PaneronAmendmentType,
  type PaneronProposalType,
} from "./paneron.js";
import { ISO19135_ACTIONS, isIso19135Action } from "./iso19135.js";
import { problem } from "./http.js";
import { selectBridge } from "./bridge.js";
import type { BridgeFile } from "./bridge.js";
import { changesToFiles, conceptIdentityFromYaml } from "./editor/changes.js";
import type { ConceptIdentity, EditorChange } from "./editor/changes.js";
import { servedConceptWire, servedConceptYaml } from "./served-build.js";
import { emitProductEvent } from "./product-webhooks.js";
import type { Env } from "./types.js";

type Stage = { id: string; transitions: string[]; byRole?: string };
type ProposalRow = { id: string; register: string; state: string; title: string; payload: string; pr_url: string | null; pr_state: string | null; created_by: string; created_at: string; updated_at: string; published_sha: string | null };

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Accept, Authorization, Content-Type",
};

/** Paneron-standard proposals store an object payload:
 *  { changes, proposalType, amendmentType?, supersedingItemIds?,
 *    justification?, externalDiscussionURI?, registerVersion?,
 *    submittedBy?, notes: { <transition input>: <value> } }.
 *  FERIN-profile proposals keep the bare changes array. */
type PaneronPayload = {
  changes: unknown[];
  proposalType: PaneronProposalType;
  amendmentType?: PaneronAmendmentType;
  supersedingItemIds?: string[];
  justification?: string;
  externalDiscussionURI?: string;
  registerVersion?: string;
  submittedBy?: string;
  /** ISO 19135:2025 clause 09 action the proposal performs (optional). */
  action?: string;
  notes?: Record<string, string>;
};

function parseStoredPayload(raw: string | null): { changes: unknown[]; meta: PaneronPayload | null } {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    if (Array.isArray(parsed)) return { changes: parsed, meta: null };
    if (parsed && typeof parsed === "object") {
      const meta = parsed as PaneronPayload;
      return { changes: Array.isArray(meta.changes) ? meta.changes : [], meta };
    }
  } catch {
    // fall through to the empty shape
  }
  return { changes: [], meta: null };
}

async function appendEvent(env: Env, id: string, seq: number, state: string, actor: string, note?: string) {
  await env.DB.prepare(
    "INSERT INTO proposal_events(proposal_id, seq, state, actor, at, note) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(id, seq, state, actor, new Date().toISOString(), note ?? null).run();
}

async function eventsFor(env: Env, id: string) {
  const rows = await env.DB.prepare("SELECT seq, state, actor, at, note FROM proposal_events WHERE proposal_id = ? ORDER BY seq").bind(id).all();
  return rows.results;
}

/**
 * Enrich submitted editor changes from the current build's served
 * artifacts before rendering (#256):
 *   - a single-localization payload (the editor's ordinary edit shape) is
 *     merged into the concept's served wire document, so the rendered file
 *     keeps every other localization and every concept-level field
 *     (domains, sources, related, status);
 *   - the concept's storage identities (managed doc id + localization doc
 *     ids) are read from the served dataset YAML copy, so the rendered file
 *     keeps the ids the dataset file already has.
 * Without a served build (or the artifact absent) the changes pass through
 * unchanged — the pure renderer's fallbacks apply.
 */
export async function prepareChangesForRender(
  env: Env,
  register: string,
  changes: EditorChange[],
): Promise<{ changes: EditorChange[]; identities?: Record<string, ConceptIdentity> }> {
  if (!env.ARTIFACTS || !register) return { changes };
  const identities: Record<string, ConceptIdentity> = {};
  const prepared: EditorChange[] = [];
  for (const change of changes) {
    const data = change?.data;
    const wire = data !== null && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
    const uuid = String(change?.uuid ?? "").trim();
    if (change?.op !== "update" || !uuid) {
      prepared.push(change);
      continue;
    }
    let nextData = data;
    if (!("gl:localizedConcept" in wire) && typeof wire["gl:languageCode"] === "string") {
      const served = await servedConceptWire(env, register, uuid);
      if (served) {
        const lang = wire["gl:languageCode"].trim();
        const localized = served["gl:localizedConcept"];
        const members = localized !== null && typeof localized === "object" && !Array.isArray(localized)
          ? localized as Record<string, unknown>
          : {};
        nextData = { ...served, "gl:localizedConcept": { ...members, [lang]: wire } };
      }
    }
    const yaml = await servedConceptYaml(env, register, uuid);
    if (yaml) {
      const identity = conceptIdentityFromYaml(yaml);
      if (identity.id || identity.localizations) identities[uuid] = identity;
    }
    prepared.push({ ...change, data: nextData });
  }
  return { changes: prepared, identities: Object.keys(identities).length > 0 ? identities : undefined };
}

/** POST /v1/proposals — create a draft proposal (payload = atomic concept change). */
export async function createProposal(req: Request, env: Env): Promise<Response> {
  const auth = await authenticateEditorial(req, env, "Proposer identity required");
  if (!auth.ok) return auth.response;
  let body: {
    register?: string; title?: string; changes?: unknown; type?: string; amendmentType?: string;
    supersedingItemIds?: unknown; justification?: string; externalDiscussionURI?: string; registerVersion?: string; action?: string;
  };
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON"); }
  const register = String(body.register ?? "");
  const title = String(body.title ?? "").trim();
  if (!register || !title) return problem(400, "invalid_proposal", "register and title are required");
  if (!Array.isArray(body.changes) || body.changes.length === 0) return problem(400, "invalid_proposal", "changes must be a non-empty array of {op, uuid, data}");

  const config = await getWorkflowConfig(env, register);
  if (!config) return problem(409, "workflow_not_configured", "This register has no editorial workflow configured", "the registerOwner must PUT /v1/registers/" + register + "/workflow first");
  const denied = authorizeRole(auth.caller, "proposer", config, "creating a proposal requires a subject declared in x-glossarist.identities.proposer");
  if (denied) return denied;
  const actor = auth.caller.actor;

  // Paneron standard (x-glossarist.stateMachine.standard = "paneron"):
  // proposals carry a Paneron proposal type (addition | clarification |
  // amendment) and, for amendments, an amendment type.
  if (body.action !== undefined && !isIso19135Action(body.action)) {
    return problem(400, "invalid_proposal", `action must be one of the ISO 19135:2025 clause 09 actions: ${ISO19135_ACTIONS.join(", ")}`);
  }
  let storedPayload: string;
  if (isPaneronStandard(config)) {
    const type = body.type ?? "addition";
    if (!isPaneronProposalType(type)) {
      return problem(400, "invalid_proposal", `type must be one of ${PANERON_PROPOSAL_TYPES.join(", ")}`);
    }
    let amendmentType: PaneronAmendmentType | undefined;
    let supersedingItemIds: string[] | undefined;
    if (type === "amendment") {
      if (!isPaneronAmendmentType(body.amendmentType)) {
        return problem(400, "invalid_proposal", `amendmentType must be one of ${PANERON_AMENDMENT_TYPES.join(", ")} for an amendment proposal`);
      }
      amendmentType = body.amendmentType;
      if (amendmentType === "supersession") {
        const ids = Array.isArray(body.supersedingItemIds)
          ? body.supersedingItemIds.filter((x): x is string => typeof x === "string" && x.trim() !== "")
          : [];
        if (ids.length === 0) {
          return problem(400, "invalid_proposal", "a supersession amendment requires a non-empty supersedingItemIds array");
        }
        supersedingItemIds = ids;
      }
    }
    const meta: PaneronPayload = {
      changes: body.changes,
      proposalType: type,
      ...(amendmentType ? { amendmentType } : {}),
      ...(supersedingItemIds ? { supersedingItemIds } : {}),
      ...(typeof body.justification === "string" ? { justification: body.justification } : {}),
      ...(typeof body.externalDiscussionURI === "string" ? { externalDiscussionURI: body.externalDiscussionURI } : {}),
      ...(typeof body.registerVersion === "string" ? { registerVersion: body.registerVersion } : {}),
      ...(typeof body.action === "string" ? { action: body.action } : {}),
      submittedBy: actor,
      notes: {},
    };
    storedPayload = JSON.stringify(meta);
  } else {
    storedPayload = JSON.stringify(body.changes);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  let prUrl: string | null = null;
  let prState = "deferred";
  let files: BridgeFile[] | undefined;
  let rendered = "";
  try {
    const prepared = await prepareChangesForRender(env, register, body.changes as EditorChange[]);
    files = changesToFiles(prepared.changes, { identities: prepared.identities });
    rendered = `${files.length} dataset file(s) rendered for the PR`;
  } catch (e) {
    rendered = `file rendering unavailable (${String((e as Error).message).slice(0, 120)}) — the proposal carries its raw changes only`;
  }
  let note = "no PR bridge configured: submit will answer 503 until GH_TOKEN + GH_REPOS are set (owner-gated)";
  try {
    const opened = await selectBridge(env).open({ proposalId: id, register, title, changes: body.changes, files });
    prUrl = opened.prUrl;
    prState = opened.prState;
    note = `PR open (${rendered}); accept merges it into the dataset repository`;
  } catch (e) {
    note = `PR bridge unavailable (${String((e as Error).message).slice(0, 80)}) — proposal stored as draft; submit answers 503 until the bridge is configured`;
  }
  await env.DB.prepare(
    "INSERT INTO proposals(id, register, state, title, payload, pr_url, pr_state, created_by, created_at, updated_at) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, register, title, storedPayload, prUrl, prState, actor, now, now).run();
  await appendEvent(env, id, 0, "draft", actor, `proposal created with ${body.changes.length} change(s). ${note}`);

  return new Response(JSON.stringify({ id, register, state: "draft", title, pr_url: prUrl, pr_state: prState, note }), {
    status: 201,
    headers: { "content-type": "application/json", vary: "accept", ...CORS },
  });
}

/** POST /v1/proposals/{id}/{transition} — legal transitions per the register's state machine. */
export async function transitionProposal(req: Request, env: Env, url: URL): Promise<Response> {
  const auth = await authenticateEditorial(req, env, "Identity required for transitions");
  if (!auth.ok) return auth.response;
  const [, , , id, transition] = url.pathname.split("/");
  const row = await env.DB.prepare("SELECT * FROM proposals WHERE id = ?").bind(id).first() as ProposalRow | null;
  if (!row) return problem(404, "unknown_proposal", "No such proposal", id);

  const config = await getWorkflowConfig(env, row.register);
  if (!config) return problem(409, "workflow_not_configured", "Register workflow missing");
  if (isPaneronStandard(config)) return paneronTransition(req, env, row, transition, config, auth.caller);
  const stages = (config["x-glossarist"]?.stateMachine?.stages ?? []) as Stage[];
  const stage = stages.find((s) => s.id === row.state);
  if (!stage) return problem(409, "invalid_transition", `State ${row.state} has no transitions`);
  if (!stage.transitions.includes(transition)) {
    return problem(409, "invalid_transition", `Illegal transition ${row.state} → ${transition}`, `allowed from ${row.state}: ${stage.transitions.join(", ")}`);
  }
  // The role the register's config declares for transitions FROM this state
  // (FERIN: the config is the authorization source of truth — an
  // undeclared byRole leaves the gate to the admin token only).
  const denied = authorizeRole(auth.caller, (stage.byRole as WorkflowRole | undefined) ?? null, config,
    `the "${transition}" transition from state "${row.state}" requires the state's byRole subject`);
  if (denied) return denied;
  const actor = auth.caller.actor;

  // The publish transition: merging the PR is the deliberation→published
  // move. It fires when the transition targets a TERMINAL stage (no
  // outbound transitions) and the proposal carries a PR — independent of
  // stage naming (verb-named configs say "accept"; the design note says
  // "published"). A bridge-unavailable refusal leaves the proposal in its
  // current state (the publish is the transition).
  const targetStage = stages.find((s) => s.id === transition);
  const terminal = !!targetStage && Array.isArray(targetStage.transitions) && targetStage.transitions.length === 0;
  let publishedSha: string | null = null;
  if (terminal && row.pr_url) {
    try {
      const merged = await selectBridge(env).merge({ proposalId: id, register: row.register, branch: row.pr_url ?? "" });
      publishedSha = merged.sha;
    } catch (e) {
      return problem(503, "bridge_unavailable", "No PR bridge configured for this register", "the publish transition requires GH_TOKEN + GH_REPOS (owner-gated) — the proposal stays in its current state");
    }
  }
  const seqRow = await env.DB.prepare("SELECT MAX(seq) AS s FROM proposal_events WHERE proposal_id = ?").bind(id).first() as { s: number } | null;
  const seq = (seqRow?.s ?? -1) + 1;
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE proposals SET state = ?, updated_at = ?, published_sha = COALESCE(?, published_sha) WHERE id = ?").bind(transition, now, publishedSha, id).run();
  await appendEvent(env, id, seq, transition, actor, publishedSha ? `PR merged; published ${publishedSha.slice(0, 10)}` : undefined);
  await emitProductEvent(env, "proposal.state-changed", {
    proposalId: id,
    register: row.register,
    from: row.state,
    to: transition,
    at: now,
    actor,
    ...(row.pr_url ? { pullRequestUrl: row.pr_url } : {}),
  });

  return new Response(JSON.stringify({ id, state: transition, at: now }), {
    status: 200,
    headers: { "content-type": "application/json", vary: "accept", ...CORS },
  });
}

/**
 * Paneron-standard transition (src/paneron.ts): the transition name is the
 * target state; legality, role (Paneron stakeholder → workflow role) and the
 * transition's required input field are enforced; accepted /
 * accepted-on-appeal publish via the PR bridge (merge = publish).
 */
async function paneronTransition(
  req: Request, env: Env, row: ProposalRow, transition: string, config: WorkflowSpec, caller: EditorialCaller,
): Promise<Response> {
  const t = findPaneronTransition(row.state, transition);
  if (!t) {
    const allowed = paneronTransitionsFrom(row.state).map((x) => x.to);
    return problem(409, "invalid_transition", `Illegal transition ${row.state} → ${transition}`,
      allowed.length ? `allowed from ${row.state}: ${allowed.join(", ")}` : `state ${row.state} is terminal`);
  }
  let input: Record<string, unknown> = {};
  const rawBody = await req.text();
  if (rawBody) {
    try { input = JSON.parse(rawBody) as Record<string, unknown>; } catch { return problem(400, "invalid_json", "Request body must be JSON when present"); }
  }
  let inputValue: string | undefined;
  if (t.input) {
    const raw = input[t.input];
    inputValue = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
    if (t.inputRequired && !inputValue) {
      return problem(422, "input_required", `The transition to "${t.to}" requires the field "${t.input}"`,
        `the Paneron transition ${row.state} → ${t.to} requires a non-empty ${t.input}`);
    }
  }
  if (caller.via !== "admin") {
    const roles = paneronWorkflowRoles(t);
    if (!roles.some((r) => subjectHoldsRole(config, r, caller.subject))) {
      return problem(403, "forbidden", `This transition requires one of the roles: ${roles.join(", ")}`,
        `subject ${caller.subject} is not declared in x-glossarist.identities for ${roles.join(", ")} — the Paneron transition ${row.state} → ${t.to} is performed by ${t.by.join(" or ")}`);
    }
  }
  let publishedSha: string | null = null;
  if ((PANERON_PUBLISH_STATES as readonly string[]).includes(t.to) && row.pr_url) {
    try {
      const merged = await selectBridge(env).merge({ proposalId: row.id, register: row.register, branch: row.pr_url ?? "" });
      publishedSha = merged.sha;
    } catch {
      return problem(503, "bridge_unavailable", "No PR bridge configured for this register", "the publish transition requires GH_TOKEN + GH_REPOS (owner-gated) — the proposal stays in its current state");
    }
  }
  const now = new Date().toISOString();
  const { meta } = parseStoredPayload(row.payload);
  let payloadUpdate: string | null = null;
  if (meta) {
    if (t.input && inputValue) {
      meta.notes = { ...(meta.notes ?? {}), [t.input]: inputValue };
      if (t.input === "justification") meta.justification = inputValue;
    }
    payloadUpdate = JSON.stringify(meta);
  }
  const seqRow = await env.DB.prepare("SELECT MAX(seq) AS s FROM proposal_events WHERE proposal_id = ?").bind(row.id).first() as { s: number } | null;
  const seq = (seqRow?.s ?? -1) + 1;
  if (payloadUpdate) {
    await env.DB.prepare("UPDATE proposals SET state = ?, updated_at = ?, payload = ?, published_sha = COALESCE(?, published_sha) WHERE id = ?")
      .bind(t.to, now, payloadUpdate, publishedSha, row.id).run();
  } else {
    await env.DB.prepare("UPDATE proposals SET state = ?, updated_at = ?, published_sha = COALESCE(?, published_sha) WHERE id = ?")
      .bind(t.to, now, publishedSha, row.id).run();
  }
  const note = inputValue ? `${t.title} — ${t.input}: ${inputValue}` : t.title;
  await appendEvent(env, row.id, seq, t.to, caller.actor, note);
  await emitProductEvent(env, "proposal.state-changed", {
    proposalId: row.id,
    register: row.register,
    from: row.state,
    to: t.to,
    at: now,
    actor: caller.actor,
    ...(row.pr_url ? { pullRequestUrl: row.pr_url } : {}),
  });
  return new Response(JSON.stringify({ id: row.id, state: t.to, at: now }), {
    status: 200,
    headers: { "content-type": "application/json", vary: "accept", ...CORS },
  });
}

/** GET /v1/proposals — list (filter by register/state). */
export async function listProposals(req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.searchParams.get("register");
  const state = url.searchParams.get("state");
  const rows = await env.DB.prepare(
    `SELECT id, register, state, title, created_by, created_at, updated_at, pr_url FROM proposals
     WHERE (? IS NULL OR register = ?) AND (? IS NULL OR state = ?) ORDER BY updated_at DESC LIMIT 100`,
  ).bind(register, register, state, state).all();
  return new Response(JSON.stringify({ proposals: rows.results }), {
    status: 200,
    headers: { "content-type": "application/json", vary: "accept", ...CORS },
  });
}

/** GET /v1/proposals/{id} — detail + append-only event log. */
export async function getProposal(req: Request, env: Env, url: URL): Promise<Response> {
  const id = url.pathname.split("/")[3];
  const row = await env.DB.prepare("SELECT * FROM proposals WHERE id = ?").bind(id).first() as ProposalRow | null;
  if (!row) return problem(404, "unknown_proposal", "No such proposal", id);
  const { changes, meta } = parseStoredPayload(row.payload);
  const config = await getWorkflowConfig(env, row.register);
  const paneron = isPaneronStandard(config);
  const out: Record<string, unknown> = {
    id: row.id, register: row.register, state: row.state, title: row.title,
    payload: changes, pr_url: row.pr_url, published_sha: row.published_sha,
    created_by: row.created_by, created_at: row.created_at, updated_at: row.updated_at,
    events: await eventsFor(env, id),
  };
  if (paneron) {
    out.proposal_type = meta?.proposalType ?? "addition";
    if (meta?.amendmentType) out.amendment_type = meta.amendmentType;
    if (meta?.supersedingItemIds) out.superseding_item_ids = meta.supersedingItemIds;
    if (meta?.justification) out.justification = meta.justification;
    if (meta?.externalDiscussionURI) out.external_discussion_uri = meta.externalDiscussionURI;
    if (meta?.registerVersion) out.register_version = meta.registerVersion;
    if (meta?.submittedBy) out.submitted_by = meta.submittedBy;
    if (meta?.action) out.action = meta.action;
    if (meta?.notes) out.notes = meta.notes;
    out.available_transitions = paneronTransitionsFrom(row.state).map((t) => ({
      to: t.to, title: t.title, by: [...t.by], ...(t.input ? { input: t.input, input_required: !!t.inputRequired } : {}),
    }));
  }
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json", vary: "accept", ...CORS } });
}
