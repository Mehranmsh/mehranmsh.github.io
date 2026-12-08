const RUNNER_WORKFLOW_ID = 426834000;
const RUNNER_WORKFLOW_PATH = ".github/workflows/mehran-intelligence-runner.yml";
const TEST_WORKFLOW_PATH = ".github/workflows/intelligence-recovery-e2e-harness.yml";
const ALERT_TITLE = "[MEHRAN ALERT] Independent recovery required";

function summarizeFailureFingerprints(diagnostics = {}) {
  const rows = diagnostics?.nonRetryableFailureDiagnostics?.failureFingerprints;
  if (!Array.isArray(rows)) return [];
  const allowedActions = new Set([
    "repository_quality_check", "service_health_report", "source_security_audit",
    "inspect_repository", "run_repository_tests", "propose_code_patch"
  ]);
  const allowedOperations = new Set([
    "mission_plan", "mission_generate", "repository_analyze", "task_claim",
    "task_result", "package_finalize", "worker_health", "agent_api"
  ]);
  const allowedMethods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OTHER"]);
  const allowedNames = new Set([
    "http_400_bad_request", "http_401_unauthorized", "http_403_forbidden",
    "http_404_route_missing", "http_409_conflict", "http_422_unprocessable",
    "http_429_rate_limited", "http_5xx_server_error", "http_authorization",
    "http_input_rejected", "http_route_missing", "http_conflict_or_stale_claim",
    "http_conflict_retryable", "rate_limited", "upstream_unavailable", "timeout",
    "network_transport", "module_resolution", "json_parse", "invalid_json",
    "test_assertion", "schema_mismatch", "executor_precondition_failed",
    "unsupported_action", "invalid_input", "immutable_evidence_mismatch",
    "acceptance_or_schema_verification", "patch_request_contract_rejected",
    "patch_generation_rejected", "unclassified_executor_error", "unclassified_failure"
  ]);
  const safeText = value => String(value || "")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
    .replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]")
    .replace(/[A-Za-z0-9_=-]{48,}/g, "[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 180);
  return rows.slice(0, 8).flatMap(row => {
    const id = String(row?.id || "");
    const actionType = String(row?.actionType || "");
    const failureStage = String(row?.failureStage || "");
    const count = Number(row?.count);
    if (!allowedNames.has(id) || !allowedActions.has(actionType) ||
        !/^[a-z0-9_]{1,48}$/.test(failureStage) ||
        !Number.isSafeInteger(count) || count < 0) return [];
    return [{
      id,
      actionType,
      failureStage,
      count,
      httpStatus: Number.isInteger(row?.httpStatus) && row.httpStatus >= 100 && row.httpStatus <= 599 ? row.httpStatus : null,
      apiOperation: allowedOperations.has(row?.apiOperation) ? row.apiOperation : null,
      httpMethod: allowedMethods.has(row?.httpMethod) ? row.httpMethod : null,
      requestAttempt: Number.isInteger(row?.requestAttempt) && row.requestAttempt >= 1 && row.requestAttempt <= 3 ? row.requestAttempt : null,
      apiElapsedMs: Number.isInteger(row?.apiElapsedMs) && row.apiElapsedMs >= 0 ? Math.min(row.apiElapsedMs, 600000) : null,
      confidence: row?.confidence === "high" ? "high" : "insufficient_evidence",
      rootCause: safeText(row?.rootCause),
      recommendation: safeText(row?.recommendation)
    }];
  });
}

function assessTaskOutcome(run, outcome, diagnostics) {
  if (!outcome || outcome.schemaVersion !== 1 ||
      String(outcome.runId || "") !== String(run.id) ||
      Number(outcome.runAttempt) !== Number(run.run_attempt || 1) ||
      !Array.isArray(outcome.taskStatuses) ||
      !Array.isArray(outcome.packageStatuses) ||
      (outcome.taskStatuses.length === 0 && outcome.packageStatuses.length === 0 && outcome.noEligibleTasks !== true) ||
      !["success", "failure", "cancelled", "skipped"].includes(outcome.selfRepairStepOutcome) ||
      outcome.runnerJobStatus !== "success" ||
      (outcome.taskStatuses.length === 0 && outcome.noEligibleTasks !== true) ||
      !diagnostics || diagnostics.schemaVersion !== 1 ||
      String(diagnostics.runId || "") !== String(run.id) ||
      Number(diagnostics.runAttempt) !== Number(run.run_attempt || 1) ||
      diagnostics.readOnly !== true ||
      !Number.isInteger(diagnostics.packages?.attentionRequired) || diagnostics.packages.attentionRequired < 0 ||
      !Array.isArray(diagnostics.packages?.byStatus) ||
      !diagnostics.packages.byStatus.every(item => typeof item?.status === "string" && Number.isInteger(item?.count) && item.count >= 0) ||
      !Array.isArray(diagnostics.blockedTaskCauses) ||
      !diagnostics.blockedTaskCauses.every(item => typeof item?.cause === "string" && Number.isInteger(item?.count) && item.count >= 0) ||
      !Array.isArray(diagnostics.taskLedger) ||
      !diagnostics.taskLedger.every(item => typeof item?.taskStatus === "string" && Number.isInteger(item?.count) && item.count >= 0) ||
      (diagnostics.attentionRequiredDiagnostics !== undefined && (
        !Array.isArray(diagnostics.attentionRequiredDiagnostics.objectiveVerification) ||
        !diagnostics.attentionRequiredDiagnostics.objectiveVerification.every(item =>
          typeof item?.verificationStatus === "string" && Number.isInteger(item?.count) && item.count >= 0 &&
          (item.criteriaPassed === null || (Number.isInteger(item.criteriaPassed) && item.criteriaPassed >= 0)) &&
          (item.criteriaTotal === null || (Number.isInteger(item.criteriaTotal) && item.criteriaTotal >= 0)) &&
          (item.criteriaPassed === null || item.criteriaTotal === null || item.criteriaPassed <= item.criteriaTotal)) ||
        (diagnostics.attentionRequiredDiagnostics.objectiveReportShapes !== undefined &&
          (!Array.isArray(diagnostics.attentionRequiredDiagnostics.objectiveReportShapes) ||
           !diagnostics.attentionRequiredDiagnostics.objectiveReportShapes.every(item =>
             typeof item?.shape === "string" && Number.isInteger(item?.count) && item.count >= 0)))
      )) ||
      (Number(diagnostics.packages?.attentionRequired) > 0 && diagnostics.attentionRequiredDiagnostics?.objectiveVerification === undefined)) {
    return { healthy: false, reason: "task_level_evidence_missing_or_invalid" };
  }

  const taskFailures = outcome.taskStatuses.filter(status => status !== "completed");
  const packageFailures = outcome.packageStatuses.filter(status => status !== "completed");
  const blockedTasks = diagnostics.blockedTaskCauses.reduce((sum, item) =>
    sum + Math.max(0, Number(item?.count) || 0), 0);
  const attentionPackagesByStatus = diagnostics.packages.byStatus
    .filter(item => item.status === "attention_required")
    .reduce((sum, item) => sum + item.count, 0);
  const attentionPackages = Math.max(0, Number(diagnostics.packages.attentionRequired) || 0, attentionPackagesByStatus);
  const activePackages = diagnostics.packages.byStatus
    .filter(item => ["queued", "in_progress", "waiting_retry", "pending", "running", "processing"].includes(item.status))
    .reduce((sum, item) => sum + item.count, 0);
  const objectiveVerificationPackages = (diagnostics.attentionRequiredDiagnostics?.objectiveVerification || [])
    .filter(item => item.criteriaPassed === null || item.criteriaTotal === null ||
      item.criteriaPassed < item.criteriaTotal || item.verificationStatus !== "all_acceptance_criteria_verified")
    .reduce((sum, item) => sum + item.count, 0);
  const ledgerBlocked = (Array.isArray(diagnostics.taskLedger) ? diagnostics.taskLedger : [])
    .filter(item => ["blocked", "failed", "cancelled"].includes(item?.taskStatus))
    .reduce((sum, item) => sum + Math.max(0, Number(item?.count) || 0), 0);
  const knownVerificationReasons = new Set([
    "not_recorded", "acceptance_criteria_unproven",
    "acceptance_criteria_required", "all_acceptance_criteria_verified"
  ]);
  const objectiveVerificationBreakdown = (diagnostics.attentionRequiredDiagnostics?.objectiveVerification || [])
    .map(item => ({
      reason: knownVerificationReasons.has(item.verificationStatus) ? item.verificationStatus : "other",
      count: item.count,
      criteriaPassed: item.criteriaPassed,
      criteriaTotal: item.criteriaTotal
    }));
  const knownReportShapes = new Set([
    "report_missing", "invalid_report_json", "objective_verification_missing",
    "objective_verification_invalid", "reason_missing", "reason_explicit_not_recorded",
    "reason_invalid", "reason_present", "unknown"
  ]);
  const objectiveReportShapeBreakdown = (diagnostics.attentionRequiredDiagnostics?.objectiveReportShapes || [])
    .map(item => ({
      shape: knownReportShapes.has(item.shape) ? item.shape : "unknown",
      count: item.count
    }));

  const selfRepairHealthy = outcome.selfRepairStepOutcome === "success";
  // diagnostics are repository-wide aggregates, not scoped to this workflow run.
  // They remain useful context, but only the immutable run outcome can gate this run.
  const healthy = selfRepairHealthy && taskFailures.length === 0 &&
    packageFailures.length === 0;

  return {
    healthy,
    selfRepairHealthy,
    reason: healthy ? "all_task_and_package_evidence_completed" :
      taskFailures.length || packageFailures.length ? "run_contains_incomplete_task_or_package" :
      !selfRepairHealthy ? "self_repair_planning_failed" :
      "run_outcome_contains_incomplete_task_or_package",
    taskFailures: taskFailures.length,
    packageFailures: packageFailures.length,
    blockedTasks: Math.max(blockedTasks, ledgerBlocked),
    activePackages,
    attentionPackages,
    objectiveVerificationPackages,
    objectiveVerificationBreakdown,
    objectiveReportShapeBreakdown,
    failureFingerprints: summarizeFailureFingerprints(diagnostics)
  };
}

async function upsertAlert({ repository, github, alert, body }) {
  if (alert) {
    await github.rest.issues.update({
      ...repository, issue_number: alert.number, body
    });
    return alert.number;
  }
  const created = await github.rest.issues.create({
    ...repository, title: ALERT_TITLE, body
  });
  return created.data.number;
}

module.exports = async function superviseRunner({
  run, repository, github, core, outcome = null, diagnostics = null,
  now = () => new Date()
}) {
  const isProductionRunner = Number(run?.workflow_id) === RUNNER_WORKFLOW_ID;
  const isIsolatedTestRunner = run?.path === TEST_WORKFLOW_PATH && run?.event === "workflow_dispatch";
  if (!run || !Number.isInteger(run.id) ||
      (!isProductionRunner && !isIsolatedTestRunner) ||
      run.head_branch !== "main" ||
      run.head_repository?.full_name !== repository.owner + "/" + repository.repo) {
    core.setFailed("Recovery supervisor rejected an unexpected runner event.");
    return "rejected";
  }

  const found = await github.rest.issues.listForRepo({
    ...repository, state: "open", per_page: 100
  });
  const alert = found.data.find(item => !item.pull_request && item.title === ALERT_TITLE);

  if (run.conclusion === "success") {
    const assessment = assessTaskOutcome(run, outcome, diagnostics);
    if (!assessment.healthy) {
      const body = [
        "## Runner process succeeded, but INTELLIGENCE is not healthy at task level",
        "",
        "- Run: " + run.html_url,
        "- Commit: " + String(run.head_sha || "").slice(0, 12),
        "- Detected: " + now().toISOString(),
        "- Evidence assessment: " + assessment.reason,
        "- Self-repair planner step: " + (assessment.selfRepairHealthy ? "success" : "failed or incomplete"),
        "- Incomplete task results: " + (assessment.taskFailures ?? "unverified"),
        "- Incomplete work packages: " + (assessment.packageFailures ?? "unverified"),
        "- Run-scoped task/package status is authoritative; repository-wide aggregate counts below are historical context only.",
        "- Historical blocked-task count (unscoped): " + (assessment.blockedTasks ?? "unavailable"),
        "- Historical active/retrying package count (unscoped): " + (assessment.activePackages ?? "unavailable"),
        "- Historical attention-required package count (unscoped): " + (assessment.attentionPackages ?? "unavailable"),
        "- Historical unproven objective count (unscoped): " + (assessment.objectiveVerificationPackages ?? "unavailable"),
        ...(assessment.objectiveVerificationBreakdown || []).map(item =>
          "- Objective verification " + item.reason + ": " + item.count +
          (item.criteriaPassed === null || item.criteriaTotal === null ? "" : " (" + item.criteriaPassed + "/" + item.criteriaTotal + " criteria)")
        ),
        ...(assessment.objectiveReportShapeBreakdown || []).map(item =>
          "- Objective report shape " + item.shape + ": " + item.count
        ),
        ...(assessment.failureFingerprints || []).flatMap(item => [
          "- Failure fingerprint " + item.id + " (" + item.actionType + ", " + item.failureStage + "): " + item.count +
            "; HTTP " + (item.httpStatus ?? "n/a") + "; API " + (item.apiOperation || "n/a") +
            " " + (item.httpMethod || "n/a") + "; attempt " + (item.requestAttempt ?? "n/a") +
            "; " + item.confidence,
          ...(item.rootCause ? ["  - Cause: " + item.rootCause] : []),
          ...(item.recommendation ? ["  - Next step: " + item.recommendation] : [])
        ]),
        "",
        "The runner's green process status is not accepted as proof of completed work.",
        "No automatic retry is issued for non-retryable task blockers. The next scheduled self-repair cycle must use fresh evidence.",
        "This supervisor does not edit source code, production state, secrets, wallet data, user records, or deployment settings."
      ].join("\n");
      await upsertAlert({ repository, github, alert, body });
      core.setFailed("Runner process succeeded, but task-level evidence remains incomplete or unverified.");
      return "task-outcome-unhealthy";
    }

    // An idle tick proves only that this runner had no claimable work. It cannot
    // resolve an existing alert about an incomplete package from an earlier run.
    if (alert && outcome.taskStatuses.length === 0 &&
        outcome.packageStatuses.length === 0 && outcome.noEligibleTasks === true) {
      core.setFailed("Runner was idle; no run-scoped completion evidence exists. The existing recovery alert remains open.");
      return "idle-alert-retained";
    }

    if (alert) {
      await github.rest.issues.createComment({
        ...repository,
        issue_number: alert.number,
        body: [
          "RECOVERED: this runner's run-scoped task and package outcomes are complete. Repository-wide aggregates are not used as this run's health gate.",
          "",
          "- Run: " + run.html_url,
          "- Attempt: " + Number(run.run_attempt || 1),
          "- Commit: " + String(run.head_sha || "").slice(0, 12)
        ].join("\n")
      });
      await github.rest.issues.update({
        ...repository, issue_number: alert.number, state: "closed"
      });
    }
    core.info("Runner and task-level evidence are healthy; no recovery action is required.");
    return "healthy";
  }

  if (run.conclusion !== "failure") {
    core.info("Conclusion " + String(run.conclusion) + " is not retryable; no retry attempted.");
    return "not-retryable";
  }

  const attempt = Number(run.run_attempt || 1);
  if (attempt < 2) {
    try {
      await github.request(
        "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs",
        { owner: repository.owner, repo: repository.repo, run_id: run.id }
      );
      core.notice("Requested the single permitted retry for runner " + run.id + ".");
      return "retry-requested";
    } catch (error) {
      core.warning("Bounded retry request failed; escalating to the owner.");
    }
  }

  const body = [
    "## Independent recovery could not restore the runner",
    "",
    "- Workflow: " + String(run.name || run.path || "unknown"),
    "- Conclusion: " + run.conclusion,
    "- Attempt: " + attempt,
    "- Commit: " + String(run.head_sha || "").slice(0, 12),
    "- Failed run: " + run.html_url,
    "- Detected: " + now().toISOString(),
    "",
    "At most one automatic retry is permitted. Repeated failure is escalated instead of looping.",
    "This supervisor does not edit source code, production state, secrets, wallet data, or user records.",
    "It does not create patches, merge changes, deploy, or invoke AI."
  ].join("\n");

  await upsertAlert({ repository, github, alert, body });
  core.setFailed("Runner failed after its one bounded retry; owner attention is required.");
  return "escalated";
};

module.exports.assessTaskOutcome = assessTaskOutcome;
