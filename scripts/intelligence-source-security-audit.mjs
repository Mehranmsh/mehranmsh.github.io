/**
 * Convert the bounded repository inventory into a deterministic source-security
 * report. This reuses the same read-only evidence gathered by inspect_repository;
 * it never reads secrets, user data, wallet data, or executes repository code.
 */
export function summarizeSourceSecurityAudit(inspection) {
  if (!inspection || inspection.status !== "completed" || typeof inspection.result !== "string") {
    return { status: "blocked", result: "Source security audit could not obtain a complete bounded repository inventory." };
  }
  let report;
  try { report = JSON.parse(inspection.result); }
  catch {
    return { status: "blocked", result: "Source security audit inventory was not valid structured evidence." };
  }
  const safety = report.safetyBoundaryAudit;
  const platform = report.platformAudit;
  const dependencies = report.dependencyAudit;
  if (!report.inventory || !report.commitSha ||
      safety?.status !== "completed" || platform?.status !== "completed" ||
      dependencies?.status !== "completed") {
    return { status: "blocked", result: "Source security audit is missing one or more required read-only audit sections; no partial pass was reported." };
  }
  return {
    status: "completed",
    result: JSON.stringify({
      mode: "bounded_read_only_source_security_audit",
      commitSha: report.commitSha,
      inventorySummary: report.inventorySummary,
      safetyBoundaryAudit: safety,
      platformAudit: platform,
      dependencyAudit: dependencies,
      limitations: [
        "Static source checks do not prove runtime security or absence of vulnerabilities.",
        "No secrets, user data, wallet data, private credentials, or production systems were accessed."
      ]
    })
  };
}
