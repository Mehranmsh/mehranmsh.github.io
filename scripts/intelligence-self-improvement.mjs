import { buildIntelligenceRemediationPlan } from "./intelligence-remediation-planner.mjs";

export function isSafeIntelligenceSelfRepairOutcome(result = {}) {
  if (result?.success === true && typeof result.workPackageId === "string" && result.workPackageId.length > 0) {
    return true;
  }
  // Explicit skips and degraded Worker states must not fail the whole runner cycle.
  // GitHub-native autonomy covers independent repair when Worker mission planning is unavailable.
  if (result?.skipped === true) return true;
  if (result?.degraded === true) return true;
  return false;
}

export function shouldRunIntelligenceSelfRepair({ eventName, now = new Date() } = {}) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) return false;
  return eventName === "workflow_dispatch" || eventName === "schedule" || eventName === "push";
}

export function summarizeIntelligenceDiagnostics(data = {}) {
  const fingerprints = Array.isArray(data.nonRetryableFailureDiagnostics?.failureFingerprints)
    ? data.nonRetryableFailureDiagnostics.failureFingerprints.slice(0, 8).map(item => ({
        actionType: String(item?.actionType || "other").slice(0, 48),
        id: String(item?.id || "unclassified_failure").slice(0, 64),
        priority: item?.priority === "high" ? "high" : "medium",
        rootCause: String(item?.rootCause || "").slice(0, 180),
        recommendation: String(item?.recommendation || "").slice(0, 240),
        count: Math.max(0, Number(item?.count) || 0)
      }))
    : [];
  const blocked = Array.isArray(data.blockedTaskCauses)
    ? data.blockedTaskCauses.slice(0, 8).map(item => ({
        cause: String(item?.cause || "unknown").slice(0, 48),
        count: Math.max(0, Number(item?.taskCount ?? item?.count) || 0)
      }))
    : [];
  const categories = Array.isArray(data.nonRetryableFailureDiagnostics?.categories)
    ? data.nonRetryableFailureDiagnostics.categories.slice(0, 12).map(item => ({
        actionType: String(item?.actionType || "other").slice(0, 48),
        category: String(item?.category || "unknown").slice(0, 64),
        count: Math.max(0, Number(item?.taskCount ?? item?.count) || 0)
      }))
    : [];
  const taskEligibility = Array.isArray(data.taskEligibility)
    ? data.taskEligibility.slice(0, 8).map(item => ({
        eligibility: String(item?.eligibility || "unknown").slice(0, 48),
        count: Math.max(0, Number(item?.taskCount ?? item?.count) || 0)
      }))
    : [];
  const activePackages = Math.max(0, Number(data.packages?.attentionRequiredCount) || 0);
  const generatorLockActive = data.generatorLock?.leaseActive === true;
  const reconcilableBlockers = Array.isArray(data.attentionRequiredDiagnostics?.taskBreakdown)
    ? data.attentionRequiredDiagnostics.taskBreakdown.slice(0, 12).map(item => ({
        id: String(item?.workPackageId || item?.id || "").slice(0, 80),
        updatedAt: String(item?.updatedAt || "").slice(0, 40)
      })).filter(item => item.id)
    : [];
  const activePackagesAreStale = reconcilableBlockers.length > 0;
  return {
    fingerprints,
    blocked,
    categories,
    taskEligibility,
    activePackages,
    generatorLockActive,
    reconcilableBlockers,
    activePackagesAreStale,
    partial: data.partial === true || data.routineOnly === true
  };
}

export async function runIntelligenceSelfRepair({
  baseUrl,
  ownerToken,
  baseSha,
  eventName,
  runId,
  now = new Date(),
  fetchImpl = fetch
} = {}) {
  try {
    if (!shouldRunIntelligenceSelfRepair({ eventName, now })) {
      return { skipped: true, reason: "outside_scheduled_self_repair_window" };
    }
    if (typeof baseUrl !== "string" || !/^https:\/\//.test(baseUrl) ||
        typeof ownerToken !== "string" || ownerToken.length < 40 ||
        typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) {
      return { skipped: true, reason: "owner_or_repository_identity_unavailable" };
    }

    const headers = { Authorization: "Bearer " + ownerToken, Accept: "application/json" };
    const diagnosticsResponse = await fetchImpl(baseUrl + "/agent/v1/work-packages/scope-diagnostics", {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    const diagnosticsPayload = await diagnosticsResponse.json().catch(() => ({}));
    if (!diagnosticsResponse.ok) {
      return {
        skipped: true,
        degraded: true,
        reason: "diagnostics_unavailable",
        httpStatus: diagnosticsResponse.status
      };
    }

    let diagnostics = diagnosticsPayload;
    let summary = summarizeIntelligenceDiagnostics(diagnostics);

    // Routine-only / partial diagnostics are not enough evidence to plan Worker self-repair.
    if (summary.partial) {
      return {
        skipped: true,
        degraded: true,
        reason: "diagnostics_partial_or_routine_only",
        activePackages: summary.activePackages
      };
    }

    if (summary.generatorLockActive) {
      return { skipped: true, reason: "active_work_package_exists", activePackages: summary.activePackages, generatorLockActive: true };
    }

    if (summary.activePackages > 0) {
      return {
        skipped: true,
        reason: "active_work_package_exists",
        activePackages: summary.activePackages,
        generatorLockActive: false
      };
    }

    if (!summary.fingerprints.length && !summary.blocked.length && !summary.categories.length) {
      return { skipped: true, reason: "no_actionable_failures" };
    }

    const plan = buildIntelligenceRemediationPlan({
      nonRetryableFailureDiagnostics: { categories: summary.categories },
      failureFingerprints: summary.fingerprints,
      blockedTaskCauses: summary.blocked,
      taskEligibility: summary.taskEligibility
    });

    const missionKey = (eventName === "workflow_dispatch" && runId)
      ? String(runId).slice(0, 40)
      : baseSha.slice(0, 12);

    const mission = [
      "Bounded autonomous self-repair from failure evidence.",
      "Prefer deterministic repository checks and tests.",
      "Do not use AI unless explicitly required for a selected complex analysis."
    ].join(" ");

    const response = await fetchImpl(baseUrl + "/agent/v1/missions/plan", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        mission,
        baseSha,
        idempotencyKey: "intelligence-self-repair:" + missionKey,
        remediationPlan: plan
      }),
      signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        skipped: true,
        degraded: true,
        reason: "mission_plan_unavailable",
        httpStatus: response.status,
        error: String(result?.error || "request failed").slice(0, 180)
      };
    }

    const workPackageId = result?.workPackageId || result?.workPackage?.id || null;
    if (typeof workPackageId === "string" && workPackageId.length > 0) {
      return { success: true, workPackageId, plan };
    }

    return {
      skipped: true,
      degraded: true,
      reason: "mission_plan_missing_package_id",
      resultKeys: Object.keys(result || {}).slice(0, 12)
    };
  } catch (error) {
    return {
      skipped: true,
      degraded: true,
      reason: "self_repair_exception",
      errorName: String(error?.name || "Error").slice(0, 40),
      errorMessage: String(error?.message || error).slice(0, 180)
    };
  }
}
