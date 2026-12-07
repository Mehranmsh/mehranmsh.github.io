import { buildIntelligenceRemediationPlan } from "./intelligence-remediation-planner.mjs";

const SAFE_SKIP_REASONS = new Set(["active_work_package_exists", "no_actionable_failures"]);
const SAFE_ERROR_NAMES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "TimeoutError", "AbortError"]);
const SAFE_DIAGNOSTIC_STAGES = /^[a-z0-9_]{1,64}$/;
const SAFE_CODES = /^[a-z0-9_]{1,80}$/;

function boundedCount(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? Math.min(number, 1000000) : fallback;
}

function safeLabel(value, fallback, max = 64) {
  const text = typeof value === "string" ? value : "";
  return /^[a-zA-Z0-9_.:-]+$/.test(text) ? text.slice(0, max) : fallback;
}

function safeText(value, max = 240) {
  if (typeof value !== "string") return "";
  return value
    .replace(/(?:bearer\s+)[a-z0-9._~+\/-]+/gi, "[redacted]")
    .replace(/(?:token|secret|password|credential|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, max);
}

function safeRows(rows, mapper, limit = 12) {
  return (Array.isArray(rows) ? rows : []).slice(0, limit).map(mapper).filter(Boolean);
}

function countFrom(row) {
  return boundedCount(row?.taskCount ?? row?.count ?? row?.packageCount, -1);
}

function statusCounts(packages) {
  const result = new Map();
  for (const row of Array.isArray(packages?.byStatus) ? packages.byStatus : []) {
    const status = safeLabel(row?.status, "unknown", 40).toLowerCase();
    const count = boundedCount(row?.packageCount ?? row?.count, 0);
    result.set(status, (result.get(status) || 0) + count);
  }
  return result;
}

function blockerTaskCounts(blocker) {
  const tasks = blocker?.tasks;
  if (!tasks || typeof tasks !== "object") return null;
  const keys = ["queued", "accepted", "inProgress", "retryWaiting", "awaitingApproval"];
  if (!keys.every(key => Number.isSafeInteger(Number(tasks[key])) && Number(tasks[key]) >= 0)) return null;
  const counts = Object.fromEntries(keys.map(key => [key, boundedCount(tasks[key])]));
  counts.terminalProblem = Number.isSafeInteger(Number(tasks.terminalProblem)) && Number(tasks.terminalProblem) >= 0
    ? boundedCount(tasks.terminalProblem) : 0;
  return counts;
}

function isOnlyRetryWaiting(tasks) {
  return !!tasks && tasks.retryWaiting > 0 &&
    tasks.queued === 0 && tasks.accepted === 0 && tasks.inProgress === 0 &&
    tasks.awaitingApproval === 0 && tasks.terminalProblem === 0;
}

function sanitizeDiagnostic(diagnostic) {
  if (!diagnostic || typeof diagnostic !== "object") return undefined;
  const result = {};
  for (const key of ["stage", "operation", "traceId", "name", "causeName", "code"]) {
    const value = diagnostic[key];
    if (typeof value !== "string") continue;
    if (key === "name" || key === "causeName") {
      if (SAFE_ERROR_NAMES.has(value)) result[key] = value;
    } else if (key === "traceId") {
      if (/^[a-zA-Z0-9_-]{1,100}$/.test(value)) result[key] = value;
    } else if (SAFE_DIAGNOSTIC_STAGES.test(value)) {
      result[key] = value;
    }
  }
  if (Number.isSafeInteger(diagnostic.elapsedMs) && diagnostic.elapsedMs >= 0) {
    result.elapsedMs = Math.min(diagnostic.elapsedMs, 600000);
  }
  if (Number.isInteger(diagnostic.status) && diagnostic.status >= 100 && diagnostic.status <= 599) {
    result.status = diagnostic.status;
  }
  return Object.keys(result).length ? result : undefined;
}

export function isSafeIntelligenceSelfRepairOutcome(result = {}) {
  if (result?.success === true && typeof result.workPackageId === "string" && result.workPackageId.length > 0) {
    return true;
  }
  return result?.success !== false && result?.skipped === true && SAFE_SKIP_REASONS.has(result?.reason);
}

export function shouldRunIntelligenceSelfRepair({ eventName, now = new Date() } = {}) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) return false;
  return eventName === "workflow_dispatch" || eventName === "schedule" || eventName === "push";
}

export function summarizeIntelligenceDiagnostics(data = {}) {
  const packages = data?.packages && typeof data.packages === "object" ? data.packages : {};
  const statuses = statusCounts(packages);
  const attentionRequiredPackages = boundedCount(
    packages.attentionRequired ?? packages.attentionRequiredCount ?? data.attentionRequiredCount,
    0
  );

  // Construct aggregate evidence field-by-field; never forward raw diagnostic rows.
  const fingerprints = safeRows(data.nonRetryableFailureDiagnostics?.failureFingerprints, item => ({
    actionType: safeLabel(item?.actionType, "other", 48),
    id: safeLabel(item?.id, "unclassified_failure", 64),
    priority: item?.priority === "high" ? "high" : "medium",
    rootCause: safeText(item?.rootCause, 180),
    recommendation: safeText(item?.recommendation, 240),
    count: boundedCount(item?.count, 0)
  }), 8).filter(item => item.count > 0);

  const blockedTasks = safeRows(data.blockedTaskCauses, item => {
    const count = countFrom(item);
    return count < 0 ? null : {
      cause: safeLabel(item?.cause, "unknown", 48),
      count
    };
  }, 12).filter(item => item.count > 0);

  const taskEligibility = safeRows(data.taskEligibility, item => {
    const count = countFrom(item);
    return count < 0 ? null : {
      eligibility: safeLabel(item?.eligibility, "unknown", 48),
      count
    };
  }, 12).filter(item => item.count > 0);

  const requestFailures = safeRows(data.requestFailures, item => {
    const status = Number.isInteger(item?.httpStatus) && item.httpStatus >= 100 && item.httpStatus <= 599 ? item.httpStatus : null;
    const transportCode = ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR"].includes(item?.transportCode) ? item.transportCode : null;
    if (!(status >= 500 && status <= 599) && !transportCode) return null;
    return {
      httpStatus: status,
      transportCode,
      apiOperation: safeLabel(item?.apiOperation ?? item?.operation, "unknown_operation", 48),
      httpMethod: ["GET", "POST", "PUT", "PATCH", "DELETE", "OTHER"].includes(item?.httpMethod) ? item.httpMethod : "OTHER",
      stage: safeLabel(item?.stage ?? item?.failureStage, "unknown_stage", 48),
      requestAttempt: Number.isInteger(item?.requestAttempt) && item.requestAttempt >= 1 && item.requestAttempt <= 3 ? item.requestAttempt : null,
      apiElapsedMs: Number.isInteger(item?.apiElapsedMs) && item.apiElapsedMs >= 0 ? Math.min(item.apiElapsedMs, 600000) : null,
      errorName: SAFE_ERROR_NAMES.has(item?.errorName) ? item.errorName : null
    };
  }, 30);
  const failureCategories = safeRows(data.nonRetryableFailureDiagnostics?.categories, item => {
    const count = countFrom(item);
    return count < 0 ? null : {
      actionType: safeLabel(item?.actionType, "other", 48),
      category: safeLabel(item?.category, "unknown", 64),
      count
    };
  }, 12).filter(item => item.count > 0);

  const attentionTaskBreakdown = safeRows(data.attentionRequiredDiagnostics?.taskBreakdown, item => {
    const count = countFrom(item);
    return count < 0 ? null : {
      taskStatus: safeLabel(item?.taskStatus, "unknown", 40),
      category: safeLabel(item?.category, "other", 64),
      cause: safeLabel(item?.cause, "unknown", 48),
      count
    };
  }, 12).filter(item => item.count > 0);

  const objectiveVerification = safeRows(data.attentionRequiredDiagnostics?.objectiveVerification, item => {
    const rawCount = item?.packageCount ?? item?.count;
    if (!Number.isSafeInteger(rawCount) || rawCount <= 0) return null;
    const rawReason = item?.reason ?? item?.verificationStatus;
    const reason = typeof rawReason === "string" && /^[a-z0-9_]{1,64}$/.test(rawReason)
      ? rawReason
      : "unclassified_objective_verification";
    let criteriaPassed = Number.isSafeInteger(item?.criteriaPassed) && item.criteriaPassed >= 0
      ? Math.min(item.criteriaPassed, 1000000) : null;
    let criteriaTotal = Number.isSafeInteger(item?.criteriaTotal) && item.criteriaTotal >= 0
      ? Math.min(item.criteriaTotal, 1000000) : null;
    if (criteriaPassed !== null && criteriaTotal !== null && criteriaPassed > criteriaTotal) {
      criteriaPassed = null;
      criteriaTotal = null;
    }
    return {
      reason,
      packages: Math.min(rawCount, 250),
      criteriaPassed,
      criteriaTotal
    };
  }, 12);

  const blockers = Array.isArray(packages.blockers) ? packages.blockers.slice(0, 30) : [];
  const taskLedger = Array.isArray(data.taskLedger) ? data.taskLedger.slice(0, 100) : [];
  const reconcilableBlockers = [];
  let activePackages = 0;
  let retryWaitingPackages = statuses.get("waiting_retry") || statuses.get("retry_waiting") || 0;
  let activePackagesAreStale = false;

  if (blockers.length) {
    for (const blocker of blockers) {
      const status = safeLabel(blocker?.status, "unknown", 40).toLowerCase();
      if (!["queued", "in_progress", "accepted", "running"].includes(status)) continue;
      const tasks = blockerTaskCounts(blocker);
      if (isOnlyRetryWaiting(tasks)) continue;
      activePackages += 1;

      const id = typeof blocker?.id === "string" && /^[a-f0-9-]{16,80}$/i.test(blocker.id)
        ? blocker.id : "";
      const ledgerRows = taskLedger.filter(row =>
        row?.workPackageId === id || row?.packageId === id || row?.packageStatus === status
      );
      const hasTerminalLedger = ledgerRows.length > 0 &&
        ledgerRows.every(row => ["completed", "failed", "cancelled", "terminal", "attention_required"].includes(
          String(row?.taskStatus || "").toLowerCase()
        ));
      const explicitEmpty = tasks &&
        tasks.queued === 0 && tasks.accepted === 0 && tasks.inProgress === 0 &&
        tasks.retryWaiting === 0 && tasks.awaitingApproval === 0 && tasks.terminalProblem === 0;
      if (id && (explicitEmpty || hasTerminalLedger)) {
        activePackagesAreStale = true;
        reconcilableBlockers.push({
          id,
          updatedAt: typeof blocker.updatedAt === "string" ? blocker.updatedAt.slice(0, 40) : ""
        });
      }
    }
  } else {
    activePackages = (statuses.get("queued") || 0) + (statuses.get("in_progress") || 0) +
      (statuses.get("accepted") || 0) + (statuses.get("running") || 0);
    // Aggregate status counts cannot prove that a package contains only retry-waiting tasks.
  }

  return {
    failureFingerprints: fingerprints,
    blockedTasks,
    taskEligibility,
    attentionTaskBreakdown,
    objectiveVerification,
    failureCategories,
    requestFailures,
    attentionRequiredPackages,
    activePackages,
    retryWaitingPackages,
    activePackagesAreStale,
    reconcilableBlockers,
    generatorLockActive: data.generatorLock?.leaseActive === true,
    partial: data.partial === true || data.routineOnly === true
  };
}

function scheduledIdempotencyKey(date) {
  const slot = new Date(date.getTime());
  slot.setUTCMinutes(Math.floor(slot.getUTCMinutes() / 15) * 15, 0, 0);
  const stamp = slot.toISOString().slice(0, 16).replace(/[-:]/g, "");
  return "intelligence-self-repair:" + stamp;
}

function missionText(summary, plan) {
  const evidence = {
    failureFingerprints: summary.failureFingerprints.map(({ recommendation, ...item }) => item),
    blockedTasks: summary.blockedTasks,
    taskEligibility: summary.taskEligibility,
    attentionTaskBreakdown: summary.attentionTaskBreakdown,
    objectiveVerification: summary.objectiveVerification,
    failureCategories: summary.failureCategories,
    requestFailures: summary.requestFailures
  };
  const proposalItems = (Array.isArray(plan?.items) ? plan.items : []).map(item => ({
    id: item.id,
    priority: item.priority,
    source: item.source,
    ...(item.actionType ? { actionType: item.actionType } : {}),
    ...(item.category ? { category: item.category } : {}),
    ...(Number.isSafeInteger(item.count) ? { count: item.count } : {}),
    ...(item.rootCause ? { rootCause: safeText(item.rootCause, 180) } : {}),
    ...(item.confidence ? { confidence: item.confidence } : {}),
    ...(Number.isSafeInteger(item.criteriaPassed) ? { criteriaPassed: item.criteriaPassed } : {}),
    ...(Number.isSafeInteger(item.criteriaTotal) ? { criteriaTotal: item.criteriaTotal } : {}),
    automaticExecution: true,
    requiresReview: false
  }));
  const proposalPlan = {
    version: 1,
    mode: "evidence_gated_bounded_patch_proposal",
    status: proposalItems.length ? "actionable_plan_available" : "insufficient_evidence",
    items: proposalItems.slice(0, 20)
  };
  return [
    "Run one bounded self-repair cycle using only the supplied bounded diagnostic codes and counters.",
    "Use deterministic repository inspection, syntax checks, and tests first; consume AI quota only for complex analysis that cannot be resolved deterministically.",
    "When evidence is sufficient, autonomously generate a bounded patch and route it through the verified-proposal pipeline.",
    "Use a guarded bot-origin, immutable-main-base, allowlisted-path, all-checks-success merge gate.",
    "Automatic execution is authorized for bounded application-code repairs only when the immutable evidence and regression tests establish the defect and the complete validation suite passes.",
    "Do not modify secrets, credentials, authentication material, security-policy and workflow definitions, deployment configuration, or permission boundaries.",
    "Never weaken tests, bypass acceptance criteria, broaden capabilities, or treat missing evidence as proof; preserve insufficient_evidence whenever the root cause or safe patch cannot be proven.",
    "Use the supplied evidence as the sole repair basis; do not include raw logs, user data, credential values, or unrelated repository files.",
    "Bounded diagnostic evidence: " + JSON.stringify(evidence),
    "Evidence-gated remediation proposal: " + JSON.stringify(proposalPlan)
  ].join("\n");
}

export async function runIntelligenceSelfRepair({
  baseUrl,
  ownerToken,
  agentToken,
  diagnostics: suppliedDiagnostics,
  baseSha,
  eventName,
  runId,
  now = new Date(),
  fetchImpl = fetch
} = {}) {
  if (!shouldRunIntelligenceSelfRepair({ eventName, now })) {
    return { skipped: true, reason: "outside_scheduled_self_repair_window" };
  }
  if (typeof baseUrl !== "string" || !/^https:\/\//.test(baseUrl) ||
      typeof ownerToken !== "string" || ownerToken.length < 40 ||
      typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) {
    return { skipped: true, reason: "owner_or_repository_identity_unavailable" };
  }

  const ownerHeaders = { Authorization: "Bearer " + ownerToken, Accept: "application/json" };
  const diagnosticsUrl = baseUrl.replace(/\/$/, "") + "/agent/v1/work-packages/scope-diagnostics";

  async function readDiagnostics() {
    const response = await fetchImpl(diagnosticsUrl, {
      headers: ownerHeaders,
      signal: AbortSignal.timeout(15000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const diagnostic = payload?.diagnostic || payload?.details?.diagnostic || {};
      const stage = typeof diagnostic.stage === "string" && SAFE_DIAGNOSTIC_STAGES.test(diagnostic.stage)
        ? " stage=" + diagnostic.stage : "";
      const code = typeof diagnostic.code === "string" && SAFE_CODES.test(diagnostic.code)
        ? " code=" + diagnostic.code : "";
      throw new Error("Self-repair diagnostics HTTP " + response.status + stage + code);
    }
    return payload;
  }

  let diagnostics = suppliedDiagnostics && typeof suppliedDiagnostics === "object"
    ? suppliedDiagnostics
    : await readDiagnostics();
  let summary = summarizeIntelligenceDiagnostics(diagnostics);
  if (summary.partial) {
    return { skipped: true, degraded: true, reason: "diagnostics_partial_or_routine_only" };
  }

  if (summary.generatorLockActive) {
    return {
      skipped: true,
      reason: "active_work_package_exists",
      activePackages: summary.activePackages,
      generatorLockActive: true
    };
  }

  if (summary.activePackages > 0) {
    // The deployed Worker exposes no safe package-status mutation route.
    // Never attempt an undocumented PATCH to reconcile stale packages.
    return {
      skipped: true,
      reason: "active_work_package_exists",
      activePackages: summary.activePackages,
      generatorLockActive: false
    };
  }

  if (!summary.failureFingerprints.length && !summary.blockedTasks.length &&
      !summary.failureCategories.length && !summary.objectiveVerification.length &&
      !summary.requestFailures.length) {
    return { skipped: true, reason: "no_actionable_failures" };
  }

  const plan = buildIntelligenceRemediationPlan({
    nonRetryableFailureDiagnostics: { categories: summary.failureCategories },
    failureFingerprints: summary.failureFingerprints,
    requestFailures: summary.requestFailures,
    blockedTaskCauses: summary.blockedTasks,
    taskEligibility: summary.taskEligibility,
    objectiveVerification: summary.objectiveVerification
  });
  const date = now instanceof Date ? now : new Date(now);
  const idempotencyKey = eventName === "workflow_dispatch"
    ? "intelligence-self-repair:manual-" + String(runId || "manual").slice(0, 40)
    : scheduledIdempotencyKey(date);

  const response = await fetchImpl(baseUrl.replace(/\/$/, "") + "/agent/v1/missions/plan", {
    method: "POST",
    headers: { ...ownerHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
      ownerUid: "mehran_intelligence",
      automatic: true,
      mission: missionText(summary, plan),
      baseSha,
      idempotencyKey,
      remediationPlan: plan
    }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const diagnostic = sanitizeDiagnostic(result?.diagnostic);
    return {
      skipped: true,
      degraded: true,
      reason: "mission_plan_unavailable",
      httpStatus: response.status,
      ...(diagnostic ? { diagnostic } : {})
    };
  }

  const workPackageId = result?.workPackageId || result?.workPackage?.id || null;
  if (typeof workPackageId !== "string" || !workPackageId) {
    return { skipped: true, degraded: true, reason: "mission_plan_missing_package_id" };
  }

  const diagnostic = sanitizeDiagnostic(result?.diagnostic);
  const planner = typeof result?.planner === "string"
    ? safeLabel(result.planner, "unknown_planner", 64)
    : (typeof result?.planner?.provider === "string"
      ? { provider: safeLabel(result.planner.provider, "unknown_provider", 64) }
      : undefined);
  const taskCount = Number.isSafeInteger(result?.taskCount) && result.taskCount >= 0
    ? Math.min(result.taskCount, 1000) : undefined;

  return {
    success: true,
    workPackageId,
    ...(taskCount !== undefined ? { taskCount } : {}),
    ...(planner !== undefined ? { planner } : {}),
    ...(result?.duplicate === true ? { duplicate: true } : {}),
    ...(result?.fallback === true ? { fallback: true } : {}),
    ...(typeof result?.fallbackReason === "string" ? { fallbackReason: safeLabel(result.fallbackReason, "unknown_fallback", 80) } : {}),
    ...(typeof result?.plannerValidationCode === "string" ? { plannerValidationCode: safeLabel(result.plannerValidationCode, "unknown_validation_code", 80) } : {}),
    ...(diagnostic ? { diagnostic } : {}),
    plan
  };
}
