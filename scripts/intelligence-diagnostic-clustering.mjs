/**
 * Deterministic, quota-free grouping of diagnostic findings by likely shared cause.
 * This is a classification aid, not proof of causality; it never reads file contents.
 * Recurrence describes frequency only and must not be interpreted as causal confidence.
 */
const RULES = [
  { key: "source_syntax", label: "Source syntax defects", match: code => /(?:source_syntax|syntax_invalid)/i.test(code) },
  { key: "module_resolution", label: "Module or import resolution", match: code => /(?:import|module_resolution)/i.test(code) },
  { key: "workflow_configuration", label: "GitHub Actions and runtime configuration", match: code => /(?:workflow_yaml|github_native_workflow_invalid|wrangler_config|high_frequency_worker_cron)/i.test(code) },
  { key: "d1_runtime", label: "Cloudflare D1 runtime, quota, and schema failures", match: code => /^d1_(?:internal_error|json1_unsupported|schema_mismatch|quota_exceeded|binding_missing|query_timeout|transaction_conflict)$/i.test(code) },
  { key: "migration", label: "Database migration failures", match: code => /^(?:migration|migration_failure)$/i.test(code) },
  { key: "repository_scan_coverage", label: "Repository scan coverage and unreadable source evidence", match: code => /^(?:repository_scan_incomplete|unsupported_source_syntax_scan|source_scan_limit_exceeded|critical_path_missing)$/i.test(code) },
  { key: "asset_references", label: "Missing local assets or references", match: code => /(?:html_media|css_asset|external_html_script|missing_asset)/i.test(code) },
  { key: "ai_transport", label: "AI provider transport, quota, or response failures", match: code => /^(?:ai_model_|ai_provider_|ai_patch_|ai_budget_)/i.test(code) },
  { key: "test_authoring", label: "Generated test authoring and isolated validation", match: code => /^(?:isolated_test_authoring_failed|test_authoring_)/i.test(code) },
  { key: "repair_test_verification", label: "Product repair test verification", match: code => /^(?:isolated_repair_tests_failed|repository_tests_failed)$/i.test(code) },
  { key: "stale_mission", label: "Stale mission base SHA and retry lifecycle", match: code => /(?:stale_.*base|base_sha_stale)/i.test(code) },
  { key: "repair_branch_integrity", label: "Repair branch integrity conflicts requiring manual review", match: code => /^repair_branch_integrity_/i.test(code) },
  { key: "repair_pull_request", label: "Repair pull request lifecycle", match: code => /^repair_pull_request_/i.test(code) },
  { key: "queue_integrity", label: "GitHub-native repair queue integrity", match: code => /^(?:queue_|failed_mission_|github_native_task_queue_integrity_failure$)/i.test(code) },
  { key: "repair_execution", label: "Repair execution or test verification", match: code => /(?:mission_execution|repair_isolation|repository_tests|isolated_repair)/i.test(code) },
  { key: "security_policy", label: "Security or patch-policy constraints", match: code => /(?:security|policy|protected_source)/i.test(code) }
];
const severityRank = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
function isSafeDiagnosticEvidencePath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= 240 &&
    /^[A-Za-z0-9._/-]+$/.test(path) && !path.startsWith("/") &&
    !path.split("/").some(part => !part || part === "." || part === "..");
}
export function groupDiagnosticFindings(findings = []) {
  const groups = new Map();
  for (const finding of Array.isArray(findings) ? findings : []) {
    if (!finding || typeof finding.code !== "string" || !finding.code.trim()) continue;
    const code = finding.code.trim().slice(0, 100);
    const failureCode = code === "recent_github_native_mission_failure" &&
      typeof finding.failureCode === "string" && /^[a-z0-9_]{1,80}$/.test(finding.failureCode)
      ? finding.failureCode : "";
    const repairFailureClass = code === "recent_github_native_mission_failure" &&
      typeof finding.repairFailureClass === "string" && /^[a-z0-9_]{1,80}$/.test(finding.repairFailureClass)
      ? finding.repairFailureClass : "";
    const repairFailureClasses = code === "recent_github_native_mission_failure" &&
      Array.isArray(finding.repairFailureClasses)
      ? [...new Set(finding.repairFailureClasses.filter(value => typeof value === "string" && /^[a-z0-9_]{1,80}$/.test(value)))]
      : (repairFailureClass ? [repairFailureClass] : []);
    const primaryRepairFailureClass = repairFailureClasses.find(value => value.startsWith("d1_")) || repairFailureClass;
    const repairFailureContext = code === "recent_github_native_mission_failure" &&
      finding.repairFailureContext && typeof finding.repairFailureContext === "object"
      ? {
          ...(typeof finding.repairFailureContext.stage === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(finding.repairFailureContext.stage)
            ? { stage: finding.repairFailureContext.stage } : {}),
          ...(typeof finding.repairFailureContext.operation === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(finding.repairFailureContext.operation)
            ? { operation: finding.repairFailureContext.operation } : {})
        } : null;
    const classificationCode = primaryRepairFailureClass.startsWith("d1_") ||
      (failureCode === "unclassified_repair_failure" && primaryRepairFailureClass)
      ? primaryRepairFailureClass : failureCode || code;
    const rule = RULES.find(item => item.match(classificationCode));
    const key = rule?.key || "finding:" + classificationCode;
    const label = rule?.label || "Unclassified diagnostic: " + classificationCode;
    if (!groups.has(key)) groups.set(key, { rootCauseKey: key, label, count: 0, maxSeverity: "info", findingCodes: new Set(), failureCodes: new Set(), repairFailureClasses: new Set(), repairFailureContexts: new Map(), affectedTargets: new Set(), evidencePaths: new Set(), findingTargets: [] });
    const group = groups.get(key);
    group.count += 1;
    group.findingCodes.add(code);
    if (failureCode) group.failureCodes.add(failureCode);
    for (const value of repairFailureClasses) group.repairFailureClasses.add(value);
    if (repairFailureContext && Object.keys(repairFailureContext).length) {
      group.repairFailureContexts.set(JSON.stringify(repairFailureContext), repairFailureContext);
    }
    const evidencePaths = [
      ...(typeof finding.evidencePath === "string" ? [finding.evidencePath] : []),
      ...(Array.isArray(finding.evidencePaths) ? finding.evidencePaths : [])
    ];
    for (const path of evidencePaths) {
      if (!isSafeDiagnosticEvidencePath(path) || group.evidencePaths.has(path)) continue;
      group.evidencePaths.add(path);
    }
    const severity = typeof finding.severity === "string" ? finding.severity.toLowerCase() : "info";
    if ((severityRank[severity] ?? 0) > (severityRank[group.maxSeverity] ?? 0)) group.maxSeverity = severityRank[severity] === undefined ? "info" : severity;
    if (typeof finding.targetPath === "string" && finding.targetPath.length <= 240) {
      group.affectedTargets.add(finding.targetPath);
      group.findingTargets.push({ code, targetPath: finding.targetPath,
        ...(failureCode ? { failureCode } : {}),
        ...(typeof finding.failureObservedAt === "string" && Number.isFinite(Date.parse(finding.failureObservedAt))
          ? { failureObservedAt: finding.failureObservedAt } : {}),
        targetKind: finding.targetKind === "test" ? "test" : "source", severity,
        ...(typeof finding.missingSpecifier === "string" ? { missingSpecifier: finding.missingSpecifier.slice(0, 180) } : {}),
        ...(["referencedTargetPath", "referenceSource", "referenceKind", "referenceTag", "referenceAttribute"].reduce((out, key) => {
          if (typeof finding[key] === "string" && finding[key].length <= 240) out[key] = finding[key];
          return out;
        }, {})),
        ...(["referenceIndex", "inlineStyleIndex", "inlineScriptIndex"].reduce((out, key) => {
          if (Number.isSafeInteger(finding[key]) && finding[key] > 0) out[key] = finding[key];
          return out;
        }, {})),
        ...(typeof finding.inlineScriptSha256 === "string" && /^[a-f0-9]{64}$/.test(finding.inlineScriptSha256)
          ? { inlineScriptSha256: finding.inlineScriptSha256 } : {}),
        ...(typeof finding.scriptModule === "boolean" ? { scriptModule: finding.scriptModule } : {})
      });
      if (Array.isArray(finding.controlEvidence)) {
        for (const control of finding.controlEvidence) {
          if (!Number.isSafeInteger(control?.controlIndex) || control.controlIndex < 1 ||
              typeof control.tag !== "string" || !/^[a-f0-9]{64}$/.test(String(control.sourceSha256 || ""))) continue;
          group.findingTargets.push({
            code, targetPath: finding.targetPath,
            ...(failureCode ? { failureCode } : {}),
            targetKind: "source", severity,
            controlIndex: control.controlIndex, controlTag: control.tag,
            ...(typeof control.id === "string" ? { controlId: control.id } : {}),
            controlSourceSha256: control.sourceSha256
          });
        }
      }
    }
    if (typeof finding.testTargetPath === "string" && finding.testTargetPath.length <= 240) {
      group.affectedTargets.add(finding.testTargetPath);
      group.findingTargets.push({ code, targetPath: finding.testTargetPath,
        ...(failureCode ? { failureCode } : {}),
        ...(typeof finding.failureObservedAt === "string" && Number.isFinite(Date.parse(finding.failureObservedAt))
          ? { failureObservedAt: finding.failureObservedAt } : {}),
        targetKind: "test", severity,
        ...(Array.isArray(finding.sourceCandidatePaths) && finding.sourceCandidatePaths.length <= 40 && finding.sourceCandidatePaths.every(path => typeof path === "string" && path.length <= 240)
          ? { sourceCandidatePaths: [...new Set(finding.sourceCandidatePaths)].sort() } : {}),
        ...(Number.isSafeInteger(finding.sourceCandidatePathsTruncated) && finding.sourceCandidatePathsTruncated > 0
          ? { sourceCandidatePathsTruncated: Math.min(finding.sourceCandidatePathsTruncated, 1000) } : {}) });
    }
  }
  return [...groups.values()].map(group => ({
    rootCauseKey: group.rootCauseKey, label: group.label, count: group.count,
    maxSeverity: group.maxSeverity,
    recurrence: group.count >= 3 ? "frequent" : group.count === 2 ? "repeated" : "single",
    findingCodes: [...group.findingCodes].sort(),
    ...(group.failureCodes.size ? { failureCodes: [...group.failureCodes].sort().slice(0, 20) } : {}),
    ...(group.repairFailureClasses.size ? { repairFailureClasses: [...group.repairFailureClasses].sort() } : {}),
    ...(group.repairFailureContexts.size ? { repairFailureContexts: [...group.repairFailureContexts.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) } : {}),
    // Retain every affected path so a large group cannot hide eligible targets
    // beyond an arbitrary display cap before the repair bridge evaluates it.
    affectedTargets: [...group.affectedTargets].sort(),
    ...(group.evidencePaths.size ? { evidencePaths: [...group.evidencePaths].sort() } : {}),
    ...(group.findingTargets.length ? { findingTargets: group.findingTargets
      .sort((a, b) => a.code.localeCompare(b.code) ||
        (a.targetKind || "").localeCompare(b.targetKind || "") || a.targetPath.localeCompare(b.targetPath))
      .slice() } : {})
  })).sort((a, b) =>
    (severityRank[b.maxSeverity] ?? 0) - (severityRank[a.maxSeverity] ?? 0) ||
    b.count - a.count || a.rootCauseKey.localeCompare(b.rootCauseKey)
  );
}
