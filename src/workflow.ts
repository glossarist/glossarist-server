// Editorial workflow (issue #45, slice 1): per-register procedure
// configuration. The stored document is a FERIN register specification
// (validated against the lifted FERIN JSON Schema shape at the machine
// profile level — full draft-07 validation needs a validator dependency and
// is deferred) plus the x-glossarist machine extensions our state machine
// reads: the stage graph and the concrete identities per role.
import { json, problem, withConditional } from "./http.js";
import { authenticateEditorial, authorizeRole } from "./auth/oidc.js";
import { PANERON_PROPOSAL_STATES, paneronStages } from "./paneron.js";
import { ISO19135_ROLES, iso19135Conformance, validateIso19135Section } from "./iso19135.js";
import type { Iso19135Spec } from "./iso19135.js";
import type { Env } from "./types.js";

export const ROLES = ["registerOwner", "registerManager", "systemManager", "controlBody", "proposer", "user"] as const;
export type Role = (typeof ROLES)[number];

type Stage = { id: string; transitions: string[]; byRole?: Role };

export type WorkflowSpec = {
  rolesAndResponsibilities?: Record<string, unknown>;
  governanceProcesses?: Record<string, unknown>;
  /** ISO 19135:2025 register-specification section (optional; a FERIN-profile
   *  workflow without it stays valid, and its conformance report is honest:
   *  no ISO requirement satisfied). See src/iso19135.ts. */
  iso19135?: Iso19135Spec;
  "x-glossarist"?: {
    /** "ferin" (default): the register declares its own stages.
     *  "paneron": the Paneron proposal-register state machine (src/paneron.ts)
     *  is the machine; stages, when present, must restate it exactly. */
    stateMachine?: { standard?: "ferin" | "paneron"; stages?: Stage[] };
    identities?: Partial<Record<Role, string[]>>;
    minReviewWindowDays?: number;
  };
};

/** True when the register's workflow config selects the Paneron proposal-register standard. */
export function isPaneronStandard(spec: WorkflowSpec | null | undefined): boolean {
  return spec?.["x-glossarist"]?.stateMachine?.standard === "paneron";
}

export type WorkflowCheck = { ok: true; spec: WorkflowSpec } | { ok: false; errors: string[] };

/** Structural validation of the machine profile our state machine consumes. */
export function validateWorkflowSpec(spec: unknown): WorkflowCheck {
  const errors: string[] = [];
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) return { ok: false, errors: ["spec must be an object"] };
  const s = spec as WorkflowSpec;
  const x = s["x-glossarist"];
  if (typeof x !== "object" || x === null) errors.push('missing "x-glossarist" machine extensions');
  const standard = x?.stateMachine?.standard;
  if (standard !== undefined && standard !== "ferin" && standard !== "paneron") {
    errors.push('"x-glossarist.stateMachine.standard" must be "ferin" or "paneron"');
  }
  const stages = x?.stateMachine?.stages;
  if (standard === "paneron") {
    // The Paneron machine (src/paneron.ts) is the state machine; a spec may
    // omit stages or restate them exactly.
    if (stages !== undefined) validatePaneronStages(stages, errors);
  } else if (!Array.isArray(stages) || stages.length < 2) {
    errors.push('"x-glossarist.stateMachine.stages" must be an array of at least 2 stages');
  } else {
    const ids = new Set<string>();
    for (const st of stages) {
      if (typeof st?.id !== "string" || !st.id) errors.push("stage missing id");
      else if (ids.has(st.id)) errors.push(`duplicate stage id: ${st.id}`);
      else ids.add(st.id);
      if (!Array.isArray(st.transitions)) errors.push(`stage ${st?.id}: transitions must be an array (terminal stages may be empty)`);
      else for (const t of st.transitions) if (!ids.has(t) && !stages.some((s2) => s2.id === t)) errors.push(`stage ${st?.id}: transition target "${t}" is not a declared stage`);
      if (st.byRole !== undefined && !ROLES.includes(st.byRole)) errors.push(`stage ${st?.id}: byRole "${st.byRole}" is not one of ${ROLES.join(", ")}`);
    }
  }
  const roles = s.rolesAndResponsibilities;
  if (typeof roles !== "object" || roles === null) errors.push('missing "rolesAndResponsibilities"');
  else for (const r of ROLES) {
    if (!(r in (roles as Record<string, unknown>))) {
      const isoRole = ISO19135_ROLES.find((x) => x.role === r);
      errors.push(`rolesAndResponsibilities missing role: ${r}${isoRole ? ` (${isoRole.requirement})` : ""}`);
    }
  }
  const identities = x?.identities?.controlBody;
  if (!Array.isArray(identities) || identities.length === 0) errors.push('"x-glossarist.identities.controlBody" must be a non-empty array of identity subjects');
  if (s.iso19135 !== undefined) validateIso19135Section(s.iso19135, errors);
  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

/** A paneron-standard spec's stages, when present, must restate the
 *  Paneron transition graph exactly (ids, targets). */
function validatePaneronStages(stages: Stage[], errors: string[]): void {
  if (!Array.isArray(stages)) {
    errors.push('"x-glossarist.stateMachine.stages" must be an array');
    return;
  }
  const byId = new Map(stages.filter((s) => typeof s?.id === "string").map((s) => [s.id, s]));
  for (const st of stages) {
    if (typeof st?.id !== "string" || !(PANERON_PROPOSAL_STATES as readonly string[]).includes(st.id)) {
      errors.push(`paneron standard: stage "${st?.id}" is not a Paneron proposal state`);
      continue;
    }
    const expected = paneronStages().find((s) => s.id === st.id);
    const want = [...(expected?.transitions ?? [])].sort().join(",");
    const got = Array.isArray(st.transitions) ? [...st.transitions].sort().join(",") : "";
    if (want !== got) {
      errors.push(`paneron standard: stage "${st.id}" transitions must be [${(expected?.transitions ?? []).join(", ")}]`);
    }
  }
  for (const exp of paneronStages()) {
    if (!byId.has(exp.id)) errors.push(`paneron standard: missing stage "${exp.id}"`);
  }
}

export async function getWorkflowConfig(env: Env, register: string): Promise<WorkflowSpec | null> {
  const row = await env.DB.prepare("SELECT spec FROM workflow_config WHERE register = ?").bind(register).first() as { spec: string } | null;
  return row ? (JSON.parse(row.spec) as WorkflowSpec) : null;
}

export async function putWorkflowConfig(env: Env, register: string, spec: WorkflowSpec, actor: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO workflow_config(register, spec, updated_by, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(register) DO UPDATE SET spec = excluded.spec, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).bind(register, JSON.stringify(spec), actor, new Date().toISOString()).run();
}

/** GET/PUT /v1/registers/{id}/workflow — PUT is gated on the admin token OR
 *  an OIDC subject declared registerOwner in the register's CURRENT spec
 *  (issue #45 OAuth role binding). A register with no config yet has no
 *  declared owner — the first PUT bootstraps via the admin token. */
export async function workflowEndpoint(req: Request, env: Env, url: URL): Promise<Response> {
  const register = url.pathname.split("/")[3];
  const reg = await env.DB.prepare("SELECT id FROM registers WHERE id = ?").bind(register).first();
  if (!reg) return problem(404, "unknown_register", "Unknown register", register);

  if (req.method === "GET") {
    const spec = await getWorkflowConfig(env, register);
    if (!spec) return problem(409, "workflow_not_configured", "This register has no editorial workflow configured", "proposals cannot be created for this register until the registerOwner installs a workflow specification");
    return withConditional(json({ register, workflow: spec, iso19135: iso19135Conformance(spec) }), req);
  }

  if (req.method !== "PUT") return problem(405, "method_not_allowed", "GET or PUT");
  const auth = await authenticateEditorial(req, env, "Admin token or declared registerOwner required");
  if (!auth.ok) return auth.response;
  const current = await getWorkflowConfig(env, register);
  const denied = authorizeRole(auth.caller, "registerOwner", current,
    "installing or changing a workflow specification is the registerOwner action (authorization reads the CURRENT config; a register with no config bootstraps via the admin token)");
  if (denied) return denied;
  let body: unknown;
  try { body = await req.json(); } catch { return problem(400, "invalid_json", "Request body must be JSON"); }
  const check = validateWorkflowSpec(body);
  if (!check.ok) return problem(422, "invalid_workflow_spec", "Workflow specification failed validation", check.errors.join("; "));
  const actor = auth.caller.via === "admin" ? (req.headers.get("x-glossarist-actor") ?? "admin") : auth.caller.subject;
  await putWorkflowConfig(env, register, check.spec, actor);
  return json({ register, configured: true, validatedProfile: "x-glossarist-machine-profile", iso19135: iso19135Conformance(check.spec), note: "stored as a FERIN register specification; full draft-07 validation of every section is deferred (no validator dependency); an iso19135 section is validated against the ISO 19135:2025 requirement identifiers (src/iso19135.ts)" });
}
