/**
 * Queue one allowlisted self-evolution test-authoring candidate.
 * Durable deduplication spans queued, awaiting_merge, completed, and failed.
 */
import { readFileSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";
import { enqueueGithubNativeMission, GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR } from "./intelligence-github-native-queue.mjs";
import { isAllowedTestAuthoringSource, isAllowedTestAuthoringTarget } from "./intelligence-patch-policy.mjs";

const STATE_DIRS = [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR];

const MAX_TRANSIENT_RETRIES = 1;
// Bump only when the bounded correction evidence contract materially changes.
const TEST_AUTHORING_CORRECTION_VERSION = "failure-evidence-v4";
const TRANSIENT_RETRY_CODES = new Set([
  "ai_model_request_failed",
  "model_request_failed",
  // The generator already performs one in-request format correction. A malformed
  // final serialization may be retried once on a newer immutable base, without
  // reopening quota/authentication failures or retrying the same SHA.
  "model_output_not_json",
  "generated_test_contract_invalid",
  "ai_provider_error",
  "ai_worker_unreachable",
  // The Worker source-mapping defect was fixed and deployed; retry only on a newer SHA.
  "test_authoring_source_mapping_invalid",
  // PR creation failed after the test was generated because the Actions token
  // could not create PRs. Retry once on a newer base after the PAT is wired.
  "pull request create failed",
  "main_commit_recheck_failed",
  // A generated test can fail because the implementation or test contract
  // changed. Retry once after the repository base advances; never loop on one SHA.
  "isolated_new_test_not_verified_pass",
  // The isolated suite executor reports the equivalent bounded failure under its own canonical code.
  "isolated_test_suite_not_verified_pass"
]);

// This failure came from a Worker version that lacked Python target mapping.
// Retry it once only after the corrected Worker is deployed and main advances.
const DEPLOYED_WORKER_FIX_RETRY_CODES = new Set(["test_authoring_source_mapping_invalid", "pull request create failed"]);

function persistedBacklogState(currentBaseSha) {
  const excluded = new Set();
  const transientFailures = new Map();
  const correctionRecoveryBacklogs = new Set();
  const assertionCorrectionRecoveryBacklogs = new Set();
  const assertionCorrectionAlreadyUsedBacklogs = new Set();
  const syntaxEvidenceBacklogs = new Set();
  const diffEncodingRecoveryAttempts = new Map();
  const staticSourceContractRecoveryAttempts = new Map();
  const modelOutputFormatRecoveryAttempts = new Map();
  const nodeTestImportRecoveryAttempts = new Map();
  const pythonTestContractRecoveryAttempts = new Map();
  const correctionAlreadyUsedBacklogs = new Set();
  const nonFailedBacklogs = new Set();
  // Test-authoring failures are reconciled into this durable mission ledger,
  // not individual files under GITHUB_NATIVE_FAILED_DIR. Read that ledger too;
  // otherwise syntax evidence recorded by the queue bridge is invisible here.
  const selfEvolutionStatePath = join("intelligence", "self-evolution", "missions.json");
  if (existsSync(selfEvolutionStatePath)) {
    try {
      const stateStat = lstatSync(selfEvolutionStatePath);
      if (stateStat.isFile() && !stateStat.isSymbolicLink() && stateStat.size <= 2 * 1024 * 1024) {
        const state = JSON.parse(readFileSync(selfEvolutionStatePath, "utf8"));
        for (const mission of Array.isArray(state?.missions) ? state.missions : []) {
          const backlogId = mission?.backlogId;
          if (typeof backlogId !== "string") continue;
          if (mission.status !== "failed") {
            if (["queued", "running", "awaiting_merge", "completed", "manual_review"].includes(mission.status)) {
              nonFailedBacklogs.add(backlogId);
            }
            continue;
          }
          const errorCode = String(mission.queueLastError || "").split(":", 1)[0];
          if (DEPLOYED_WORKER_FIX_RETRY_CODES.has(errorCode)) {
            const aiAttempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
            const attempt = Math.max(
              Number.isSafeInteger(mission.retryCount) ? mission.retryCount : 0,
              Number.isSafeInteger(mission.queueAttempts) ? mission.queueAttempts : 0,
              ["test_authoring_source_mapping_invalid", "pull request create failed"].includes(errorCode)
                ? Math.max(0, aiAttempt - 1) : aiAttempt
            );
            if (/^[a-f0-9]{40}$/.test(String(mission.baseSha || "")) &&
                mission.baseSha !== currentBaseSha) {
              // Retain exhausted attempts too: an older retryable failure must
              // never outvote a newer-base failure that already consumed budget.
              const previous = transientFailures.get(backlogId) || [];
              previous.push({ baseSha: mission.baseSha, attempt });
              transientFailures.set(backlogId, previous);
              if (attempt < MAX_TRANSIENT_RETRIES) continue;
            }
          }
          excluded.add(backlogId);
          if (mission.ai_correction_used === true ||
              mission.aiCorrectionUsed === true) {
            correctionAlreadyUsedBacklogs.add(backlogId);
          }
          const failureClass = mission.queueLastDiagnostics?.evidence?.failureClass;
          if (errorCode === "isolated_test_suite_failed" &&
              failureClass === "syntax" &&
              typeof mission.baseSha === "string" &&
              mission.baseSha !== currentBaseSha) {
            syntaxEvidenceBacklogs.add(backlogId);
            if (mission.ai_correction_used !== true &&
                mission.aiCorrectionUsed !== true) {
              correctionRecoveryBacklogs.add(backlogId);
            }
          }
        }
      }
    } catch {}
  }
  for (const directory of STATE_DIRS) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory).filter(value => value.endsWith(".json"))) {
      try {
        const path = join(directory, name);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) continue;
        const mission = JSON.parse(readFileSync(path, "utf8"));
        const backlogId = mission?.backlog_id;
        if (typeof backlogId !== "string") continue;
        if (directory !== GITHUB_NATIVE_FAILED_DIR) {
          // A queued test-authoring mission is immutable to its base SHA.
          // Once main advances, let the planner enqueue a fresh mission for
          // the new SHA instead of allowing stale queue state to block it.
          const staleQueuedTestMission = directory === GITHUB_NATIVE_QUEUE_DIR &&
            mission?.mode === "bounded_test_authoring" && mission?.status === "queued" &&
            typeof mission.base_sha === "string" && mission.base_sha !== currentBaseSha;
          if (staleQueuedTestMission) {
            // The bounded-response fixture failure has an independent one-shot
            // correction budget. A queued copy can become stale before the
            // correction executor claims it, so recover that exact mission just
            // like its failed-state equivalent without resetting general retries.
            const boundedResponseCorrectionRecovery = mission?.scope?.source_target_path === "scripts/intelligence-bounded-response.mjs" &&
              mission?.scope?.test_target_path === "scripts/intelligence-bounded-response.test.mjs" &&
              mission?.ai_correction_version !== TEST_AUTHORING_CORRECTION_VERSION;
            if (boundedResponseCorrectionRecovery) {
              correctionRecoveryBacklogs.add(backlogId);
            } else {
              // Preserve a previously consumed retry when a queued mission becomes
              // stale before the next tick. Otherwise every base advance could
              // silently reset the retry counter and create an unbounded AI loop.
              const attempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
              if (attempt > 0) {
                const previous = transientFailures.get(backlogId) || [];
                previous.push({ baseSha: String(mission.base_sha || ""), attempt });
                transientFailures.set(backlogId, previous);
              }
            }
            continue;
          }
          excluded.add(backlogId);
          nonFailedBacklogs.add(backlogId);
          continue;
        }
        if (mission?.ai_correction_used === true &&
            mission?.ai_correction_version === TEST_AUTHORING_CORRECTION_VERSION) correctionAlreadyUsedBacklogs.add(backlogId);
        if (mission?.ai_assertion_correction_used === true &&
            mission?.ai_correction_version === TEST_AUTHORING_CORRECTION_VERSION) {
          assertionCorrectionAlreadyUsedBacklogs.add(backlogId);
        }
        const error = String(mission?.outcome?.error || "");
        const errorCode = error.split(":", 1)[0];
        // One narrowly scoped recovery is allowed for the known bounded-response
        // test-authoring failure. The original mission consumed its cross-SHA retry
        // before the test-only correction budget existed; requeue once on a newer
        // base so the executor can apply that independently persisted correction.
        const boundedResponseCorrectionRecovery = errorCode === "isolated_new_test_not_verified_pass" &&
          mission?.scope?.source_target_path === "scripts/intelligence-bounded-response.mjs" &&
          mission?.scope?.test_target_path === "scripts/intelligence-bounded-response.test.mjs" &&
          mission?.ai_correction_version !== TEST_AUTHORING_CORRECTION_VERSION &&
          mission.base_sha !== currentBaseSha;
        if (boundedResponseCorrectionRecovery) {
          // This is a separate one-shot correction budget, not another ordinary
          // generation retry. Record it independently so an older attempt=1
          // failure for the same backlog cannot suppress the correction recovery.
          correctionRecoveryBacklogs.add(backlogId);
          continue;
        }
        const failureClass = mission?.outcome?.failure_evidence?.failureClass;
        const assertionCorrectionRecovery = errorCode === "isolated_new_test_not_verified_pass" &&
          failureClass === "assertion" &&
          mission?.ai_correction_used === true &&
          mission?.ai_correction_version === TEST_AUTHORING_CORRECTION_VERSION &&
          mission?.ai_assertion_correction_used !== true &&
          !assertionCorrectionAlreadyUsedBacklogs.has(backlogId) &&
          syntaxEvidenceBacklogs.has(backlogId) &&
          mission.base_sha !== currentBaseSha;
        if (assertionCorrectionRecovery) {
          // Older executor versions shared one correction flag, so a syntax
          // recovery could suppress the separate assertion correction. Re-open
          // only that second, evidence-backed one-shot budget.
          assertionCorrectionRecoveryBacklogs.add(backlogId);
          continue;
        }
        const missionAttempt = Number.isSafeInteger(mission?.ai_request_attempt) ? mission.ai_request_attempt : 0;
        if (errorCode === "generated_test_contract_invalid" &&
            mission?.outcome?.provider_diagnostic?.reason === "node_test_import_missing_or_invalid") {
          const previousRecovery = nodeTestImportRecoveryAttempts.get(backlogId);
          if (mission?.ai_node_test_import_recovery_used === true || missionAttempt >= 3) {
            nodeTestImportRecoveryAttempts.set(backlogId, { blocked: true, attempt: missionAttempt });
            continue;
          }
          if (mission.base_sha !== currentBaseSha &&
              (!previousRecovery || missionAttempt > previousRecovery.attempt)) {
            // A missing/invalid Node test import is a generator contract failure,
            // not evidence that the source is broken. Permit one exact-base
            // regeneration on a newer SHA with an explicit import contract.
            nodeTestImportRecoveryAttempts.set(backlogId, {
              blocked: false, attempt: missionAttempt, retryAttempt: missionAttempt + 1
            });
            continue;
          }
        }
        if (errorCode === "generated_test_contract_invalid" &&
            mission?.outcome?.provider_diagnostic?.reason === "python_behavioral_test_required") {
          const previousRecovery = pythonTestContractRecoveryAttempts.get(backlogId);
          if (mission?.ai_python_test_contract_recovery_used === true || missionAttempt >= 2) {
            pythonTestContractRecoveryAttempts.set(backlogId, { blocked: true, attempt: missionAttempt });
            continue;
          }
          if (mission.base_sha !== currentBaseSha &&
              (!previousRecovery || missionAttempt > previousRecovery.attempt)) {
            // Retry this exact generator-contract failure once after the corrective generator is on a newer base.
            pythonTestContractRecoveryAttempts.set(backlogId, {
              blocked: false, attempt: missionAttempt, retryAttempt: missionAttempt + 1
            });
            continue;
          }
        }
        if (errorCode === "model_output_not_json") {
          const previousRecovery = modelOutputFormatRecoveryAttempts.get(backlogId);
          if (mission?.ai_correction_used === true || missionAttempt > 4) {
            modelOutputFormatRecoveryAttempts.set(backlogId, { blocked: true, attempt: missionAttempt });
            continue;
          }
          if ((missionAttempt === 3 || missionAttempt === 4) && mission.base_sha !== currentBaseSha &&
              (!previousRecovery || missionAttempt > previousRecovery.attempt)) {
            modelOutputFormatRecoveryAttempts.set(backlogId, {
              blocked: false, attempt: missionAttempt, retryAttempt: missionAttempt + 1
            });
            continue;
          }
        }
        if (errorCode === "generated_test_contract_invalid" &&
            mission?.outcome?.provider_diagnostic?.reason === "static_source_read_contract_required") {
          const previousRecovery = staticSourceContractRecoveryAttempts.get(backlogId);
          if (mission?.ai_correction_used === true || missionAttempt >= 3) {
            staticSourceContractRecoveryAttempts.set(backlogId, { blocked: true, attempt: missionAttempt });
            continue;
          }
          if (mission.base_sha !== currentBaseSha &&
              (!previousRecovery || missionAttempt > previousRecovery.attempt)) {
            staticSourceContractRecoveryAttempts.set(backlogId, {
              blocked: false, attempt: missionAttempt, retryAttempt: missionAttempt + 1
            });
            continue;
          }
        }
        if (errorCode === "model_diff_encoding_invalid") {
          const previousRecovery = diffEncodingRecoveryAttempts.get(backlogId);
          if (mission?.ai_correction_used === true || missionAttempt >= 2) {
            diffEncodingRecoveryAttempts.set(backlogId, { blocked: true, attempt: missionAttempt });
            continue;
          }
          if (mission.base_sha !== currentBaseSha &&
              (!previousRecovery || missionAttempt > previousRecovery.attempt)) {
            // A malformed model newline encoding is safely normalized by the
            // current generator. Permit one new request on a newer immutable SHA.
            diffEncodingRecoveryAttempts.set(backlogId, {
              blocked: false, attempt: missionAttempt, retryAttempt: Math.max(1, missionAttempt + 1)
            });
            continue;
          }
        }
        const testAuthoringPromptBudgetRecovery = errorCode === "ai_patch_request_out_of_scope" &&
          mission?.mode === "bounded_test_authoring" &&
          mission?.scope?.lane === "test_authoring" &&
          mission?.ai_correction_used === true &&
          mission?.ai_assertion_correction_used === true &&
          mission?.ai_correction_version !== TEST_AUTHORING_CORRECTION_VERSION &&
          isAllowedTestAuthoringSource(mission?.scope?.source_target_path) &&
          isAllowedTestAuthoringTarget(mission?.scope?.test_target_path) &&
          mission.base_sha !== currentBaseSha;
        if (testAuthoringPromptBudgetRecovery) {
          // A v3 correction duplicated the Node assertion contract and exceeded
          // the AI transport's 800-character objective bound. Reopen one budget
          // only for an allowlisted test-authoring mission on a newer SHA.
          correctionRecoveryBacklogs.add(backlogId);
          continue;
        }
        const nodeAssertApiCorrectionRecovery = errorCode === "isolated_new_test_not_verified_pass" &&
          mission?.outcome?.failure_evidence?.failureClass === "type_error" &&
          /assert\.notOk\s+is not a function/i.test(String(
            mission?.outcome?.failure_evidence?.stderrTail || ""
          ) + "\n" + String(mission?.outcome?.failure_evidence?.stdoutTail || "")) &&
          mission?.ai_correction_version !== TEST_AUTHORING_CORRECTION_VERSION &&
          mission.base_sha !== currentBaseSha;
        if (nodeAssertApiCorrectionRecovery) {
          // A known Chai-only assertion leaked into a Node assert/strict test.
          // Requeue once on the new immutable base with the v4 API contract and
          // an independent one-shot assertion-correction budget.
          correctionRecoveryBacklogs.add(backlogId);
          continue;
        }
        const syntaxCorrectionRecovery = ["isolated_new_test_not_verified_pass", "isolated_test_suite_failed"].includes(errorCode) &&
          mission?.outcome?.failure_evidence?.failureClass === "syntax" &&
          mission?.ai_correction_used !== true &&
          mission.base_sha !== currentBaseSha;
        if (syntaxCorrectionRecovery) {
          // The executor has a separate one-shot syntax correction. If a
          // prior cross-SHA generation retry consumed the ordinary retry,
          // preserve that correction opportunity on the next immutable base.
          correctionRecoveryBacklogs.add(backlogId);
          continue;
        }
        const staleBaseFailure = [
          "stale_mission_base_sha", "stale_base_sha", "invalid_checked_out_base_sha",
          "new_test_file_must_be_additive_from_line_one",
          "legacy_test_authoring_lane_retired"
        ].includes(errorCode);
        if (staleBaseFailure && mission.base_sha !== currentBaseSha) continue;
        if (TRANSIENT_RETRY_CODES.has(errorCode)) {
          const previous = transientFailures.get(backlogId) || [];
          previous.push({
            baseSha: String(mission.base_sha || ""),
            attempt: ["test_authoring_source_mapping_invalid", "pull request create failed"].includes(errorCode)
              ? Math.max(0, (Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0) - 1)
              : (Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0)
          });
          transientFailures.set(backlogId, previous);
          continue;
        }
        excluded.add(backlogId);
      } catch {}
    }
  }
  const retryAttempts = new Map();
  for (const [backlogId, failures] of transientFailures) {
    const latestAttempt = Math.max(...failures.map(failure => failure.attempt));
    const latestAttemptBases = failures
      .filter(failure => failure.attempt === latestAttempt)
      .map(failure => failure.baseSha);
    const baseChanged = latestAttemptBases.length > 0 &&
      latestAttemptBases.every(baseSha => baseSha !== currentBaseSha);
    if (latestAttempt < MAX_TRANSIENT_RETRIES && baseChanged && !nonFailedBacklogs.has(backlogId)) {
      // A newer immutable base plus a recognized one-shot recovery supersedes
      // older terminal records for the same backlog; otherwise one stale
      // permission failure can permanently mask a valid retry.
      excluded.delete(backlogId);
      retryAttempts.set(backlogId, latestAttempt + 1);
    } else {
      excluded.add(backlogId);
    }
  }
  for (const [backlogId, recovery] of diffEncodingRecoveryAttempts) {
    if (nonFailedBacklogs.has(backlogId) || correctionAlreadyUsedBacklogs.has(backlogId)) continue;
    if (recovery.blocked) {
      excluded.add(backlogId);
      continue;
    }
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, recovery.retryAttempt);
  }
  for (const [backlogId, recovery] of staticSourceContractRecoveryAttempts) {
    if (nonFailedBacklogs.has(backlogId) || correctionAlreadyUsedBacklogs.has(backlogId)) continue;
    if (recovery.blocked) {
      excluded.add(backlogId);
      continue;
    }
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, recovery.retryAttempt);
  }
  for (const [backlogId, recovery] of modelOutputFormatRecoveryAttempts) {
    if (nonFailedBacklogs.has(backlogId) || correctionAlreadyUsedBacklogs.has(backlogId)) continue;
    if (recovery.blocked) {
      excluded.add(backlogId);
      continue;
    }
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, recovery.retryAttempt);
  }
  for (const [backlogId, recovery] of nodeTestImportRecoveryAttempts) {
    if (nonFailedBacklogs.has(backlogId)) continue;
    if (recovery.blocked) {
      excluded.add(backlogId);
      continue;
    }
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, recovery.retryAttempt);
  }
  for (const [backlogId, recovery] of pythonTestContractRecoveryAttempts) {
    if (nonFailedBacklogs.has(backlogId)) continue;
    if (recovery.blocked) {
      excluded.add(backlogId);
      continue;
    }
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, recovery.retryAttempt);
  }
  for (const backlogId of correctionRecoveryBacklogs) {
    // Never resurrect completed/active work or a correction that was already used.
    if (nonFailedBacklogs.has(backlogId) || correctionAlreadyUsedBacklogs.has(backlogId)) continue;
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, 1);
  }
  for (const backlogId of assertionCorrectionRecoveryBacklogs) {
    if (nonFailedBacklogs.has(backlogId) || assertionCorrectionAlreadyUsedBacklogs.has(backlogId)) continue;
    excluded.delete(backlogId);
    retryAttempts.set(backlogId, 1);
  }
  return {
    excludedBacklogIds: excluded,
    retryAttempts,
    correctionRecoveryBacklogs,
    assertionCorrectionRecoveryBacklogs,
    nodeTestImportRecoveryBacklogs: new Set([...nodeTestImportRecoveryAttempts]
      .filter(([, recovery]) => !recovery.blocked).map(([backlogId]) => backlogId)),
    pythonTestContractRecoveryBacklogs: new Set([...pythonTestContractRecoveryAttempts]
      .filter(([, recovery]) => !recovery.blocked).map(([backlogId]) => backlogId))
  };
}

function summarizeCandidateEligibility(backlog = []) {
  const items = Array.isArray(backlog) ? backlog : [];
  const testCandidates = items.filter(item => /^test_coverage_[a-f0-9]{12}$/.test(String(item?.id || "")));
  return {
    backlog_items: items.length,
    test_coverage_candidates: testCandidates.length,
    eligible_candidates: testCandidates.filter(item =>
      isAllowedTestAuthoringTarget(item?.targetPath) &&
      isAllowedTestAuthoringSource(item?.sourcePath) &&
      typeof item.sourceHasExports === "boolean").length,
    rejected: testCandidates.slice(0, 20).map(item => ({
      backlog_id: String(item.id).slice(0, 100),
      source_path: typeof item.sourcePath === "string" ? item.sourcePath.slice(0, 240) : null,
      target_path: typeof item.targetPath === "string" ? item.targetPath.slice(0, 240) : null,
      source_has_exports: item.sourceHasExports === true,
      source_path_allowed: isAllowedTestAuthoringSource(item.sourcePath),
      target_path_allowed: isAllowedTestAuthoringTarget(item.targetPath)
    }))
  };
}

export function enqueueNextSelfEvolutionTestMission({ assessment, baseSha } = {}) {
  if (!assessment || assessment.mode !== "read_only_self_evolution_assessment" ||
      !Array.isArray(assessment.backlog) || !/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    return { queued: false, reason: "assessment_or_base_sha_invalid" };
  }
  const eligible = assessment.backlog.filter(item =>
    /^test_coverage_[a-f0-9]{12}$/.test(String(item?.id || "")) &&
    isAllowedTestAuthoringTarget(item?.targetPath) &&
    isAllowedTestAuthoringSource(item?.sourcePath) &&
    typeof item.sourceHasExports === "boolean");
  const persisted = persistedBacklogState(baseSha);
  const plan = planNextSelfEvolutionMission(eligible, {
    assessmentDigest: String(assessment.digest || ""), baseSha,
    excludedBacklogIds: [...persisted.excludedBacklogIds]
  });
  const selected = plan.selected;
  const aiAssisted = selected?.lane === "ai_assisted" && selected.requiresAI === true;
  const deterministicPython = selected?.lane === "deterministic_python_static_contract" &&
    selected.requiresAI === false && selected.deterministicPythonStaticContract === true;
  const deterministicStaticSource = selected?.lane === "deterministic_static_source_contract" &&
    selected.requiresAI === false && selected.sourceHasExports === false &&
    selected.deterministicStaticSourceContract === true &&
    typeof selected.sourcePath === "string" && selected.sourcePath.endsWith(".mjs");
  if ((!aiAssisted && !deterministicPython && !deterministicStaticSource) ||
      !isAllowedTestAuthoringTarget(selected.targetPath) ||
      !isAllowedTestAuthoringSource(selected.sourcePath)) {
    return {
      queued: false, reason: selected?.reason || "no_eligible_test_authoring_candidate",
      plan_status: plan.status, eligibility: summarizeCandidateEligibility(assessment.backlog),
      persisted: {
        excluded_backlog_count: persisted.excludedBacklogIds.size,
        retryable_backlog_count: persisted.retryAttempts.size
      },
      selected: selected ? {
        backlog_id: selected.backlogId, lane: selected.lane,
        requires_ai: selected.requiresAI, executable: selected.executable,
        reason: selected.reason
      } : null
    };
  }
  const mission = {
    schema_version: 1, id: selected.id, backlog_id: selected.backlogId,
    source: "github_native_self_evolution_test_authoring", created_at: new Date().toISOString(),
    base_sha: baseSha, objective: selected.objective, mode: "bounded_test_authoring",
    ai_required: selected.requiresAI, d1_required: false,
    authoring_mode: deterministicPython
      ? "deterministic_no_ai_static_contract"
      : deterministicStaticSource
        ? "deterministic_no_ai_static_source_contract"
        : "workers_ai_test_authoring",
    ...(aiAssisted ? { ai_correction_version: TEST_AUTHORING_CORRECTION_VERSION } : {}),
    ...(aiAssisted && persisted.pythonTestContractRecoveryBacklogs.has(selected.backlogId)
      ? {
          ai_request_attempt: persisted.retryAttempts.get(selected.backlogId),
          ai_python_test_contract_recovery_used: true
        }
      : {}),
    ...(aiAssisted && persisted.nodeTestImportRecoveryBacklogs.has(selected.backlogId)
      ? {
          ai_request_attempt: persisted.retryAttempts.get(selected.backlogId),
          ai_correction_used: false,
          ai_syntax_correction_used: false,
          ai_assertion_correction_used: false,
          ai_node_test_import_recovery_used: true
        }
      : {}),
    ...(aiAssisted && (persisted.correctionRecoveryBacklogs.has(selected.backlogId) ||
        persisted.assertionCorrectionRecoveryBacklogs.has(selected.backlogId))
      ? {
          // A new immutable-base mission gets fresh, independently bounded
          // correction opportunities. Prior mission markers remain in history.
          ai_correction_used: false,
          ai_syntax_correction_used: false,
          ai_assertion_correction_used: false
        }
      : {}),
    ...(aiAssisted && persisted.retryAttempts.has(selected.backlogId)
      ? { ai_request_attempt: persisted.retryAttempts.get(selected.backlogId) }
      : {}),
    scope: {
      lane: "test_authoring", source_target_path: selected.sourcePath,
      test_target_path: selected.targetPath,
      ...(deterministicPython ? { deterministic_python_static_contract: true } : {}),
      ...(deterministicStaticSource ? {
        deterministic_static_source_contract: true, source_has_exports: false
      } : {}),
      allowed_actions: ["inspect_repository", "propose_code_patch", "run_repository_tests"],
      forbidden: ["existing_source_file_changes", "arbitrary_file_writes", "merge", "deployment", "secret_access", "arbitrary_shell", "d1_access"]
    },
    status: "queued"
  };
  const queued = enqueueGithubNativeMission(mission);
  return { queued: true, mission_id: mission.id, backlog_id: mission.backlog_id,
    target_path: selected.targetPath, queue_path: queued.path };
}

if (process.argv[1]?.endsWith("intelligence-self-evolution-queue-bridge.mjs")) {
  const assessmentPath = process.argv[2];
  if (!assessmentPath) throw new Error("assessment_path_required");
  const assessment = JSON.parse(readFileSync(assessmentPath, "utf8"));
  const { execFileSync } = await import("node:child_process");
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
  process.stdout.write(JSON.stringify(enqueueNextSelfEvolutionTestMission({ assessment, baseSha }), null, 2) + "\n");
}
