/**
 * Deterministic, quota-free grouping of diagnostic findings by likely shared cause.
 * This is a classification aid, not proof of causality; it never reads file contents.
 * Recurrence describes frequency only and must not be interpreted as causal confidence.
 */
const RULES = [
  { key: "source_syntax", label: "Source syntax defects", match: code => /(?:source_syntax|syntax_invalid)/i.test(code) },
  { key: "module_resolution", label: "Module or import resolution", match: code => /(?:import|module_resolution)/i.test(code) },
  { key: "workflow_configuration", label: "GitHub Actions workflow configuration", match: code => /(?:workflow_yaml|github_native_workflow_invalid)/i.test(code) },
  { key: "asset_references", label: "Missing local assets or references", match: code => /(?:html_media|css_asset|external_html_script|missing_asset)/i.test(code) },
  { key: "queue_integrity", label: "GitHub-native repair queue integrity", match: code => /^(?:queue_|failed_mission_|recent_github_native_mission_failure)/i.test(code) },
  { key: "repair_execution", label: "Repair execution or test verification", match: code => /(?:mission_execution|repair_isolation|repository_tests|isolated_repair)/i.test(code) },
  { key: "security_policy", label: "Security or patch-policy constraints", match: code => /(?:security|policy|protected_source)/i.test(code) }
];
const severityRank = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
export function groupDiagnosticFindings(findings = []) {
  const groups = new Map();
  for (const finding of Array.isArray(findings) ? findings : []) {
    if (!finding || typeof finding.code !== "string" || !finding.code.trim()) continue;
    const code = finding.code.trim().slice(0, 100);
    const rule = RULES.find(item => item.match(code));
    const key = rule?.key || "finding:" + code;
    const label = rule?.label || "Unclassified diagnostic: " + code;
    if (!groups.has(key)) groups.set(key, { rootCauseKey: key, label, count: 0, maxSeverity: "info", findingCodes: new Set(), affectedTargets: new Set() });
    const group = groups.get(key);
    group.count += 1;
    group.findingCodes.add(code);
    const severity = typeof finding.severity === "string" ? finding.severity.toLowerCase() : "info";
    if ((severityRank[severity] ?? 0) > (severityRank[group.maxSeverity] ?? 0)) group.maxSeverity = severityRank[severity] === undefined ? "info" : severity;
    if (typeof finding.targetPath === "string" && finding.targetPath.length <= 240) group.affectedTargets.add(finding.targetPath);
  }
  return [...groups.values()].map(group => ({
    rootCauseKey: group.rootCauseKey, label: group.label, count: group.count,
    maxSeverity: group.maxSeverity,
    recurrence: group.count >= 3 ? "frequent" : group.count === 2 ? "repeated" : "single",
    findingCodes: [...group.findingCodes].sort().slice(0, 20),
    affectedTargets: [...group.affectedTargets].sort().slice(0, 20)
  })).sort((a, b) =>
    (severityRank[b.maxSeverity] ?? 0) - (severityRank[a.maxSeverity] ?? 0) ||
    b.count - a.count || a.rootCauseKey.localeCompare(b.rootCauseKey)
  );
}
