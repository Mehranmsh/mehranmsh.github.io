/**
 * Durable, idempotent persistence for self-evolution plans.
 * Plans are recorded as pending work only; this module never executes or patches them.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { isAllowedTestAuthoringTarget, isAllowedTestAuthoringSource } from "./intelligence-patch-policy.mjs";

export const SELF_EVOLUTION_STATE_SCHEMA = 1;
const MAX_RECORDED_MISSIONS = 250;
const ALLOWED_STATUSES = new Set(["awaiting_ai_quota", "awaiting_execution", "manual_review"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "superseded"]);

export function readSelfEvolutionMissionState(statePath) {
  if (!existsSync(statePath)) return { schemaVersion: SELF_EVOLUTION_STATE_SCHEMA, missions: [] };
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  if (!state || state.schemaVersion !== SELF_EVOLUTION_STATE_SCHEMA || !Array.isArray(state.missions)) {
    throw new Error("self_evolution_state_schema_invalid");
  }
  if (state.missions.length > MAX_RECORDED_MISSIONS) throw new Error("self_evolution_state_limit_exceeded");
  return state;
}

export function recordSelfEvolutionMissionPlan({ assessment, statePath, recordedAt = new Date().toISOString() } = {}) {
  if (!assessment || typeof assessment !== "object" || Array.isArray(assessment)) throw new TypeError("assessment_required");
  if (typeof statePath !== "string" || !statePath) throw new TypeError("state_path_required");
  const plan = assessment.missionPlan;
  if (!plan || plan.mode !== "self_evolution_mission_plan" || plan.status !== "planned_not_executed") {
    return { recorded: false, reason: "no_actionable_mission_plan", total: readSelfEvolutionMissionState(statePath).missions.length };
  }
  const selected = plan.selected;
  if (!selected || typeof selected.id !== "string" || !/^evolution-[a-f0-9]{16}$/.test(selected.id) ||
      typeof selected.backlogId !== "string" || !selected.backlogId ||
      typeof selected.objective !== "string" || !selected.objective ||
      !["ai_assisted", "deterministic_python_static_contract", "deterministic_static_source_contract", "manual_review"].includes(selected.lane) ||
      selected.executable !== false ||
      (selected.lane !== "manual_review" && !isAllowedTestAuthoringTarget(selected.targetPath)) ||
      (selected.lane === "deterministic_python_static_contract" &&
        (selected.requiresAI !== false || selected.deterministicPythonStaticContract !== true ||
         typeof selected.sourcePath !== "string" || !isAllowedTestAuthoringSource(selected.sourcePath) ||
         !selected.sourcePath.endsWith(".py") || !selected.targetPath.endsWith(".py") ||
         selected.targetPath !== selected.sourcePath.slice(0, selected.sourcePath.lastIndexOf("/") + 1) +
           "test_" + selected.sourcePath.slice(selected.sourcePath.lastIndexOf("/") + 1).replace(/-/g, "_"))) ||
      (selected.lane === "deterministic_static_source_contract" &&
        (selected.requiresAI !== false || selected.sourceHasExports !== false ||
         selected.deterministicStaticSourceContract !== true ||
         typeof selected.sourcePath !== "string" || !isAllowedTestAuthoringSource(selected.sourcePath) ||
         !selected.sourcePath.endsWith(".mjs") || !selected.targetPath.endsWith(".mjs") ||
         selected.targetPath !== selected.sourcePath.slice(0, -4) + ".test.mjs"))) {
    throw new Error("self_evolution_plan_rejected_by_store_policy");
  }
  const status = selected.lane === "ai_assisted" ? "awaiting_ai_quota" :
    ["deterministic_python_static_contract", "deterministic_static_source_contract"].includes(selected.lane)
      ? "awaiting_execution" : "manual_review";
  if (!ALLOWED_STATUSES.has(status)) throw new Error("self_evolution_status_not_allowed");

  const state = readSelfEvolutionMissionState(statePath);
  const existing = state.missions.find(item => item.id === selected.id);
  if (existing) {
    if (existing.backlogId !== selected.backlogId ||
        existing.baseSha !== selected.baseSha ||
        existing.targetPath !== selected.targetPath) {
      throw new Error("self_evolution_existing_mission_identity_mismatch");
    }
    const transientFailures = new Set([
      "ai_model_request_failed", "model_request_failed", "model_output_not_json",
      "ai_provider_error", "ai_worker_unreachable",
      "isolated_new_test_not_verified_pass", "isolated_test_suite_not_verified_pass",
      "isolated_test_suite_failed", "generated_test_contract_invalid"
    ]);
    const retryError = String(existing.queueLastError || existing.lastError || "").split(":", 1)[0];
    const retryCount = Number.isSafeInteger(existing.retryCount) ? existing.retryCount : 0;
    if (existing.status === "failed" && ["awaiting_ai_quota", "awaiting_execution"].includes(status) &&
        transientFailures.has(retryError) && retryCount < 1) {
      existing.status = status;
      existing.retryCount = retryCount + 1;
      delete existing.queueStatus;
      delete existing.queueLastError;
      delete existing.queueLastDiagnostics;
      delete existing.queueUpdatedAt;
      existing.retryPreparedAt = recordedAt;
      state.updatedAt = recordedAt;
      const output = { schemaVersion: SELF_EVOLUTION_STATE_SCHEMA, updatedAt: recordedAt, missions: state.missions };
      mkdirSync(dirname(statePath), { recursive: true });
      const temporaryDir = mkdtempSync(statePath + ".tmp-");
      const temporaryPath = temporaryDir + "/missions.json";
      try {
        writeFileSync(temporaryPath, JSON.stringify(output, null, 2) + "\n", { flag: "wx" });
        renameSync(temporaryPath, statePath);
      } finally {
        rmSync(temporaryDir, { recursive: true, force: true });
      }
      return { recorded: true, retried: true, missionId: existing.id, status: existing.status, total: state.missions.length };
    }
    return { recorded: false, duplicate: true, status: existing.status, missionId: existing.id, total: state.missions.length };
  }

  const mission = {
    id: selected.id,
    backlogId: selected.backlogId,
    priority: String(selected.priority || "low"),
    capability: String(selected.capability || "general"),
    objective: selected.objective.slice(0, 300),
    evidence: String(selected.evidence || "").slice(0, 300),
    ...(isAllowedTestAuthoringTarget(selected.targetPath) ? { targetPath: selected.targetPath } : {}),
    ...(typeof selected.sourcePath === "string" ? { sourcePath: selected.sourcePath } : {}),
    ...(selected.deterministicPythonStaticContract === true ? { deterministicPythonStaticContract: true } : {}),
    ...(typeof selected.sourceHasExports === "boolean" ? { sourceHasExports: selected.sourceHasExports } : {}),
    ...(selected.deterministicStaticSourceContract === true ? { deterministicStaticSourceContract: true } : {}),
    lane: selected.lane,
    requiresAI: selected.requiresAI === true,
    executable: false,
    status,
    reason: String(selected.reason || "not_executable_without_separate_approval_route").slice(0, 240),
    baseSha: /^[a-f0-9]{40}$/.test(String(selected.baseSha || "")) ? selected.baseSha : null,
    assessmentDigest: String(assessment.digest || "").slice(0, 64),
    recordedAt
  };
  if (mission.assessmentDigest && !/^[a-f0-9]{64}$/.test(mission.assessmentDigest)) {
    throw new Error("assessment_digest_invalid");
  }
  const superseded = state.missions.map(item =>
    item.backlogId === mission.backlogId && item.baseSha !== mission.baseSha &&
    (item.status === "awaiting_ai_quota" || item.status === "awaiting_execution" ||
      item.status === "manual_review" || item.status === "queued")
      ? { ...item, status: "superseded", supersededAt: recordedAt }
      : item
  );
  const nonTerminal = superseded.filter(item => !TERMINAL_STATUSES.has(item?.status));
  if (nonTerminal.length >= MAX_RECORDED_MISSIONS) {
    throw new Error("self_evolution_active_mission_limit_exceeded");
  }
  const terminal = superseded.filter(item => TERMINAL_STATUSES.has(item?.status));
  const terminalBudget = MAX_RECORDED_MISSIONS - nonTerminal.length - 1;
  const retainedTerminal = terminalBudget > 0 ? terminal.slice(-terminalBudget) : [];
  const retainedTerminalSet = new Set(retainedTerminal);
  const retained = superseded.filter(item =>
    !TERMINAL_STATUSES.has(item?.status) || retainedTerminalSet.has(item)
  );
  const next = [...retained, mission];
  const output = { schemaVersion: SELF_EVOLUTION_STATE_SCHEMA, updatedAt: recordedAt, missions: next };
  mkdirSync(dirname(statePath), { recursive: true });
  const temporaryDir = mkdtempSync(statePath + ".tmp-");
  const temporaryPath = temporaryDir + "/missions.json";
  try {
    writeFileSync(temporaryPath, JSON.stringify(output, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, statePath);
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
  return { recorded: true, missionId: mission.id, status, total: next.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const get = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : ""; };
  const assessmentPath = get("--assessment");
  const statePath = get("--state");
  if (!assessmentPath || !statePath) throw new Error("usage: node intelligence-self-evolution-mission-store.mjs --assessment FILE --state FILE");
  const assessment = JSON.parse(readFileSync(assessmentPath, "utf8"));
  process.stdout.write(JSON.stringify(recordSelfEvolutionMissionPlan({ assessment, statePath })) + "\n");
}
