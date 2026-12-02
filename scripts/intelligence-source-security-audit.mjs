/**
 * Convert the shared bounded repository inventory into the Worker-accepted
 * deterministic source-security report. No credentials, user data, wallets,
 * external systems, or source execution are involved.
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
  const evidence = report.sourceFileEvidence || {};
  const requiredPlatformAudits = [
    "routeSurface", "migrationInventory", "workflowSafety",
    "frontendSurface", "ciIsolation", "outboundCalls"
  ];
  const platformAuditsComplete = platform?.status === "completed" &&
    requiredPlatformAudits.every(name => platform[name]?.status === "completed") &&
    Number.isInteger(platform.findingCount) && platform.findingCount >= 0;
  if (!report.inventory || !/^[a-f0-9]{40}$/.test(report.commitSha) ||
      safety?.status !== "completed" || !Number.isInteger(safety.findingCount) || safety.findingCount < 0 ||
      !platformAuditsComplete ||
      dependencies?.status !== "completed" ||
      !Number.isInteger(dependencies.unresolvedCount) || dependencies.unresolvedCount < 0 ||
      !Number.isInteger(dependencies.cycleCount) || dependencies.cycleCount < 0 ||
      report.toolchainAudit?.status !== "completed" ||
      !Number.isInteger(report.toolchainAudit.findingCount) || report.toolchainAudit.findingCount < 0 ||
      !evidence["worker.js"] || !evidence[".github/workflows/mehran-intelligence-runner.yml"]) {
    return { status: "blocked", result: "Source security audit is missing one or more required read-only audit sections; no partial pass was reported." };
  }
  const checks = [
    {
      id: "repository_inventory_complete",
      passed: report.inventorySummary?.filesInspected > 0 && /^[a-f0-9]{64}$/.test(report.inventorySummary?.inventorySha256 || ""),
      detail: "Bounded tracked-source inventory and immutable inventory digest were verified."
    },
    {
      id: "local_dependency_resolution",
      passed: dependencies.unresolvedCount === 0,
      detail: "Local dependency audit reported " + Number(dependencies.unresolvedCount || 0) + " unresolved imports."
    },
    {
      id: "dependency_cycle_review",
      passed: dependencies.cycleCount === 0,
      detail: "Local dependency audit reported " + Number(dependencies.cycleCount || 0) + " dependency cycles."
    },
    {
      id: "intelligence_toolchain_contract",
      passed: report.toolchainAudit?.status === "completed" && report.toolchainAudit.findingCount === 0,
      detail: "Capability, scheduler, runner, and proposal outbox contract audit completed."
    },
    {
      id: "privileged_capability_boundaries",
      passed: safety.findingCount === 0,
      detail: "Read-only audit checked secret, wallet, arbitrary-shell, merge, and deployment boundaries."
    },
    {
      id: "platform_surface_review",
      passed: platform.findingCount === 0,
      detail: "Static route, migration, workflow, frontend, CI, and outbound-call review completed."
    }
  ];
  const passed = checks.filter(item => item.passed).length;
  const failed = checks.length - passed;
  return {
    status: "completed",
    result: JSON.stringify({
      type: "source_security_audit",
      generatedAt: new Date().toISOString(),
      mode: "deterministic_read_only_static_audit",
      files: {
        "worker.js": evidence["worker.js"],
        ".github/workflows/mehran-intelligence-runner.yml": evidence[".github/workflows/mehran-intelligence-runner.yml"]
      },
      summary: { checks: checks.length, passed, failed, status: failed === 0 ? "passed" : "attention_required" },
      checks,
      limitations: [
        "Static source checks do not prove runtime security or absence of vulnerabilities.",
        "No secrets, user data, wallet data, private credentials, or production systems were accessed.",
        "The audit inventories bounded tracked source and does not execute repository content."
      ]
    })
  };
}
