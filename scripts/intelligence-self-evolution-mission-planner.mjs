/**
 * Deterministic bridge from self-evolution evidence to one bounded mission plan.
 * Planning is read-only: it never queues, patches, or executes repository changes.
 */
import { createHash } from "node:crypto";
import { isAllowedTestAuthoringSource, isAllowedTestAuthoringTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const PRIORITY = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3 });

function expectedTestTarget(sourcePath) {
  if (typeof sourcePath !== "string") return null;
  if (/^(?:scripts|ai-singer|engine)\//.test(sourcePath) && sourcePath.endsWith(".py")) {
    const filename = sourcePath.slice(sourcePath.lastIndexOf("/") + 1);
    return sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1) + "test_" + filename.replace(/-/g, "_");
  }
  for (const extension of [".mjs", ".cjs", ".js"]) {
    if (sourcePath.endsWith(extension)) return sourcePath.slice(0, -extension.length) + ".test" + extension;
  }
  return null;
}

function classifyCandidate(item) {
  if (/^test_coverage_[a-f0-9]{12}$/.test(String(item?.id || ""))) {
    const sourceAllowed = isAllowedTestAuthoringSource(item?.sourcePath);
    if (!isAllowedTestAuthoringTarget(item?.targetPath) || !sourceAllowed ||
        expectedTestTarget(item?.sourcePath) !== item?.targetPath) {
      return {
        lane: "manual_review",
        requiresAI: false,
        executable: false,
        reason: "test_authoring_target_missing_or_disallowed"
      };
    }
    if (item.sourcePath.endsWith(".py") && item.deterministicPythonStaticContract === true) {
      return { lane: "deterministic_python_static_contract", requiresAI: false, executable: false,
        reason: "bounded_deterministic_python_static_contract_test_authoring_lane_available_no_ai_or_d1" };
    }
    if (item.sourcePath.endsWith(".mjs") && item.sourceHasExports === false &&
        item.deterministicStaticSourceContract === true) {
      // The executor already has a deterministic static-source generator for
      // non-exporting JavaScript modules. Route these test-only missions there
      // so they do not consume Workers AI quota.
      return {
        lane: "deterministic_static_source_contract",
        requiresAI: false,
        executable: false,
        reason: "bounded_deterministic_javascript_static_source_contract_test_authoring_lane_available_no_ai_or_d1"
      };
    }
    if (item.sourceHasExports === false) {
      return {
        lane: "ai_assisted",
        requiresAI: true,
        executable: false,
        reason: "bounded_worker_ai_static_source_contract_test_authoring_lane_available_plan_remains_non_executable"
      };
    }
    if (item.sourceHasExports !== true) {
      return {
        lane: "manual_review",
        requiresAI: false,
        executable: false,
        reason: "test_authoring_source_export_metadata_missing_requires_manual_review"
      };
    }
    return {
      lane: "ai_assisted",
      requiresAI: true,
      executable: false,
      reason: "bounded_worker_ai_test_authoring_lane_available_plan_remains_non_executable"
    };
  }
  if (/^(?:restore_|hourly_)/.test(String(item?.id || ""))) {
    return {
      lane: "manual_review",
      requiresAI: false,
      executable: false,
      reason: "core_control_plane_or_scheduled_workflow_changes_are_protected"
    };
  }
  return {
    lane: "manual_review",
    requiresAI: false,
    executable: false,
    reason: "no_approved_deterministic_implementation_recipe"
  };
}

const TRANSIENT_TEST_AUTHORING_FAILURES = new Set([
  "ai_model_request_failed", "model_request_failed", "model_output_not_json",
  "model_diff_encoding_invalid", "main_commit_recheck_failed",
  "source_size_invalid", "source_target_exceeds_test_authoring_limit",
  "ai_provider_error", "ai_worker_unreachable",
  "isolated_new_test_not_verified_pass", "isolated_test_suite_not_verified_pass",
  "isolated_test_suite_failed",
  "generated_test_contract_invalid",
  "new_test_file_must_be_additive_from_line_one"
]);
const STALE_BASE_FAILURES = new Set([
  "stale_mission_base_sha", "stale_base_sha", "invalid_checked_out_base_sha",
  // The repair runner previously retired valid test-authoring missions before
  // their dedicated executor could claim them. Replan that unexecuted work
  // against a newer immutable base after the retirement hook is removed.
  "legacy_test_authoring_lane_retired"
]);

export function buildExcludedSelfEvolutionBacklogIds(missions = [], currentBaseSha = "") {
  if (!Array.isArray(missions)) throw new TypeError("mission_state_must_be_an_array");
  const excluded = new Set();
  const transientFailures = new Map();
  for (const mission of missions) {
    if (!mission || typeof mission.backlogId !== "string" || !mission.backlogId) continue;
    const queueStatus = mission.queueStatus || mission.status;
    const sameBase = /^[a-f0-9]{40}$/.test(String(currentBaseSha || "")) &&
      mission.baseSha === currentBaseSha;
    // Same-base active work is excluded, but a failed transient attempt from
    // an older source revision must not block planning against the current SHA.
    if (sameBase &&
        ["awaiting_ai_quota", "awaiting_execution", "manual_review", "queued", "leased", "awaiting_merge"].includes(mission.status)) {
      excluded.add(mission.backlogId);
    }
    if (queueStatus === "completed" || mission.status === "completed") {
      excluded.add(mission.backlogId);
      continue;
    }
    if (queueStatus !== "failed" && mission.status !== "failed") continue;
    const error = String(mission.queueLastError || mission.lastError || "").split(":", 1)[0];
    if (STALE_BASE_FAILURES.has(error)) continue;
    // Failures caused by source-path mapping can become valid after a newer
    // main revision changes the source layout or the mapping contract. Replan
    // them only on a different immutable base; same-base failures stay terminal.
    if (error === "test_authoring_source_mapping_invalid" && !sameBase) continue;
    // A prior policy refusal can become obsolete when a newer executor revision
    // adds a deterministic no-AI path. Replan only on a different immutable base;
    // the same-base refusal remains terminal to prevent a repeated blocked claim.
    if (error === "intelligence_ai_operation_not_complex" && !sameBase) continue;
    // A patch-encoding failure from an older immutable base must not blacklist
    // the backlog forever after the canonicalizer changes on main. On the same
    // base it remains terminal, preventing a blind retry loop.
    if (error === "patch_encoding_invalid" && !sameBase) continue;
    if (!TRANSIENT_TEST_AUTHORING_FAILURES.has(error)) {
      excluded.add(mission.backlogId);
      continue;
    }
    if (!sameBase) continue;
    if (Number.isSafeInteger(mission.retryCount) && mission.retryCount >= 1) {
      excluded.add(mission.backlogId);
      continue;
    }
    transientFailures.set(mission.backlogId, (transientFailures.get(mission.backlogId) || 0) + 1);
  }
  for (const [backlogId, failures] of transientFailures) {
    if (failures >= 2) excluded.add(backlogId);
  }
  return [...excluded].sort();
}

export function planNextSelfEvolutionMission(backlog = [], { assessmentDigest = "", baseSha = "", excludedBacklogIds = [] } = {}) {
  if (!Array.isArray(backlog)) throw new TypeError("backlog_must_be_an_array");
  if (!Array.isArray(excludedBacklogIds)) throw new TypeError("excluded_backlog_ids_must_be_an_array");
  const excluded = new Set(excludedBacklogIds.filter(id => typeof id === "string"));
  const candidates = backlog
    .filter(item => item && typeof item.id === "string" && item.id.length > 0 && !excluded.has(item.id))
    .slice()
    .sort((a, b) =>
      (PRIORITY[a.priority] ?? 99) - (PRIORITY[b.priority] ?? 99) ||
      ({ deterministic_python_static_contract: 0, deterministic_static_source_contract: 0, ai_assisted: 1, manual_review: 2 }[classifyCandidate(a).lane] ?? 3) -
        ({ deterministic_python_static_contract: 0, deterministic_static_source_contract: 0, ai_assisted: 1, manual_review: 2 }[classifyCandidate(b).lane] ?? 3) ||
      a.id.localeCompare(b.id)
    );
  const item = candidates[0];
  if (!item) {
    return { schemaVersion: 1, mode: "self_evolution_mission_plan", status: "empty", selected: null, remaining: 0 };
  }
  const routing = classifyCandidate(item);
  const normalizedBaseSha = /^[a-f0-9]{40}$/.test(baseSha) ? baseSha : null;
  const stableInput = JSON.stringify({ id: item.id, evidence: item.evidence || "", targetPath: item.targetPath || "", baseSha: normalizedBaseSha });
  const missionId = "evolution-" + createHash("sha256").update(stableInput).digest("hex").slice(0, 16);
  return {
    schemaVersion: 1,
    mode: "self_evolution_mission_plan",
    status: "planned_not_executed",
    selected: {
      id: missionId,
      backlogId: item.id,
      priority: item.priority || "low",
      capability: item.capability || "general",
      objective: String(item.objective || "Review the evidence-backed improvement candidate.").slice(0, 300),
      evidence: String(item.evidence || "").slice(0, 300),
      ...(isAllowedTestAuthoringTarget(item.targetPath) ? { targetPath: item.targetPath } : {}),
      ...(isAllowedTestAuthoringSource(item.sourcePath) ? { sourcePath: item.sourcePath } : {}),
      ...(typeof item.sourceHasExports === "boolean" ? { sourceHasExports: item.sourceHasExports } : {}),
      ...(item.deterministicPythonStaticContract === true ? { deterministicPythonStaticContract: true } : {}),
      ...(item.deterministicStaticSourceContract === true ? { deterministicStaticSourceContract: true } : {}),
      lane: routing.lane,
      requiresAI: routing.requiresAI,
      executable: routing.executable,
      reason: routing.reason,
      baseSha: normalizedBaseSha
    },
    remaining: Math.max(0, candidates.length - 1),
    guardrails: {
      maxMissionsPerPlan: 1,
      sourceMutation: false,
      queueMutation: false,
      automaticExecution: false,
      protectedControlPlaneChanges: "manual_review",
      complexCodeChangesRequireAI: true
    }
  };
}
