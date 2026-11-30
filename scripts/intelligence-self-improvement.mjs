export function shouldRunIntelligenceSelfRepair({ eventName, now = new Date() } = {}) {
  const date = now instanceof Date ? now : new Date(now);
  return eventName === "schedule" &&
    Number.isFinite(date.getTime()) &&
    date.getUTCMinutes() < 15 &&
    date.getUTCHours() % 4 === 0;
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
        count: Math.max(0, Number(item?.taskCount) || 0)
      }))
    : [];
  return {
    attentionRequiredPackages: Math.max(0, Number(data.packages?.attentionRequiredCount) || 0),
    totalPackages: Math.max(0, Number(data.packages?.total) || 0),
    blockedTasks: blocked,
    nonRetryableFailuresInspected: Math.max(0, Number(data.nonRetryableFailureDiagnostics?.inspected) || 0),
    failureFingerprints: fingerprints
  };
}

export async function runIntelligenceSelfRepair({
  baseUrl,
  ownerToken,
  baseSha,
  eventName,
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

  const headers = { Authorization: "Bearer " + ownerToken, Accept: "application/json" };
  const diagnosticsResponse = await fetchImpl(baseUrl + "/agent/v1/work-packages/scope-diagnostics", {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  if (!diagnosticsResponse.ok) throw new Error("Self-repair diagnostics HTTP " + diagnosticsResponse.status);
  const diagnostics = await diagnosticsResponse.json();
  const summary = summarizeIntelligenceDiagnostics(diagnostics);
  const actionable = summary.attentionRequiredPackages > 0 ||
    summary.blockedTasks.some(item => item.count > 0) ||
    summary.failureFingerprints.some(item => item.count > 0);
  if (!actionable) return { skipped: true, reason: "no_actionable_failures" };

  const date = now instanceof Date ? now : new Date(now);
  const cycleKey = date.toISOString().slice(0, 13).replace(/[-:]/g, "");
  const mission = [
    "Autonomous MEHRAN INTELLIGENCE self-repair cycle. Diagnose the highest-priority actionable failures using the sanitized evidence below.",
    "Inspect only the minimum relevant allowlisted source files. Identify a specific root cause before proposing a fix.",
    "If evidence is sufficient, create at most one bounded single-file code patch proposal for a non-sensitive application or Intelligence executor source file, then let the isolated proposal runner test it and open a draft review PR.",
    "Do not modify authentication, authorization, security policy, secrets, credentials, wallet, transactions, personal data, workflows, deployment configuration, or migrations. Never request or expose secret values.",
    "If evidence is insufficient, create read-only inspection tasks and state exactly what evidence is missing. Do not invent a fix.",
    "Sanitized failure evidence: " + JSON.stringify(summary)
  ].join("\n");

  const response = await fetchImpl(baseUrl + "/agent/v1/missions/plan", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      mission,
      baseSha,
      idempotencyKey: "intelligence-self-repair:" + cycleKey,
      ownerUid: "mehran_intelligence",
      automatic: true
    }),
    signal: AbortSignal.timeout(45000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Self-repair mission planning HTTP " + response.status + ": " + String(result.error || "request failed").slice(0, 180));
  return {
    success: result.success === true,
    duplicate: result.duplicate === true,
    workPackageId: result.workPackageId || null,
    status: result.status || null,
    taskCount: Number(result.taskCount) || 0,
    planner: result.planner?.provider || "unknown",
    cycleKey
  };
}
