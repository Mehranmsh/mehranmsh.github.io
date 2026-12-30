/**
 * Convert one high-confidence, path-scoped diagnostic group into a bounded
 * D1-free inspection task. This records provenance; it does not patch code.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { runGithubNativeIntelligenceTick } from "./intelligence-github-native-tick.mjs";
import { isAllowedInspectionPath, isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedUIAIPatchTarget, isAllowedControlPlaneRecoveryTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { createGithubNativeTask, enqueueGithubNativeTask, hasQueuedGithubNativeTasks, MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE } from "./intelligence-github-native-task-queue.mjs";
import { isExactTestFailureCode, isTestAuthoringFailureCode } from "./intelligence-test-failure-policy.mjs";

// Keep producer paths identical to the queue envelope allowlist.
function isQueueInspectionPath(path) {
  return isAllowedInspectionPath(path) &&
    !path.split("/").some(part => !part || part === "." || part === "..");
}

function isEligibleRepairDiagnosticTarget(path) {
  return isAllowedAIPatchTarget(path) ||
    isAllowedUIAIPatchTarget(path) ||
    isAllowedControlPlaneRecoveryTarget(path);
}

// Recent mission failures retain their wrapper code for identity, while the
// failureCode is the actionable diagnostic that must drive repair routing.
function diagnosticTargetCode(item) {
  const code = typeof item?.code === "string" ? item.code : "";
  const failureCode = item?.failureCode;
  return code === "recent_github_native_mission_failure" &&
    typeof failureCode === "string" && /^[a-z0-9_]{1,80}$/.test(failureCode)
    ? failureCode : code;
}

function buildDiagnosticReferenceEvidence(referenceFinding) {
  return referenceFinding ? {
    ...(typeof referenceFinding.referencedTargetPath === "string" ? { referencedTargetPath: referenceFinding.referencedTargetPath } : {}),
    ...(typeof referenceFinding.referenceSource === "string" ? { referenceSource: referenceFinding.referenceSource } : {}),
    ...(referenceFinding.referenceKind === "import" || referenceFinding.referenceKind === "url" ? { referenceKind: referenceFinding.referenceKind } : {}),
    ...(typeof referenceFinding.referenceTag === "string" ? { referenceTag: referenceFinding.referenceTag } : {}),
    ...(typeof referenceFinding.referenceAttribute === "string" ? { referenceAttribute: referenceFinding.referenceAttribute } : {}),
    ...(Number.isSafeInteger(referenceFinding.referenceIndex) ? { referenceIndex: referenceFinding.referenceIndex } : {}),
    ...(Number.isSafeInteger(referenceFinding.inlineStyleIndex) ? { inlineStyleIndex: referenceFinding.inlineStyleIndex } : {}),
    ...(Number.isSafeInteger(referenceFinding.inlineScriptIndex) ? { inlineScriptIndex: referenceFinding.inlineScriptIndex } : {}),
    ...(typeof referenceFinding.inlineScriptSha256 === "string" ? { inlineScriptSha256: referenceFinding.inlineScriptSha256 } : {}),
    ...(typeof referenceFinding.scriptModule === "boolean" ? { scriptModule: referenceFinding.scriptModule } : {}),
    ...(Number.isSafeInteger(referenceFinding.controlIndex) ? { controlIndex: referenceFinding.controlIndex } : {}),
    ...(typeof referenceFinding.controlTag === "string" ? { controlTag: referenceFinding.controlTag } : {}),
    ...(referenceFinding.controlId === null || typeof referenceFinding.controlId === "string" ? { controlId: referenceFinding.controlId } : {}),
    ...(typeof referenceFinding.controlSourceSha256 === "string" ? { controlSourceSha256: referenceFinding.controlSourceSha256 } : {})
  } : {};
}

/**
 * Replays a completed idempotent triage task through the workflow's existing
 * generic-result recovery slot. The persisted task remains completed; only
 * the output ordering changes so its exact stored result is consumed first.
 */
export function prioritizeCompletedTriageTask(result = {}) {
  const taskIds = Array.isArray(result.task_ids) ? result.task_ids : [];
  const statuses = Array.isArray(result.statuses) ? result.statuses : [];
  const triageIds = Array.isArray(result.repair_failure_triage_task_ids)
    ? result.repair_failure_triage_task_ids
    : (typeof result.repair_failure_triage_task_id === "string" ? [result.repair_failure_triage_task_id] : []);
  const triageStatuses = Array.isArray(result.repair_failure_triage_statuses)
    ? result.repair_failure_triage_statuses
    : [result.repair_failure_triage_status];
  const completedTriageIds = triageIds.filter((id, index) => triageStatuses[index] === "completed");
  if (!completedTriageIds.length) return result;
  const completedSet = new Set(completedTriageIds);
  const remaining = taskIds
    .map((id, index) => ({ id, status: statuses[index] }))
    .filter(task => typeof task.id === "string" && !completedSet.has(task.id));
  // Do not let a completed triage replay occupy the only task slot while
  // another diagnostic or triage batch is still queued or leased.
  const pendingOperationalRisk = Array.isArray(result.operational_risk_statuses) &&
    result.operational_risk_statuses.some(status => ["queued", "leased"].includes(status));
  if (remaining.some(task => ["queued", "leased"].includes(task.status)) ||
      pendingOperationalRisk || hasQueuedGithubNativeTasks()) return result;
  return {
    ...result,
    task_ids: [...completedTriageIds, ...remaining.map(task => task.id)],
    statuses: [...completedTriageIds.map(() => "completed"), ...remaining.map(task => task.status)]
  };
}

export function buildDiagnosticInspectionTask({ diagnostics, runId } = {}) {
  if (!/^[0-9]{1,24}$/.test(String(runId || ""))) return { queued: false, reason: "invalid_run_id" };
  const baseSha = diagnostics?.baseSha || "";
  if (!/^[a-f0-9]{40}$/.test(baseSha)) return { queued: false, reason: "invalid_base_sha" };
  const operationalRiskPaths = {
    legacy_worker_automatic_ai_enabled_in_config: "wrangler.jsonc",
    legacy_worker_d1_binding_configured: "wrangler.jsonc",
    legacy_worker_scheduled_handler_d1_dependency: "worker.js"
  };
  const operationalRisks = Array.isArray(diagnostics?.operationalRisks)
    ? diagnostics.operationalRisks.filter(risk =>
        operationalRiskPaths[risk?.code] === risk?.path)
    : [];
  const riskResults = [];
  for (const risk of operationalRisks) {
    const task = createGithubNativeTask({
      id: "risk-" + runId + "-" + risk.code.replaceAll("_", "-"),
      idempotency_key: "risk:" + baseSha + ":" + createHash("sha256").update(risk.code).digest("hex").slice(0, 16),
      title: "Inspect legacy operational risk " + risk.code,
      objective: "Read-only inspection of a fixed legacy configuration risk at the exact base SHA.",
      action_type: "inspect_legacy_operational_risk",
      payload: { riskCode: risk.code, path: risk.path },
      base_sha: baseSha, max_attempts: 2
    });
    riskResults.push(enqueueGithubNativeTask(task));
  }
  const groups = Array.isArray(diagnostics?.findingGroups) ? diagnostics.findingGroups : [];
  // Reproduce failed isolated repair tests at the exact diagnostic SHA.
  const repairFailureGroups = groups.filter(group =>
    Array.isArray(group.failureCodes) &&
    group.failureCodes.some(isExactTestFailureCode) &&
    Array.isArray(group.findingTargets) &&
    group.findingTargets.some(item =>
      item?.targetKind === "test" && typeof item.targetPath === "string" &&
      isQueueInspectionPath(item.targetPath) &&
      (/^scripts\/.+\.test\.(?:mjs|js|cjs|ts)$/.test(item.targetPath) ||
        /^(?:ai-singer|engine|scripts)\/test_[A-Za-z0-9_]+\.py$/.test(item.targetPath))) &&
    (group.failureCodes.some(code => code === "repository_tests_failed" || code === "unclassified_test_failure" || code === "isolated_repair_tests_failed") ||
      group.findingTargets.some(item =>
        item?.targetKind === "source" &&
        typeof item.targetPath === "string" &&
        isQueueInspectionPath(item.targetPath) &&
        /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/.test(item.targetPath) &&
        !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(item.targetPath) &&
        !/(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(item.targetPath))));
  const latestFailureTime = group => Math.max(0, ...(group.findingTargets || [])
    .filter(item => item?.targetKind === "test" &&
      isExactTestFailureCode(item?.failureCode))
    .map(item => Date.parse(item.failureObservedAt || "") || 0));
  // Process exact failures newest-first. If the newest failure already has an
  // idempotent queued/completed task, continue to the next group so it cannot
  // starve sibling failures on the same base SHA.
  const repairFailureCandidates = [...repairFailureGroups].sort((a, b) =>
    latestFailureTime(b) - latestFailureTime(a) ||
    a.rootCauseKey.localeCompare(b.rootCauseKey));
  let repairFailureTriage = null;
  const repairFailureTriages = [];
  for (const repairFailureCandidate of repairFailureCandidates) {
    // The resolver accepts one canonical root-cause identity for this staged
    // lane; clustering labels must not make an otherwise valid reproduction
    // silently fail provenance validation.
    const rootCauseKey = "repair_test_verification";
    const testFailureTargets = repairFailureCandidate.findingTargets
      .filter(item => item?.targetKind === "test" &&
        (isExactTestFailureCode(item?.failureCode) ||
          (repairFailureCandidate.failureCodes.length === 1 &&
            isExactTestFailureCode(repairFailureCandidate.failureCodes[0]))))
      .filter(item => typeof item.targetPath === "string" && isQueueInspectionPath(item.targetPath) &&
        (/^scripts\/.+\.test\.(?:mjs|js|cjs|ts)$/.test(item.targetPath) ||
          /^(?:ai-singer|engine|scripts)\/test_[A-Za-z0-9_]+\.py$/.test(item.targetPath)));
    const selectedTestFailure = testFailureTargets.length
      ? [...testFailureTargets].sort((a, b) =>
          (Date.parse(b.failureObservedAt || "") || 0) -
            (Date.parse(a.failureObservedAt || "") || 0) ||
          a.targetPath.localeCompare(b.targetPath))[0]
      : null;
    if (!selectedTestFailure) continue;
    const testTargetPath = selectedTestFailure.targetPath;
    const failureCode = selectedTestFailure.failureCode ||
      (repairFailureCandidate.failureCodes.length === 1 ? repairFailureCandidate.failureCodes[0] : "");
    const sourceCandidatePaths = [...new Set((Array.isArray(selectedTestFailure.sourceCandidatePaths) ? selectedTestFailure.sourceCandidatePaths : [])
      .filter(path => typeof path === "string" && isQueueInspectionPath(path) &&
        /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/.test(path) && !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(path) &&
        !/(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(path)))].sort().slice(0, 240);
    const sourceTargetPath = ["isolated_repair_tests_failed", "unclassified_test_failure"].includes(failureCode)
      ? repairFailureCandidate.findingTargets.find(item =>
          item?.targetKind === "source" &&
          (item?.failureCode === failureCode ||
            (repairFailureCandidate.failureCodes.length === 1 &&
              repairFailureCandidate.failureCodes[0] === failureCode)) &&
          typeof item.targetPath === "string" && isQueueInspectionPath(item.targetPath) &&
          /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/.test(item.targetPath) &&
          !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(item.targetPath) &&
          !/(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(item.targetPath))?.targetPath
      : undefined;
    const sourceCandidateBatches = sourceCandidatePaths.length
      ? Array.from({ length: Math.ceil(sourceCandidatePaths.length / 40) }, (_, index) =>
          sourceCandidatePaths.slice(index * 40, index * 40 + 40))
      : [[]];
    const candidateResults = [];
    for (let batchIndex = 0; batchIndex < sourceCandidateBatches.length; batchIndex += 1) {
      const batchPaths = sourceCandidateBatches[batchIndex];
      const truncated = Number.isSafeInteger(selectedTestFailure.sourceCandidatePathsTruncated) &&
        selectedTestFailure.sourceCandidatePathsTruncated > 0
        ? selectedTestFailure.sourceCandidatePathsTruncated : 0;
      const taskId = sourceCandidateBatches.length === 1
        ? "repair-failure-repro-" + runId
        : "repair-failure-repro-" + runId + "-b" + (batchIndex + 1);
      const identity = {
        rootCauseKey, failureCode, testTargetPath,
        sourceTargetPath: sourceTargetPath || null,
        sourceCandidatePaths: batchPaths,
        sourceCandidatePathsTruncated: truncated
      };
      const task = createGithubNativeTask({
        id: taskId,
        idempotency_key: "repair-failure-reproduction:" + baseSha + ":" +
          createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 20),
        title: sourceCandidateBatches.length > 1
          ? "Reproduce exact-SHA test failure; inspect source batch " + (batchIndex + 1) + " of " + sourceCandidateBatches.length
          : "Reproduce exact-SHA historical test failure",
        objective: "Run only the exact allowlisted failing test file read-only at the diagnostic base SHA; preserve the distinction between repository-suite and isolated-repair failures.",
        action_type: "diagnostic_finding_inspection",
        payload: { paths: [testTargetPath], diagnostic: {
          rootCauseKey,
          failureCodes: [failureCode],
          findingCodes: ["recent_github_native_mission_failure"],
          severity: "medium",
          digest: createHash("sha256").update(JSON.stringify({
            baseSha, ...identity
          })).digest("hex"),
          testTargetPath,
          ...(sourceTargetPath ? { sourceTargetPath } : {}),
          ...(batchPaths.length ? { sourceCandidatePaths: batchPaths } : {}),
          ...(truncated ? { sourceCandidatePathsTruncated: truncated } : {})
        } },
        base_sha: baseSha,
        max_attempts: 1
      });
      const result = enqueueGithubNativeTask(task);
      candidateResults.push(result);
      repairFailureTriages.push(result);
      if (!repairFailureTriage || (result.created && !repairFailureTriage.created)) {
        repairFailureTriage = result;
      }
      if (!result.created && !result.duplicate) break;
    }
    if (candidateResults.some(result => result.created)) break;
    if (candidateResults.length && candidateResults.every(result => result.duplicate)) continue;
    if (candidateResults.length) break;
  }
  const deterministicCodes = new Set([
    "standalone_debugger_statement", "single_trailing_whitespace_line",
    "single_standalone_console_debug", "single_standalone_console_log",
    "single_standalone_console_info", "single_standalone_console_warn",
    "single_standalone_console_error"
  ]);
  const importRepairCodes = new Set(["relative_import_target_missing", "protected_relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing"]);
  const jsonRepairCodes = new Set(["repository_json_invalid"]);
  const htmlCssRepairCodes = new Set(["css_asset_target_missing", "html_script_target_missing", "embedded_html_script_syntax_invalid"]);
  const htmlControlRepairCode = "html_control_accessible_name_missing";
  const nonSourceFailureCodes = new Set([
    "unclassified_repair_failure", "unclassified_test_failure", "repository_tests_failed", "recent_github_native_mission_failure",
    "protected_relative_import_target_missing", "html_media_target_missing",
    "isolated_repair_tests_failed", "isolated_test_authoring_failed",
    "task_checks_failed", "executor_error", "provider_error", "provider_not_configured",
    "test_authoring_stale_base_sha", "stale_repair_mission_base", "legacy_test_authoring_lane_retired",
    "queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable",
    "queue_scan_limit_exceeded", "queue_json_corrupt", "queue_status_mismatch",
    "failed_mission_inventory_truncated", "failed_mission_inventory_unreadable",
    "source_scan_limit_exceeded", "repository_scan_incomplete",
    "repair_isolation_contract_broken", "ai_budget_policy_invalid",
    "github_native_workflow_invalid", "workflow_yaml_invalid", "wrangler_config_invalid",
    "high_frequency_worker_cron", "critical_path_missing"
  ]);
  const recoveryDiagnosticCodes = new Set([
    "queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable",
    "queue_scan_limit_exceeded", "queue_json_corrupt", "queue_status_mismatch",
    "failed_mission_inventory_truncated", "failed_mission_inventory_unreadable",
    "source_scan_limit_exceeded", "repository_scan_incomplete",
    "repair_isolation_contract_broken", "ai_budget_policy_invalid",
    "github_native_workflow_invalid", "workflow_yaml_invalid", "wrangler_config_invalid",
    "high_frequency_worker_cron", "critical_path_missing",
    "protected_source_syntax_invalid", "protected_relative_import_target_missing"
  ]);
  const isEligibleFindingTarget = (code, path) => recoveryDiagnosticCodes.has(code)
    ? isAllowedControlPlaneRecoveryTarget(path)
    : isEligibleRepairDiagnosticTarget(path);
  const eligibleGroups = groups.filter(group =>
    // Test-authoring failures belong to their own lane and cannot establish a source defect.
    !(Array.isArray(group.failureCodes) && group.failureCodes.includes("isolated_test_authoring_failed")) &&
    ["critical", "high", "medium", "low"].includes(group.maxSeverity) &&
    Array.isArray(group.affectedTargets) &&
    group.affectedTargets.some(path => isQueueInspectionPath(path))
  );
  // Syntax is verified first. Otherwise permit only exact-path findings for
  // deterministic cleanup rules; unsupported medium findings remain inspect-only.
  const hasExactTarget = (group, code, extensionPattern = null, pathAllowed = isQueueInspectionPath) =>
    (group.findingTargets || []).some(item =>
      diagnosticTargetCode(item) === code && typeof item.targetPath === "string" &&
      isQueueInspectionPath(item.targetPath) && pathAllowed(item.targetPath) &&
      !isTestSourcePath(item.targetPath) &&
      (!extensionPattern || extensionPattern.test(item.targetPath)));
  const candidateGroups = eligibleGroups.filter(group => {
    // Isolated repair-test failures have a dedicated exact-test reproduction lane.
    // Avoid enqueueing the same source finding a second time as a generic repair task.
    if (Array.isArray(group.failureCodes) &&
        group.failureCodes.includes("isolated_repair_tests_failed")) return false;
    const targets = Array.isArray(group.findingTargets) ? group.findingTargets : [];
    const targetCodes = [...new Set(targets.map(diagnosticTargetCode)
      .filter(code => typeof code === "string" && /^[a-z0-9_:-]{1,100}$/.test(code)))];
    const codes = targetCodes.length ? targetCodes :
      (Array.isArray(group.findingCodes) ? group.findingCodes : []);
    const hasSyntax = codes.includes("critical_source_syntax_invalid") &&
      hasExactTarget(group, "critical_source_syntax_invalid", /\.(?:mjs|js|cjs|py)$/i, isAllowedAIPatchTarget);
    const hasJson = codes.some(code => jsonRepairCodes.has(code) && hasExactTarget(group, code, /\.json$/i, isAllowedAIPatchTarget));
    const hasImport = codes.some(code => importRepairCodes.has(code) && targets.some(item =>
      diagnosticTargetCode(item) === code && typeof item.targetPath === "string" &&
      isQueueInspectionPath(item.targetPath) &&
      (code === "protected_relative_import_target_missing"
        ? isAllowedControlPlaneRecoveryTarget(item.targetPath)
        : isAllowedAIPatchTarget(item.targetPath)) && !isTestSourcePath(item.targetPath) &&
      (code.startsWith("python_") ? /\.py$/i.test(item.targetPath) : /\.(?:mjs|js|cjs)$/.test(item.targetPath)) &&
      typeof item.missingSpecifier === "string"));
    const hasHtmlControl = codes.includes(htmlControlRepairCode) && targets.some(item =>
      diagnosticTargetCode(item) === htmlControlRepairCode && typeof item.targetPath === "string" &&
      isQueueInspectionPath(item.targetPath) && isAllowedUIAIPatchTarget(item.targetPath) && /\.html$/i.test(item.targetPath) &&
      Number.isSafeInteger(item.controlIndex) && item.controlIndex > 0 &&
      typeof item.controlTag === "string" && /^[a-f0-9]{64}$/.test(String(item.controlSourceSha256 || "")));
    const hasHtmlCss = codes.some(code => htmlCssRepairCodes.has(code) &&
      (code === "css_asset_target_missing"
        ? targets.some(item => diagnosticTargetCode(item) === code && item.referenceKind === "import" &&
            typeof item.targetPath === "string" && isQueueInspectionPath(item.targetPath) && isAllowedUIAIPatchTarget(item.targetPath) &&
            /\.(?:html|css)$/i.test(item.targetPath) &&
            typeof item.referencedTargetPath === "string" && typeof item.referenceSource === "string" &&
            Number.isSafeInteger(item.referenceIndex) && item.referenceIndex > 0)
        : hasExactTarget(group, code, /\.(?:html|css)$/i, isAllowedUIAIPatchTarget)));
    const hasDeterministic = codes.some(code => deterministicCodes.has(code) && hasExactTarget(group, code, null, path => isAllowedPatchPath(path) && !isTestSourcePath(path)));
    const hasGenericPathFinding = targets.some(item => {
      const code = diagnosticTargetCode(item);
      return typeof code === "string" &&
        /^[a-z0-9_:-]{1,100}$/.test(code) &&
        !code.startsWith("ai_") && !code.startsWith("repair_") &&
        !nonSourceFailureCodes.has(code) &&
        ![...deterministicCodes, ...importRepairCodes, ...jsonRepairCodes, ...htmlCssRepairCodes,
          "critical_source_syntax_invalid", htmlControlRepairCode, "unknown"].includes(code) &&
        ["critical", "high", "medium", "low"].includes(item.severity) &&
        typeof item.targetPath === "string" && isQueueInspectionPath(item.targetPath) &&
        isEligibleRepairDiagnosticTarget(item.targetPath) && !isTestSourcePath(item.targetPath);
    });
    const hasRecoveryFinding = targets.some(item => {
      const code = diagnosticTargetCode(item);
      return recoveryDiagnosticCodes.has(code) && typeof item.targetPath === "string" &&
        isQueueInspectionPath(item.targetPath) && isAllowedControlPlaneRecoveryTarget(item.targetPath) &&
        !isTestSourcePath(item.targetPath);
    });
    return hasSyntax || hasJson || hasImport || hasHtmlControl || hasHtmlCss ||
      hasDeterministic || hasGenericPathFinding || hasRecoveryFinding;
  });
  // Rotate across every actionable root-cause group so a persistent finding
  // cannot starve sibling groups in the same repair category.
  const candidate = candidateGroups.length
    ? candidateGroups[Number(BigInt(runId) % BigInt(candidateGroups.length))]
    : null;
  // Test-authoring failures and unsupported high-severity groups are not
  // application-source repair findings. Their own lanes own those outcomes;
  // routing them here creates inspection tasks that can never authorize a patch.
  if (!candidate) return {
    queued: riskResults.some(result => result.created),
    reason: "no_actionable_path_scoped_finding",
    operational_risks_considered: operationalRisks.length,
    operational_risk_tasks_queued: riskResults.filter(result => result.created).length,
    operational_risk_task_ids: riskResults.map(result => result.taskId),
    operational_risk_statuses: riskResults.map(result => result.status),
    repair_failure_triage_queued: repairFailureTriages.some(result => result.created),
    repair_failure_triage_duplicate: repairFailureTriages.length > 0 && repairFailureTriages.every(result => result.duplicate),
    repair_failure_triage_task_id: repairFailureTriage?.taskId || null,
    repair_failure_triage_status: repairFailureTriage?.status || null,
    repair_failure_triage_task_ids: repairFailureTriages.map(result => result.taskId).filter(Boolean),
    repair_failure_triage_statuses: repairFailureTriages.map(result => result.status)
  };
  const rawFindingCodes = [...new Set((candidate.findingCodes || []).filter(code => /^[a-z0-9_:-]{1,100}$/.test(code)))];
  const failureCodes = [...new Set((candidate.failureCodes || []).filter(code => /^[a-z0-9_:-]{1,100}$/.test(code)))];
  const testAuthoringFailure = failureCodes.some(isTestAuthoringFailureCode);
  const findingCodes = testAuthoringFailure ? rawFindingCodes : [...new Set(
    (candidate.findingTargets || []).map(diagnosticTargetCode)
      .filter(code => typeof code === "string" && /^[a-z0-9_:-]{1,100}$/.test(code))
  )];
  if (!findingCodes.length) findingCodes.push(...rawFindingCodes);
  const controlFindingCandidates = (candidate.findingTargets || []).filter(item =>
    diagnosticTargetCode(item) === htmlControlRepairCode && typeof item.targetPath === "string" &&
    isQueueInspectionPath(item.targetPath) && /\.html$/i.test(item.targetPath) &&
    Number.isSafeInteger(item.controlIndex) && item.controlIndex > 0 &&
    typeof item.controlTag === "string" && /^[a-f0-9]{64}$/.test(String(item.controlSourceSha256 || "")));
  const selectedControlFinding = controlFindingCandidates.length
    ? controlFindingCandidates[Number(BigInt(runId) % BigInt(controlFindingCandidates.length))] : null;
  // Select only a code that has its own exact, extension-valid target evidence.
  // A clustered unsupported code must never shadow a later actionable code.
  const syntaxFinding = findingCodes.includes("critical_source_syntax_invalid") &&
    hasExactTarget(candidate, "critical_source_syntax_invalid", /\.(?:mjs|js|cjs|py)$/);
  const jsonFinding = findingCodes.includes("repository_json_invalid") &&
    hasExactTarget(candidate, "repository_json_invalid", /\.json$/i);
  const htmlCssCode = findingCodes.find(code => htmlCssRepairCodes.has(code) &&
    (code === "css_asset_target_missing"
      ? (candidate.findingTargets || []).some(item => diagnosticTargetCode(item) === code &&
          item.referenceKind === "import" && typeof item.targetPath === "string" &&
          isQueueInspectionPath(item.targetPath) && /\.(?:html|css)$/i.test(item.targetPath) &&
          typeof item.referencedTargetPath === "string" && typeof item.referenceSource === "string" &&
          Number.isSafeInteger(item.referenceIndex) && item.referenceIndex > 0)
      : hasExactTarget(candidate, code, /\.html$/i)));
  const autoHtmlCode = ["html_script_target_missing", "embedded_html_script_syntax_invalid"]
    .find(code => findingCodes.includes(code) && hasExactTarget(candidate, code, /\.html$/i));
  const htmlControlCode = selectedControlFinding ? htmlControlRepairCode : null;
  const deterministicCode = findingCodes.find(code => [
    "standalone_debugger_statement", "single_trailing_whitespace_line",
    "single_standalone_console_debug", "single_standalone_console_log",
    "single_standalone_console_info", "single_standalone_console_warn",
    "single_standalone_console_error"
  ].includes(code) && hasExactTarget(candidate, code));
  const genericFindingCode = [...new Set((candidate.findingTargets || []).map(diagnosticTargetCode))].find(code =>
    /^[a-z0-9_:-]{1,100}$/.test(code) &&
    ![...deterministicCodes, ...importRepairCodes, ...jsonRepairCodes, ...htmlCssRepairCodes,
      "critical_source_syntax_invalid", htmlControlRepairCode, "unknown"].includes(code) &&
    (!nonSourceFailureCodes.has(code) || recoveryDiagnosticCodes.has(code) || code === "html_media_target_missing") &&
    !code.startsWith("ai_") && !code.startsWith("repair_") &&
    (candidate.findingTargets || []).some(item => diagnosticTargetCode(item) === code &&
      ["critical", "high", "medium", "low"].includes(item.severity) &&
      typeof item.targetPath === "string" && isQueueInspectionPath(item.targetPath) &&
      isEligibleFindingTarget(code, item.targetPath) && !isTestSourcePath(item.targetPath) &&
      !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/i.test(item.targetPath)));
  const importFindings = (candidate.findingTargets || []).filter(item =>
    importRepairCodes.has(diagnosticTargetCode(item)) && typeof item?.targetPath === "string" &&
    isQueueInspectionPath(item.targetPath) &&
    (diagnosticTargetCode(item).startsWith("python_") ? /\.py$/i.test(item.targetPath) : /\.(?:mjs|js|cjs)$/.test(item.targetPath)) &&
    typeof item?.missingSpecifier === "string");
  const importCode = importFindings.length ? diagnosticTargetCode(importFindings[0]) : undefined;
  // Repairable lanes must win over inspection-only HTML/CSS findings in a
  // mixed root-cause group; otherwise a manual-review code can shadow a
  // deterministic, AI-assisted, or create-file mission indefinitely.
  const exactCode = syntaxFinding ? "critical_source_syntax_invalid" :
    (jsonFinding ? "repository_json_invalid" :
      (autoHtmlCode || deterministicCode || importCode || htmlControlCode || htmlCssCode || genericFindingCode));
  // A diagnostic cluster can contain several finding classes. Once one exact
  // code is selected, apply only that class's target validator; intersecting
  // syntax and JSON suffix rules would otherwise make every target impossible.
  const selectedSyntaxFinding = exactCode === "critical_source_syntax_invalid";
  const selectedJsonFinding = exactCode === "repository_json_invalid";
  const selectedHtmlCssFinding = ["css_asset_target_missing", "html_media_target_missing", "html_script_target_missing", "embedded_html_script_syntax_invalid"].includes(exactCode);
  const selectedHtmlControlFinding = exactCode === htmlControlRepairCode;
  const exactTargets = selectedHtmlControlFinding && selectedControlFinding
    ? [selectedControlFinding.targetPath]
    : importFindings.length && exactCode === importCode
      ? [...new Set(importFindings.filter(item => diagnosticTargetCode(item) === exactCode).map(item => item.targetPath))].sort()
      : [...new Set((candidate.findingTargets || [])
    .filter(finding => diagnosticTargetCode(finding) === exactCode &&
      typeof finding.targetPath === "string" && isQueueInspectionPath(finding.targetPath) &&
      (exactCode !== genericFindingCode || (isEligibleFindingTarget(exactCode, finding.targetPath) && !isTestSourcePath(finding.targetPath))) &&
      (!selectedSyntaxFinding || /\.(?:mjs|js|cjs|py)$/.test(finding.targetPath)) &&
      (!selectedJsonFinding || /\.json$/i.test(finding.targetPath)) &&
      (!selectedHtmlControlFinding || /\.html$/i.test(finding.targetPath)) &&
      (!selectedHtmlCssFinding || (exactCode === "css_asset_target_missing"
        ? /\.(?:html|css)$/i.test(finding.targetPath) : /\.html$/i.test(finding.targetPath))))
    .map(finding => finding.targetPath))].sort();
  // Keep each repair mission bounded, but enqueue every target in FIFO batches.
  const deterministicBatches = exactCode && exactCode === deterministicCode
    ? Array.from({ length: Math.ceil(exactTargets.length / 240) }, (_, index) => exactTargets.slice(index * 240, index * 240 + 240))
    : [];
  const batchTargets = deterministicBatches[0] || [];
  const selectedExactTargetIndex = exactTargets.length
    ? Number(BigInt(runId) % BigInt(exactTargets.length))
    : 0;
  const selectedExactTarget = exactTargets[selectedExactTargetIndex];
  const testTargets = [...new Set((candidate.findingTargets || [])
    .filter(finding => finding?.code === "recent_github_native_mission_failure" &&
      finding?.targetKind === "test" && typeof finding.targetPath === "string" &&
      isQueueInspectionPath(finding.targetPath) &&
      (/\.(?:test)\.(?:mjs|js|cjs|ts)$/.test(finding.targetPath) || /(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(finding.targetPath)))
    .map(finding => finding.targetPath))].sort();
  const sourceTargets = [...new Set((candidate.findingTargets || [])
    .filter(finding => finding?.code === "recent_github_native_mission_failure" &&
      finding?.targetKind === "source" && typeof finding.targetPath === "string" &&
      isQueueInspectionPath(finding.targetPath) && /\.(?:mjs|js|cjs|py)$/.test(finding.targetPath) &&
      !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(finding.targetPath) &&
      !/(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(finding.targetPath))
    .map(finding => finding.targetPath))].sort();
  // Generic path-scoped findings are verified in bounded same-code batches.
  // Keep the batch cap aligned with the queue envelope and the executor's
  // bounded test/inspection workload; rotate across every target without
  // silently discarding the remainder.
  const genericAiBatches = exactCode === genericFindingCode
    ? Array.from({ length: Math.ceil(exactTargets.length / MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE) }, (_, index) =>
        exactTargets.slice(index * MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE,
          index * MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE + MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE))
    : [];
  // Batch progression is driven by durable task status, not a run-ID modulus.
  const selectedGenericBatch = genericAiBatches[0] || [];
  const targetPath = exactCode
    ? (selectedGenericBatch.length ? selectedGenericBatch[0] : selectedExactTarget)
    : undefined;
  // Bind the missing specifier to the same rotated target path. Taking the
  // first import in a cluster can pair another file's specifier with this file.
  const selectedImportFinding = importFindings.find(item =>
    diagnosticTargetCode(item) === exactCode && item.targetPath === targetPath);
  const missingSpecifier = selectedImportFinding?.missingSpecifier;
  const referenceFinding = selectedHtmlControlFinding ? selectedControlFinding : (candidate.findingTargets || []).find(item =>
    diagnosticTargetCode(item) === exactCode && item?.targetPath === targetPath
  );
  const referenceEvidence = buildDiagnosticReferenceEvidence(referenceFinding);
  // Exact repair verifiers accept one finding code only. A clustered group may
  // contain unrelated codes, so preserve only the selected, path-scoped code.
  // Failure-lane metadata belongs only to test-authoring inspection tasks.
  const provenanceFindingCodes = exactCode ? [exactCode] : findingCodes;
  const provenanceFailureCodes = exactCode ? [] : failureCodes;
  const testTargetPath = testAuthoringFailure ? testTargets[0] : undefined;
  const sourceTargetPath = testAuthoringFailure ? sourceTargets[0] : undefined;
  const eligibleTargets = [...new Set(candidate.affectedTargets.filter(path => isQueueInspectionPath(path)))].sort();
  const paths = exactCode
    ? (batchTargets.length ? batchTargets :
        (selectedGenericBatch.length ? selectedGenericBatch : (targetPath ? [targetPath] : [])))
    : testAuthoringFailure ? (sourceTargetPath ? [sourceTargetPath] : []) : eligibleTargets;
  if (exactCode && provenanceFindingCodes.length !== 1) return { queued: false, reason: "diagnostic_code_not_isolated" };
  if (testAuthoringFailure && (!testTargetPath || testTargets.length !== 1 ||
      !sourceTargetPath || sourceTargets.length !== 1)) {
    return { queued: false, reason: "exact_source_or_test_target_missing_or_ambiguous" };
  }
  if (!paths.length || !findingCodes.length || !/^[a-z0-9_:-]{1,100}$/.test(candidate.rootCauseKey || "")) {
    return { queued: false, reason: "diagnostic_provenance_incomplete" };
  }
  const provenance = {
    rootCauseKey: candidate.rootCauseKey,
    findingCodes: provenanceFindingCodes,
    ...(provenanceFailureCodes.length ? { failureCodes: provenanceFailureCodes } : {}),
    // A mixed group inherits its maximum severity, but the selected
    // deterministic finding must retain its own medium severity for the
    // task-queue validator.
    severity: exactCode && referenceFinding?.severity
      ? referenceFinding.severity : candidate.maxSeverity,
    ...(targetPath ? { targetPath } : {}),
    ...(batchTargets.length > 1 ? { targetPaths: batchTargets } : {}),
    ...(testTargetPath ? { testTargetPath } : {}),
    ...(sourceTargetPath ? { sourceTargetPath } : {}),
    ...(missingSpecifier ? { missingSpecifier } : {}),
    ...referenceEvidence,
    digest: createHash("sha256").update(JSON.stringify({ baseSha, rootCauseKey: candidate.rootCauseKey, findingCodes: provenanceFindingCodes, ...(provenanceFailureCodes.length ? { failureCodes: provenanceFailureCodes } : {}), paths, ...(targetPath ? { targetPath } : {}), ...(paths.length > 1 ? { targetPaths: paths } : {}), ...(testTargetPath ? { testTargetPath } : {}), ...(sourceTargetPath ? { sourceTargetPath } : {}), ...(missingSpecifier ? { missingSpecifier } : {}), ...referenceEvidence })).digest("hex")
  };
  // One batch is selected per workflow run. Stable content identities make
  // completed batches skippable across different GitHub run IDs and retries.
  const taskBatches = deterministicBatches.length
    ? deterministicBatches
    : genericAiBatches.length ? genericAiBatches : [paths];
  const results = [];
  const failedBatchIds = [];
  let selectedBatchIndex = 0;
  for (let index = 0; index < taskBatches.length; index += 1) {
    const batch = taskBatches[index];
    const batchTargetPath = exactCode ? batch[0] : targetPath;
    const batchReferenceFinding = selectedHtmlControlFinding
      ? selectedControlFinding
      : (candidate.findingTargets || []).find(item =>
          diagnosticTargetCode(item) === exactCode && item?.targetPath === batchTargetPath);
    const batchReferenceEvidence = buildDiagnosticReferenceEvidence(batchReferenceFinding);
    const batchMissingSpecifier = importFindings.find(item =>
      diagnosticTargetCode(item) === exactCode && item.targetPath === batchTargetPath)?.missingSpecifier;
    const batchDigestInput = {
      baseSha,
      rootCauseKey: candidate.rootCauseKey,
      findingCodes: provenanceFindingCodes,
      ...(provenanceFailureCodes.length ? { failureCodes: provenanceFailureCodes } : {}),
      paths: batch,
      ...(batchTargetPath ? { targetPath: batchTargetPath } : {}),
      ...(batch.length > 1 ? { targetPaths: batch } : {}),
      ...(testTargetPath ? { testTargetPath } : {}),
      ...(sourceTargetPath ? { sourceTargetPath } : {}),
      ...(batchMissingSpecifier ? { missingSpecifier: batchMissingSpecifier } : {}),
      ...batchReferenceEvidence
    };
    const batchIdentity = createHash("sha256")
      .update(JSON.stringify(batchDigestInput)).digest("hex");
    const batchProvenance = {
      rootCauseKey: candidate.rootCauseKey,
      findingCodes: provenanceFindingCodes,
      ...(provenanceFailureCodes.length ? { failureCodes: provenanceFailureCodes } : {}),
      severity: exactCode && batchReferenceFinding?.severity
        ? batchReferenceFinding.severity : candidate.maxSeverity,
      ...(batchTargetPath ? { targetPath: batchTargetPath } : {}),
      ...(batch.length > 1 ? { targetPaths: batch } : {}),
      ...(testTargetPath ? { testTargetPath } : {}),
      ...(sourceTargetPath ? { sourceTargetPath } : {}),
      ...(batchMissingSpecifier ? { missingSpecifier: batchMissingSpecifier } : {}),
      ...batchReferenceEvidence,
      digest: batchIdentity
    };
    const task = createGithubNativeTask({
      id: "diag-" + batchIdentity.slice(0, 48),
      idempotency_key: "diagnostic-inspection:" + batchIdentity,
      title: "Inspect diagnostic batch " + batchIdentity.slice(0, 12),
      objective: "Inspect exact allowlisted diagnostic targets and preserve provenance at the exact base SHA.",
      action_type: "diagnostic_finding_inspection",
      payload: { paths: batch, diagnostic: batchProvenance },
      base_sha: baseSha,
      max_attempts: 2
    });
    const result = enqueueGithubNativeTask(task);
    if (result.status === "completed" || result.status === "failed") {
      if (result.status === "failed") failedBatchIds.push(task.id);
      continue;
    }
    results.push(result);
    selectedBatchIndex = index;
    break;
  }
  return {
    operational_risks_considered: operationalRisks.length,
    operational_risk_tasks_queued: riskResults.filter(result => result.created).length,
    operational_risk_task_ids: riskResults.map(result => result.taskId),
    operational_risk_statuses: riskResults.map(result => result.status),
    queued: results.some(result => result.created) || riskResults.some(result => result.created),
    duplicate: results.length > 0 && results.every(result => result.duplicate),
    task_ids: results.map(result => result.taskId),
    statuses: results.map(result => result.status),
    queued_batches: results.filter(result => result.created).length,
    total_batches: taskBatches.length,
    selected_batch: results.length ? selectedBatchIndex + 1 : null,
    failed_batches: failedBatchIds.length,
    failed_batch_ids: failedBatchIds,
    ...(results.length ? {} : { reason: "all_diagnostic_batches_terminal" }),
    base_sha: baseSha, root_cause: provenance.rootCauseKey,
    inspected_paths: results.length ? taskBatches[selectedBatchIndex].length : 0,
    repair_failure_triage_queued: repairFailureTriages.some(result => result.created),
    repair_failure_triage_duplicate: repairFailureTriages.length > 0 && repairFailureTriages.every(result => result.duplicate),
    repair_failure_triage_task_id: repairFailureTriage?.taskId || null,
    repair_failure_triage_status: repairFailureTriage?.status || null,
    repair_failure_triage_task_ids: repairFailureTriages.map(result => result.taskId).filter(Boolean),
    repair_failure_triage_statuses: repairFailureTriages.map(result => result.status)
  };
}

/**
 * Adapt the tick report envelope to the bridge's flat diagnostic contract.
 * The tick returns { baseSha, diagnostics: { findingGroups, operationalRisks } };
 * keep the base SHA alongside the nested diagnostic evidence.
 */
export function buildDiagnosticInspectionTaskFromReport({ report, runId } = {}) {
  if (!report || typeof report !== "object" || !report.diagnostics ||
      typeof report.diagnostics !== "object") {
    return { queued: false, reason: "diagnostic_report_missing" };
  }
  return buildDiagnosticInspectionTask({
    diagnostics: { ...report.diagnostics, baseSha: report.baseSha },
    runId
  });
}

if (process.argv[1]?.endsWith("intelligence-github-native-diagnostic-bridge.mjs")) {
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
  const runId = process.env.GITHUB_RUN_ID;
  if (!runId) throw new Error("github_run_id_required");
  const diagnosticsOutput = process.env.GITHUB_NATIVE_DIAGNOSTICS_OUT;
  // The preceding workflow stage already completed the full diagnosis and
  // persisted its provenance-bound report. Reuse it instead of running the
  // repository-wide diagnostic scan a second time in the bridge step.
  let diagnosticReport;
  if (diagnosticsOutput) {
    try {
      const persisted = JSON.parse(readFileSync(diagnosticsOutput, "utf8"));
      if (persisted.baseSha === baseSha && persisted.diagnostics &&
          typeof persisted.diagnostics === "object") {
        diagnosticReport = { baseSha, diagnostics: persisted.diagnostics };
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  if (!diagnosticReport) {
    diagnosticReport = runGithubNativeIntelligenceTick({ baseSha, runId, diagnosticsOnly: true });
    if (diagnosticsOutput) {
      writeFileSync(diagnosticsOutput, JSON.stringify({
        baseSha, diagnostics: diagnosticReport.diagnostics
      }, null, 2));
    }
  }
  const result = prioritizeCompletedTriageTask(
    buildDiagnosticInspectionTaskFromReport({ report: diagnosticReport, runId })
  );
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
