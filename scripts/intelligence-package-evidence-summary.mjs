const ACTIONS = new Set([
  "service_health_report", "repository_quality_check", "source_security_audit",
  "inspect_repository", "run_repository_tests", "propose_code_patch"
]);
const STATUSES = new Set([
  "waiting_retry", "attention_required",
  "queued", "accepted", "in_progress", "retry_wait", "completed",
  "blocked", "failed", "cancelled", "awaiting_approval"
]);
const VERIFICATION_REASONS = new Set([
  "all_acceptance_criteria_verified", "acceptance_criteria_unproven",
  "acceptance_criteria_required", "not_recorded", "acceptance_criteria_invalid",
  "acceptance_tasks_required", "unknown"
]);

function boundedInteger(value, max = 1000000) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? Math.min(number, max) : null;
}

export function summarizeIntelligenceWorkPackage(finalState = {}, now = Date.now()) {
  const pkg = finalState?.workPackage && typeof finalState.workPackage === "object"
    ? finalState.workPackage : {};
  const report = pkg.report && typeof pkg.report === "object" ? pkg.report : {};
  const counts = pkg.counts && typeof pkg.counts === "object" ? pkg.counts : report.counts || {};
  const verification = pkg.objectiveVerification && typeof pkg.objectiveVerification === "object"
    ? pkg.objectiveVerification
    : report.objectiveVerification && typeof report.objectiveVerification === "object"
      ? report.objectiveVerification : {};
  const tasks = Array.isArray(finalState?.tasks) ? finalState.tasks : [];

  return {
    packageStatus: STATUSES.has(pkg.status) ? pkg.status : "unknown",
    counts: Object.fromEntries([
      "total", "completed", "blocked", "failed", "cancelled", "awaitingApproval",
      "inProgress", "queued", "retryWaiting", "blockedDependencies", "optionalQueued"
    ].map(key => [key, boundedInteger(counts[key])])),
    objectiveVerification: {
      verified: verification.verified === true,
      passed: boundedInteger(verification.passed),
      total: boundedInteger(verification.total),
      reason: VERIFICATION_REASONS.has(verification.reason) ? verification.reason : "unknown"
    },
    tasks: tasks.slice(0, 20).map(task => {
      const nextAttempt = task?.next_attempt_at ? Date.parse(task.next_attempt_at) : NaN;
      const lastErrorCode = typeof task?.last_error_code === "string" &&
        /^[a-z0-9_]{1,64}$/.test(task.last_error_code) ? task.last_error_code : null;
      return {
        actionType: ACTIONS.has(task?.action_type) ? task.action_type : "other",
        status: STATUSES.has(task?.status) ? task.status : "unknown",
        attempts: boundedInteger(task?.attempts, 1000),
        maxAttempts: boundedInteger(task?.max_attempts, 1000),
        retryDue: Number.isFinite(nextAttempt) ? nextAttempt <= Number(now) : null,
        retryAt: Number.isFinite(nextAttempt) ? new Date(nextAttempt).toISOString() : null,
        requiresApproval: task?.requiresApproval === true,
        hasResult: typeof task?.result_text === "string" && task.result_text.length > 0,
        lastErrorCode
      };
    }),
    reportStored: finalState?.reportStorage?.stored === true,
    reportStorageReason: typeof finalState?.reportStorage?.reason === "string" &&
      /^[a-z0-9_]{1,64}$/.test(finalState.reportStorage.reason)
        ? finalState.reportStorage.reason : null
  };
}
