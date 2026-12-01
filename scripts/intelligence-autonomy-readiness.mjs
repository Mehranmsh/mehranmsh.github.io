const CONTRACTS = Object.freeze([
  ["task_claim_and_result", "scripts/intelligence-agent.mjs", ["/agent/v1/tasks/next", "/result"]],
  ["capability_policy", "scripts/intelligence-capabilities.mjs", ["INTELLIGENCE_CAPABILITIES", "validateIntelligenceCapabilityRequest"]],
  ["failure_diagnostics", "scripts/intelligence-executor-diagnostics.mjs", ["serializeExecutorFailure", "extractSafeExecutorStage"]],
  ["root_cause_planning", "scripts/intelligence-remediation-planner.mjs", ["FAILURE_CATEGORIES", "read-only remediation planner"]],
  ["checkpoint_integrity", "scripts/intelligence-checkpoint.mjs", ["verifyIntelligenceResultCheckpoint"]],
  ["retry_governance", "scripts/intelligence-error-quarantine.mjs", ["shouldRetryIntelligenceTaskResult"]],
  ["self_repair", "scripts/intelligence-self-improvement.mjs", ["runIntelligenceSelfRepair", "shouldRunIntelligenceSelfRepair"]],
  ["patch_policy", "scripts/intelligence-patch-policy.mjs", ["validatePatchProposal", "isAllowedPatchPath"]],
  ["patch_generation", "scripts/intelligence-patch-generation-service.mjs", ["generatePatchArtifact", "validateGeneratedPatch"]],
  ["patch_artifact_integrity", "scripts/intelligence-patch-artifact.mjs", ["createPatchArtifactRecord", "verifyPatchArtifactRecord"]],
  ["private_patch_storage", "scripts/intelligence-private-patch-store.mjs", ["storePrivatePatchArtifact", "verifyPrivatePatchArtifactAtPath"]],
  ["patch_application", "scripts/intelligence-patch-apply.mjs", ["applyValidatedPatchInMemory", "mode:\"in_memory_only\""]],
  ["draft_pr_gate", "scripts/intelligence-proposal-pr-runner.mjs", ["/pulls", "draft: true", "isolated repository test suite"]],
  ["independent_recovery", "scripts/intelligence-recovery-supervisor.cjs", ["assessTaskOutcome", "attentionRequired"]],
  ["scheduled_runner", ".github/workflows/mehran-intelligence-runner.yml", ["runIntelligenceSelfRepair", "source_security_audit", "inspect_repository", "run_repository_tests", "propose_code_patch"]]
]);

function sourceMap(sourceFiles) {
  if (!Array.isArray(sourceFiles) || sourceFiles.length > 5000) return null;
  const map = new Map();
  for (const item of sourceFiles) {
    if (!item || typeof item.path !== "string" || typeof item.source !== "string" ||
        item.path.startsWith("/") || item.path.split("/").includes("..") || map.has(item.path)) return null;
    map.set(item.path, item.source);
  }
  return map;
}

/**
 * Read-only static readiness audit. Presence and marker checks are evidence of
 * wiring only; they do not claim that remote services, CI, or production are healthy.
 */
export function auditIntelligenceAutonomy(sourceFiles) {
  const sources = sourceMap(sourceFiles);
  if (!sources) {
    return { status: "blocked", readiness: "unknown", reason: "invalid_source_inventory", checks: [], blockers: [] };
  }
  const checks = CONTRACTS.map(([id, path, markers]) => {
    const source = sources.get(path);
    const missingMarkers = !source ? markers : markers.filter((marker) => !source.includes(marker));
    return {
      id,
      path,
      present: typeof source === "string",
      passed: typeof source === "string" && missingMarkers.length === 0,
      missingMarkers
    };
  });
  const applicationModules = {
    social: sources.has("social.html") || [...sources.keys()].some((path) => path.startsWith("social/")),
    nexus: sources.has("nexus.html") || [...sources.keys()].some((path) => path.startsWith("nexus/")),
    ai: sources.has("ai.html") || [...sources.keys()].some((path) => path.startsWith("ai/")),
    music: sources.has("music-studio.html") || [...sources.keys()].some((path) => path.startsWith("music-studio/")),
    studio: [...sources.keys()].some((path) => path.startsWith("studio/"))
  };
  const testFiles = [...sources.keys()].filter((path) => /(?:^|\/)[^/]+\.(?:test|spec)\.(?:mjs|cjs|js|ts)$/.test(path));
  const blockers = checks.filter((check) => !check.passed).map((check) => ({
    code: check.present ? "contract_marker_missing" : "required_component_missing",
    component: check.id,
    path: check.path,
    missingMarkers: check.missingMarkers
  }));
  return {
    status: "completed",
    readiness: blockers.length ? "attention_required" : "static_contracts_present",
    evidenceMode: "bounded_static_source_inspection",
    checkedContracts: checks.length,
    passedContracts: checks.filter((check) => check.passed).length,
    blockers,
    checks,
    applicationModules,
    testFileCount: testFiles.length,
    testFiles: testFiles.slice(0, 100),
    limitations: [
      "Static source markers do not prove runtime execution or service health.",
      "A passing readiness audit does not replace CI, end-to-end tests, or production verification.",
      "Secrets, user data, wallet data, and transaction execution are outside this audit."
    ]
  };
}
