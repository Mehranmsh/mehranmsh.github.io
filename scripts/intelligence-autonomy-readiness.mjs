const CONTRACTS = Object.freeze([
  ["task_claim_and_result", "scripts/intelligence-agent.mjs", ["/agent/v1/tasks/next", "/result"]],
  ["worker_task_claim_policy", "worker.js", ['url.searchParams.get("mode") || "deterministic"', "areAutomaticIntelligenceAIPatchTasksEnabled(env)", "ai_patch_tasks_disabled"]],
  ["capability_policy", "scripts/intelligence-capabilities.mjs", ["INTELLIGENCE_CAPABILITIES", "validateIntelligenceCapabilityRequest", "user_data_access", "transaction_execution", "read_secrets", "wallet_operations"]],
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
  ["draft_pr_gate", "scripts/intelligence-proposal-pr-runner.mjs", ["/pulls", "draft: true", "applyValidatedPatchInMemory"]],
  ["independent_recovery", "scripts/intelligence-recovery-supervisor.cjs", ["assessTaskOutcome", "attentionRequired"]],
  ["scheduled_runner", ".github/workflows/mehran-intelligence-runner.yml", ["runIntelligenceSelfRepair", "source_security_audit", "inspect_repository", "run_repository_tests", "propose_code_patch"]]
]);

const APPLICATION_MODULES = Object.freeze([
  { id: "social", roots: ["social/"], entrypoints: [], pageMarker: 'id="page-social"' },
  { id: "nexus", roots: ["nexus/"], entrypoints: [], pageMarker: 'id="page-nexus"' },
  { id: "ai", roots: ["ai/"], entrypoints: [], pageMarker: 'id="page-ai"' },
  { id: "music", roots: ["music-studio/"], entrypoints: ["music-studio.html"] },
  { id: "studio", roots: ["studio/"], entrypoints: [] }
]);
const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec)\.(?:mjs|cjs|js|ts)$/i;
const SOURCE_FILE = /\.(?:mjs|cjs|js|jsx|ts|tsx|html|css|py)$/i;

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

function inspectApplicationModules(sources) {
  const paths = [...sources.keys()];
  const details = APPLICATION_MODULES.map((module) => {
    const modulePaths = paths.filter((path) =>
      module.roots.some((root) => path.startsWith(root)) || module.entrypoints.includes(path) ||
      (path === "index.html" && module.pageMarker && sources.get(path).includes(module.pageMarker))
    );
    const sourcePaths = modulePaths.filter((path) => SOURCE_FILE.test(path) && !TEST_FILE.test(path));
    const tests = modulePaths.filter((path) => TEST_FILE.test(path));
    const relatedTests = paths.filter((path) => TEST_FILE.test(path) && !modulePaths.includes(path) &&
      (module.roots.some((root) => sources.get(path).includes(root)) ||
       (module.pageMarker && sources.get(path).includes(module.pageMarker.match(/page-[a-z0-9-]+/i)?.[0] || module.pageMarker)) ||
       module.entrypoints.some((entrypoint) => sources.get(path).includes(entrypoint))));
    const entrypoints = module.entrypoints.filter((path) => sources.has(path));
    if (module.pageMarker && modulePaths.includes("index.html")) entrypoints.push("index.html#" + module.pageMarker.match(/page-[a-z0-9-]+/i)?.[0]);
    const htmlEntrypoints = modulePaths.filter((path) => /\.html$/i.test(path) && !(path === "index.html" && module.pageMarker));
    return {
      id: module.id,
      present: modulePaths.length > 0,
      sourceFileCount: sourcePaths.length,
      testFileCount: tests.length,
      relatedTestFileCount: relatedTests.length,
      relatedTestFiles: relatedTests.slice(0, 20),
      entrypoints: [...new Set([...entrypoints, ...htmlEntrypoints])].sort(),
      testEvidence: tests.length > 0 ? "module_local_tests_found" : relatedTests.length > 0 ? "cross_module_test_references_found" : "no_module_test_evidence",
      coverageAssessment: tests.length > 0 || relatedTests.length > 0 ? "test_files_present_review_required" : "coverage_not_demonstrated"
    };
  });
  return {
    modules: Object.fromEntries(details.map((item) => [item.id, item.present])),
    details,
    presentCount: details.filter((item) => item.present).length,
    moduleCount: details.length,
    modulesWithoutLocalTests: details.filter((item) => item.present && item.testFileCount === 0).map((item) => item.id)
  };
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
  const applicationModuleAudit = inspectApplicationModules(sources);
  const testFiles = [...sources.keys()].filter((path) => TEST_FILE.test(path));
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
    applicationModules: applicationModuleAudit.modules,
    applicationModuleAudit,
    testFileCount: testFiles.length,
    testFiles: testFiles.slice(0, 100),
    limitations: [
      "Static source markers do not prove runtime execution or service health.",
      "Module-local test files are evidence of test presence only; they do not prove test quality or passing results.",
      "A passing readiness audit does not replace CI, end-to-end tests, or production verification.",
      "Secrets, user data, wallet data, and transaction execution are outside this audit."
    ]
  };
}
