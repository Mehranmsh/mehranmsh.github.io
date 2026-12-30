import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("root-cause runner carries 40 source candidates plus the reproduced test file", () => {
  const runner = readFileSync("scripts/intelligence-github-native-root-cause-analysis-runner.mjs", "utf8");
  assert.match(runner, /sourceCandidatePaths\.length > 40/);
  assert.match(runner, /files\.length > 81/);
  assert.match(runner, /maxPaths: Math\.max\(0, 81 - files\.length\)/);
});

test("bounded repair workflow dispatches leased operational-risk tasks through lease recovery", () => {
  const workflow = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
  const executor = readFileSync("scripts/intelligence-github-native-task-executor.mjs", "utf8");
  assert.match(workflow, /findIndex\(status => status === "leased"\)/);
  assert.match(workflow, /\["queued", "leased", "completed"\]\.includes\(status\)/);
  assert.match(workflow, /GITHUB_NATIVE_TASK_STATUS/);
  assert.match(executor, /recoverExpiredGithubNativeTaskLeases\(\);\s*const claim = claimNextGithubNativeTask/);
  assert.match(executor, /taskId \? "requested_task_not_queued" : "queue_empty"/);
});

test("does not mark isolated GitHub-native quota paths as blocking legacy risks", async () => {
  const { inspectLegacyIndependenceConfiguration } = await import("./intelligence-github-native-tick.mjs");
  const wrangler = {
    vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" },
    d1_databases: [{ binding: "DB", database_name: "legacy-app-db" }]
  };
  const isolated = inspectLegacyIndependenceConfiguration(wrangler, {
    referencesD1: true, schedulingDisabled: true
  }, {
    routineInferenceBlocked: true,
    complexInferenceAllowed: true
  });
  assert.deepEqual(isolated, []);
  const unguardedAi = inspectLegacyIndependenceConfiguration(wrangler, {
    referencesD1: true, schedulingDisabled: true
  }, {
    routineInferenceBlocked: false,
    complexInferenceAllowed: true
  });
  assert.deepEqual(unguardedAi.map(item => item.code), [
    "legacy_worker_automatic_ai_enabled_in_config"
  ]);
  const unguardedScheduler = inspectLegacyIndependenceConfiguration({
    d1_databases: [{ binding: "DB" }]
  }, { referencesD1: true, schedulingDisabled: false }, {
    routineInferenceBlocked: true,
    complexInferenceAllowed: true
  });
  assert.deepEqual(unguardedScheduler.map(item => item.code), [
    "legacy_worker_scheduled_handler_d1_dependency"
  ]);
  const enabledLegacyScheduler = inspectLegacyIndependenceConfiguration({
    vars: { MEHRAN_LEGACY_SCHEDULER_ENABLED: "true" },
    triggers: { crons: ["*/5 * * * *"] }
  }, {
    referencesD1: true, schedulingDisabled: true, guardLine: 8137, firstD1Line: 8146,
    d1CallSites: [{ operation: "prepare", line: 8172 }]
  }, {
    routineInferenceBlocked: true,
    complexInferenceAllowed: true
  });
  assert.equal(enabledLegacyScheduler.length, 1);
  assert.equal(enabledLegacyScheduler[0].configuredEnabled, true);
  assert.equal(enabledLegacyScheduler[0].triggerConfiguredInWrangler, true);
  assert.equal(enabledLegacyScheduler[0].triggerActivationUnknown, false);
  assert.deepEqual(enabledLegacyScheduler[0].d1CallSites, [{ operation: "prepare", line: 8172 }]);
});

test("preserves legacy risk inspection as read-only evidence, never confirmed repair evidence", async () => {
  const { resolveReadOnlyOperationalRiskInspection, resolveConfirmedGithubNativeDiagnostic } =
    await import("./intelligence-github-native-tick.mjs");
  const baseSha = "9".repeat(40);
  const taskResult = {
    executed: true, status: "completed", result: { success: true, evidence: {
      verified: true, inspectionOnly: true,
      observation: "read_only_configuration_evidence",
      baseSha, riskCode: "legacy_worker_d1_binding_configured",
      path: "wrangler.jsonc", sourceSha256: "a".repeat(64),
      d1BindingConfigured: true
    } }
  };
  const inspection = resolveReadOnlyOperationalRiskInspection(taskResult, { baseSha });
  assert.equal(inspection?.status, "inspected_read_only");
  assert.equal(inspection?.inspectionOnly, true);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings: [] }), null);
  const wrongSha = structuredClone(taskResult);
  wrongSha.result.evidence.baseSha = "8".repeat(40);
  assert.equal(resolveReadOnlyOperationalRiskInspection(wrongSha, { baseSha }), null);
  const wrongPath = structuredClone(taskResult);
  wrongPath.result.evidence.path = "scripts/anything.mjs";
  assert.equal(resolveReadOnlyOperationalRiskInspection(wrongPath, { baseSha }), null);
  const missingHash = structuredClone(taskResult);
  delete missingHash.result.evidence.sourceSha256;
  assert.equal(resolveReadOnlyOperationalRiskInspection(missingHash, { baseSha }), null);
});

test("confirms exact-path deterministic findings only with same-SHA rule evidence", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "b".repeat(40);
  const targetPath = "scripts/example.js";
  const rootCauseKey = "finding:standalone_debugger_statement";
  const findingCodes = ["standalone_debugger_statement"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
    baseSha, files: [{ path: targetPath, sha256: "c".repeat(64) }],
    diagnostic: { rootCauseKey, targetPath, findingCodes, digest },
    verification: { status: "confirmed", checks: [{
      path: targetPath, ruleId: "remove-standalone-debugger-v1", matchedCount: 1,
      sourceSha256: "c".repeat(64), passed: true
    }] }
  } } };
  const findings = [{ severity: "medium", code: findingCodes[0], targetPath }];
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings })?.finding_code, findingCodes[0]);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha: "d".repeat(40), findings }), null);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings: [] }), null);
  const bad = structuredClone(taskResult);
  bad.result.evidence.verification.checks[0].matchedCount = 2;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(bad, { baseSha, findings }), null);
});


test("resolves exact same-SHA CSS @import evidence into a runner-eligible create-file mission", async () => {
  const { createHash } = await import("node:crypto");
  const { resolveConfirmedGithubNativeDiagnostic } = await import("./intelligence-github-native-tick.mjs");
  const { isAllowedDiagnosticSourcePath } = await import("./intelligence-github-native-tick.mjs");
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "f".repeat(40);
  const targetPath = "assets/css/main.css";
  const referencedTargetPath = "assets/css/theme.css";
  const referenceSource = "./theme.css";
  const rootCauseKey = "finding:css_asset_target_missing";
  const findingCodes = ["css_asset_target_missing"];
  const referenceEvidence = {
    referencedTargetPath, referenceSource, referenceKind: "import", referenceIndex: 2
  };
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath, ...referenceEvidence
  })).digest("hex");
  const sourceSha256 = "a".repeat(64);
  const taskResult = {
    executed: true, status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: [{ path: targetPath, sha256: sourceSha256 }],
      diagnostic: {
        rootCauseKey, findingCodes, targetPath, ...referenceEvidence, digest
      },
      verification: { status: "confirmed", checks: [{
        path: targetPath, findingCode: "css_asset_target_missing",
        referencedTargetPath, referenceSource, referenceKind: "import",
        referenceIndex: 2, missing: true, passed: true, sourceSha256
      }] }
    } }
  };
  const findings = [{
    severity: "high", code: "css_asset_target_missing", targetPath,
    referencedTargetPath, referenceSource, referenceKind: "import",
    referenceIndex: 2, detail: "missing exact local CSS import"
  }];
  assert.equal(isAllowedDiagnosticSourcePath(targetPath), false);
  const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(verification?.status, "confirmed");
  assert.equal(verification?.reference_kind, "import");
  assert.equal(verification?.owner_sha256, sourceSha256);
  const planned = buildGithubNativeSelfRepairMission({
    baseSha, findings, diagnosticVerification: verification
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.scope.operation, "create_file");
  assert.equal(planned.mission.scope.patch_target_path, referencedTargetPath);

  const stale = structuredClone(taskResult);
  stale.result.evidence.files[0].sha256 = "b".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(stale, { baseSha, findings }), null);
});

test("bounded repair Worker transport is recognized only behind the explicit quota-gated AI mission guard", () => {
  const workflow = [
    "MEHRAN_WORKER_BASE_URL: https://example.workers.dev",
    "MEHRAN_ORCHESTRATOR_TOKEN: ${{ secrets.MEHRAN_ORCHESTRATOR_TOKEN }}"
  ].join("\n");
  const runner = [
    "const aiRequired = mission.ai_required === true || mission.scope?.ai_patch_allowed === true;",
    "if (mission.scope?.ai_patch_allowed !== true || targetPaths.length !== 1) throw new Error();",
    "await generateGithubNativeAIProposal({ baseSha, objective, targetPaths });"
  ].join("\n");
  assert.equal(isConditionallyQuotaGatedGithubNativeRepairWorkflow(
    ".github/workflows/intelligence-github-native-bounded-repair.yml", workflow, runner
  ), true);
  assert.equal(isConditionallyQuotaGatedGithubNativeRepairWorkflow(
    ".github/workflows/unrelated-scheduled-worker.yml", workflow, runner
  ), false);
  assert.equal(isConditionallyQuotaGatedGithubNativeRepairWorkflow(
    ".github/workflows/intelligence-github-native-bounded-repair.yml", workflow, runner.replace("mission.scope?.ai_patch_allowed !== true", "true"), 
  ), false);
  assert.equal(isConditionallyQuotaGatedGithubNativeRepairWorkflow(
    ".github/workflows/intelligence-github-native-bounded-repair.yml", workflow.replace("MEHRAN_ORCHESTRATOR_TOKEN", "OTHER_TOKEN"), runner
  ), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { runGithubNativeIntelligenceTick, combineGithubNativeRepositoryTestEvidence, resolveConfirmedGithubNativeDiagnostic, resolveCachedGithubNativeDiagnostics, buildGithubNativeNextActions, inspectHtmlSemanticInventory, inspectHtmlStructure, createBoundedDiagnosticSourceReader, isConditionallyQuotaGatedGithubNativeRepairWorkflow, isBlockingGithubNativeRepairWorkPackage, hasFailedGithubNativeRepairForDiagnostic, isAllowedDiagnosticSourcePath } from "./intelligence-github-native-tick.mjs";

test("queued test-authoring missions do not block bounded repair intake", () => {
  const testMission = {
    mode: "bounded_test_authoring", status: "queued", ai_required: true, d1_required: false,
    scope: {
      lane: "test_authoring",
      source_target_path: "scripts/intelligence-inspection-excerpts.mjs",
      test_target_path: "scripts/intelligence-inspection-excerpts.test.mjs",
      allowed_actions: ["inspect_repository", "propose_code_patch", "run_repository_tests"]
    }
  };
  assert.equal(isBlockingGithubNativeRepairWorkPackage({ mission: testMission }), false);
  const pythonMission = {
    ...testMission,
    scope: {
      ...testMission.scope,
      source_target_path: "scripts/import-vocalset.py",
      test_target_path: "scripts/test_import_vocalset.py"
    }
  };
  assert.equal(isBlockingGithubNativeRepairWorkPackage({ mission: pythonMission }), false);
  // Test authoring reads protected production sources but writes only the
  // separately allowlisted test target. Such missions must not block repair intake.
  for (const sourcePath of ["scripts/intelligence-ai-quota.mjs", "scripts/intelligence-agent.mjs"]) {
    const protectedSourceMission = {
      ...testMission,
      scope: {
        ...testMission.scope,
        source_target_path: sourcePath,
        test_target_path: sourcePath.replace(/\.mjs$/, ".test.mjs")
      }
    };
    assert.equal(isBlockingGithubNativeRepairWorkPackage({ mission: protectedSourceMission }), false);
  }
  assert.equal(isBlockingGithubNativeRepairWorkPackage({
    mission: { ...testMission, scope: { ...testMission.scope, test_target_path: "worker.js" } }
  }), true);
  assert.equal(isBlockingGithubNativeRepairWorkPackage({
    mission: { ...testMission, mode: "bounded_app_repair" }
  }), true);
  assert.equal(isBlockingGithubNativeRepairWorkPackage({ mission: { status: "queued", scope: {} } }), false);
});

test("GitHub-native next-action contract preserves finding and risk actions together", () => {
  assert.deepEqual(
    buildGithubNativeNextActions([{ severity: "high", code: "finding" }], [{ code: "risk" }]),
    ["repair_reported_diagnostic_findings", "review_legacy_worker_scheduler_paths"]
  );
  assert.deepEqual(
    buildGithubNativeNextActions([{ severity: "high", code: "finding" }], []),
    ["repair_reported_diagnostic_findings"]
  );
  assert.deepEqual(
    buildGithubNativeNextActions([], [{ code: "risk" }]),
    ["review_legacy_worker_scheduler_paths"]
  );
  assert.deepEqual(buildGithubNativeNextActions([], []), ["continue_github_native_schedule"]);
});

test("repair verification accepts application-source syntax findings only with exact same-SHA hash evidence", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "a".repeat(40);
  const targetPath = "src/broken.mjs";
  const sourceSha256 = "c".repeat(64);
  const rootCauseKey = "source_syntax";
  const findingCodes = ["critical_source_syntax_invalid"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const findings = [{ severity: "high", code: "critical_source_syntax_invalid", targetPath }];
  const taskResult = {
    executed: true, status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: [{ path: targetPath, sha256: sourceSha256 }],
      diagnostic: { rootCauseKey, targetPath, findingCodes, digest },
      verification: { status: "confirmed", checks: [{
        path: targetPath, passed: false, error_code: null, exit_code: 1,
        sourceSha256, stderr: "SyntaxError: Unexpected token"
      }] }
    } }
  };
  const accepted = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.deepEqual(accepted, {
    status: "confirmed", base_sha: baseSha, target_path: targetPath,
    finding_code: "critical_source_syntax_invalid", digest,
    targets: [{
      target_path: targetPath, finding_code: "critical_source_syntax_invalid",
      source_sha256: sourceSha256
    }]
  });
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha: "b".repeat(40), findings }), null);
  const tampered = structuredClone(taskResult);
  tampered.result.evidence.diagnostic.digest = "d".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(tampered, { baseSha, findings }), null);
  const hashMismatch = structuredClone(taskResult);
  hashMismatch.result.evidence.verification.checks[0].sourceSha256 = "e".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(hashMismatch, { baseSha, findings }), null);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, {
    baseSha, findings: [{ severity: "high", code: "critical_source_syntax_invalid", targetPath: "src/other.mjs" }]
  }), null);
  const inconclusive = structuredClone(taskResult);
  inconclusive.result.evidence.verification.status = "inconclusive";
  assert.equal(resolveConfirmedGithubNativeDiagnostic(inconclusive, { baseSha, findings }), null);
});

test("diagnostics-only tick observes findings but never creates, claims, or executes missions", () => {
  let observations = 0;
  const observed = { findings: [{ severity: "low", code: "fixture_finding", detail: "fixture" }], independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false } };
  const result = runGithubNativeIntelligenceTick({ baseSha: "a".repeat(40), diagnosticsOnly: true, observeFindings: () => { observations++; return structuredClone(observed); } });
  assert.equal(observations, 1); assert.equal(result.success, true); assert.equal(result.mode, "diagnostics_only");
  assert.equal(result.executionDisabled, true); assert.equal(result.reason, "repair_execution_disabled_by_policy");
  assert.deepEqual(result.selfRepair, { skipped: true, reason: "diagnostics_only" }); assert.equal(result.execution, null); assert.equal(result.queue, null);
  assert.equal(result.findings[0].code, "fixture_finding");
});


test("diagnostics-only tick separates execution success from repository health", () => {
  const unhealthy = runGithubNativeIntelligenceTick({
    baseSha: "a".repeat(40), diagnosticsOnly: true,
    observeFindings: () => ({
      findings: [{ severity: "high", code: "fixture_failure", detail: "fixture" }],
      operationalRisks: [{ code: "fixture_risk" }],
      independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false }
    })
  });
  assert.equal(unhealthy.success, true);
  assert.equal(unhealthy.healthy, false);
  assert.equal(unhealthy.findings.length, 1);
  assert.equal(unhealthy.operationalRisks.length, 1);
  assert.deepEqual(unhealthy.nextActions, [
    "repair_reported_diagnostic_findings",
    "review_legacy_worker_scheduler_paths"
  ]);

  const healthy = runGithubNativeIntelligenceTick({
    baseSha: "b".repeat(40), diagnosticsOnly: true,
    observeFindings: () => ({
      findings: [], operationalRisks: [],
      independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false }
    })
  });
  assert.equal(healthy.success, true);
  assert.equal(healthy.healthy, true);
  assert.deepEqual(healthy.nextActions, ["continue_github_native_schedule"]);
});

test("JavaScript relative-import diagnosis ignores comments and ordinary strings", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set(["src", "src/real.mjs"]);
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'import "./real.mjs";',
    '// import "./comment-missing.mjs"',
    '/* require("./block-comment-missing.cjs") */',
    "const text = 'import \"./string-missing.mjs\"';",
    'const template = `import("./template-missing.mjs")`;'
  ].join("\n"), path => files.has(path));
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: "./real.mjs", present: true }
  ]);
});


test("JavaScript relative-import diagnosis preserves specifiers after comments between import keywords and strings", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const expected = [
    "./commented-static.mjs",
    "./commented-dynamic.mjs",
    "./commented-require.cjs",
    "./commented-from.mjs"
  ];
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'import /* comment */ "./commented-static.mjs";',
    'import /* comment */("./commented-dynamic.mjs");',
    'require /* comment */("./commented-require.cjs");',
    'import { value } /* comment */ from "./commented-from.mjs";'
  ].join("\n"), () => false);
  assert.deepEqual(checks.map(item => item.target), expected);
});

test("JavaScript relative-import diagnosis scans template expressions and ignores regex literals", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set(["src", "src/inside.mjs", "src/after-regex.mjs"]);
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'const pattern = /https?:\\/\\/import\\("\\.\\/regex-missing.mjs"\\)\\/\\* fake \\*\\//;',
    'const nested = `value: ${(() => import("./inside.mjs"))()}`;',
    'import "./after-regex.mjs";'
  ].join("\n"), path => files.has(path));
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: "./inside.mjs", present: true },
    { target: "./after-regex.mjs", present: true }
  ]);
});

test("JavaScript relative-import diagnosis ignores regex literals after control-condition parentheses", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'if (ready) /import\\("\\.\\/control-regex-missing.mjs"\\)/.test(value);',
    'while (ready) /require\\("\\.\\/while-regex-missing.cjs"\\)/.test(value);',
    'import "./real-after-control.mjs";'
  ].join("\n"), path => path === "src/real-after-control.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-control.mjs"]);
});

test("JavaScript scanner cancels pending control block when another token follows condition", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    "if (ready) /pattern/.test(value);",
    "const object = { value: true };",
    'import "./real-after-condition.mjs";'
  ].join("\n"), path => path === "src/real-after-condition.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-condition.mjs"]);
});

test("JavaScript relative-import diagnosis recognizes regex literals after control blocks", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'if (ready) { run(); } /import\\("\\.\\/block-regex-missing.mjs"\\)/.test(value);',
    'while (ready) { run(); } /require\\("\\.\\/while-block-missing.cjs"\\)/.test(value);',
    'import "./real-after-block.mjs";'
  ].join("\n"), path => path === "src/real-after-block.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-block.mjs"]);
});

test("JavaScript relative-import diagnosis recognizes regex literals after statement blocks", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'try { run(); } finally { finish(); } /import\\("\\.\\/finally-regex-missing.mjs"\\)/.test(value);',
    'do { run(); } while (ready); /require\\("\\.\\/do-regex-missing.cjs"\\)/.test(value);',
    'if (ready) { run(); } else { runAgain(); } /import\\("\\.\\/else-regex-missing.mjs"\\)/.test(value);',
    'import "./real-after-statement-block.mjs";'
  ].join("\n"), path => path === "src/real-after-statement-block.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-statement-block.mjs"]);
});

test("JavaScript relative-import diagnosis ignores regex literals after function declarations but scans following imports", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'function declared() {} /import "\\.\\/function-regex-missing.mjs"/.test(value);',
    "import \"./real-after-function.mjs\";"
  ].join("\n"), path => path === "src/real-after-function.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-function.mjs"]);
});

test("JavaScript relative-import diagnosis ignores regex literals after class declarations", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'class Declared {} /import "\\.\\/class-regex-missing.mjs"/.test(value);',
    'class Extended extends mixin({ marker: true }) {} /require("\\.\\/extended-class-regex-missing.cjs")/.test(value);',
    'import "./real-after-class.mjs";'
  ].join("\n"), path => path === "src/real-after-class.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-class.mjs"]);
});

test("JavaScript relative-import diagnosis does not treat object property keys class or function as declarations", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'const classKey = { class: true, nested: {} / import("./class-key-real.mjs") };',
    'const functionKey = { function: true, nested: {} / import("./function-key-real.mjs") };',
    'const methodKeys = ({ class() {}, function() {} });',
    'import "./real-after-key-properties.mjs";'
  ].join("\n"), path => [
    "src/class-key-real.mjs",
    "src/function-key-real.mjs",
    "src/real-after-key-properties.mjs"
  ].includes(path));
  assert.deepEqual(checks.map(item => item.target), [
    "./class-key-real.mjs",
    "./function-key-real.mjs",
    "./real-after-key-properties.mjs"
  ]);
});


test("JavaScript relative-import diagnosis handles exported generator and default class declarations", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'export async function* generated() {} /import\\.fake/.test(value);',
    'export default class Declared {} /require\\.fake/.test(value);',
    'import "./real-after-exported-declarations.mjs";'
  ].join("\n"), path => path === "src/real-after-exported-declarations.mjs");
  assert.deepEqual(checks.map(item => item.target), ["./real-after-exported-declarations.mjs"]);
});

test("JavaScript relative-import diagnosis keeps imports visible after function and class expressions", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs", [
    'const factory = function named() {} / import("./function-expression-real.mjs");',
    'const klass = class Named {} / import("./class-expression-real.mjs");'
  ].join("\n"), path => path.endsWith("-real.mjs"));
  assert.deepEqual(checks.map(item => item.target), [
    "./function-expression-real.mjs",
    "./class-expression-real.mjs"
  ]);
});
test("Python absolute-import diagnosis resolves local modules and nested packages without flagging external imports", async () => {
  const { inspectPythonAbsoluteImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set([
    "ai-singer/job_schema.py",
    "ai-singer/pkg",
    "ai-singer/pkg/available.py"
  ]);
  const checks = inspectPythonAbsoluteImports("ai-singer/server.py", [
    "from job_schema import SingingJob",
    "from pkg import available",
    "from pkg.missing import Thing",
    "import fastapi",
    "# from pkg.fake import Thing",
    "message = 'import pkg.fake'"
  ].join("\n"), path => files.has(path));
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: "job_schema", present: true },
    { target: "pkg", present: true },
    { target: "pkg.missing", present: false }
  ]);
});

test("Python absolute-import diagnosis reports missing top-level local modules but ignores known external modules", async () => {
  const { inspectPythonAbsoluteImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectPythonAbsoluteImports("ai-singer/server.py", [
    "from missing_local_module import Missing",
    "import fastapi",
    "from pathlib import Path",
    "import numpy as np"
  ].join("\n"), () => false, new Set(["fastapi", "pathlib", "numpy"]));
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: "missing_local_module", present: false }
  ]);
});

test("Python absolute-import diagnosis handles explicit line continuations", async () => {
  const { inspectPythonAbsoluteImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set([
    "ai-singer/continued.py",
    "ai-singer/first.py",
    "ai-singer/second.py"
  ]);
  const checks = inspectPythonAbsoluteImports("ai-singer/server.py", [
    "from continued \\",
    "    import item",
    "import first, \\",
    "    second"
  ].join("\n"), path => files.has(path));
  assert.deepEqual(checks.map(item => item.target), ["continued", "first", "second"]);
});

test("Python relative-import diagnosis does not flag package attributes as missing submodules", async () => {
  const { inspectPythonRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set(["pkg", "pkg/__init__.py"]);
  const checks = inspectPythonRelativeImports(
    "pkg/consumer.py",
    "from . import exported_attribute, dynamically_loaded",
    path => files.has(path)
  );
  assert.deepEqual(checks, []);
});

test("Python relative-import diagnosis still detects missing submodules in namespace packages", async () => {
  const { inspectPythonRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set(["pkg"]);
  const checks = inspectPythonRelativeImports(
    "pkg/consumer.py",
    "from . import missing_submodule",
    path => files.has(path)
  );
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: ".missing_submodule", present: false }
  ]);
});

test("Python relative-import diagnosis handles explicit line continuations", async () => {
  const { inspectPythonRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const files = new Set(["pkg/subpkg", "pkg/subpkg/available.py"]);
  const continuedHeader = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "from . " + "\\" + "\n import available",
    path => files.has(path)
  );
  assert.deepEqual(continuedHeader.map(item => ({ target: item.target, present: item.present })), [
    { target: ".available", present: true }
  ]);
  const continuedNames = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "from . import " + "\\" + "\n available, " + "\\" + "\n missing",
    path => files.has(path)
  );
  assert.deepEqual(continuedNames.map(item => ({ target: item.target, present: item.present })), [
    { target: ".available", present: true },
    { target: ".missing", present: false }
  ]);
});

test("Python syntax and allowlisted JSON parse targets pass the diagnostic eligibility gate", async () => {
  const { isAllowedDiagnosticSourcePath, inspectRepositoryJsonFiles } = await import("./intelligence-github-native-tick.mjs");
  assert.equal(isAllowedDiagnosticSourcePath("scripts/tool.py"), true);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/intelligence-github-native-tick.mjs"), true);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/intelligence-github-native-queue.mjs"), false);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/quality-check.py"), false);
  assert.equal(isAllowedDiagnosticSourcePath("src/app.py"), true);
  assert.equal(isAllowedDiagnosticSourcePath("pages/module.js"), true);
  assert.equal(isAllowedDiagnosticSourcePath("assets/js/runtime.mjs"), true);
  assert.equal(isAllowedDiagnosticSourcePath("worker.js"), false);
  const checks = inspectRepositoryJsonFiles(
    ["scripts/settings.json", ".github/workflows/secret.json"],
    path => path === "scripts/settings.json" ? "{ invalid" : "{ invalid"
  );
  assert.equal(checks[0].reason, "invalid_json");
  assert.equal(checks[1].reason, "invalid_json");
});


test("allowlisted Python syntax findings enter the quota-gated AI lane while protected files remain manual review", async () => {
  const { buildSourceSyntaxFinding } = await import("./intelligence-github-native-tick.mjs");
  const { classifyGithubNativeFinding } = await import("./intelligence-github-native-queue.mjs");
  const allowed = buildSourceSyntaxFinding("scripts/tool.py", "invalid syntax");
  assert.equal(allowed.code, "critical_source_syntax_invalid");
  assert.equal(allowed.targetPath, "scripts/tool.py");
  const classification = classifyGithubNativeFinding(allowed);
  assert.equal(classification.lane, "ai_assisted");
  assert.equal(classification.automated, true);
  assert.equal(classification.reason, "bounded_worker_ai_patch_with_cloudflare_quota_gate");

  for (const path of ["src/app.py", "pages/module.js", "assets/js/runtime.mjs"]) {
    const finding = buildSourceSyntaxFinding(path, "invalid syntax");
    assert.equal(finding.code, "critical_source_syntax_invalid");
    assert.equal(classifyGithubNativeFinding(finding).lane, "ai_assisted");
  }

  const coreFinding = buildSourceSyntaxFinding("scripts/intelligence-github-native-tick.mjs", "invalid syntax");
  assert.equal(coreFinding.code, "critical_source_syntax_invalid");
  assert.equal(classifyGithubNativeFinding(coreFinding).lane, "ai_assisted");
  assert.equal(classifyGithubNativeFinding(coreFinding).automated, true);

  for (const path of ["worker.js", "scripts/intelligence-github-native-queue.mjs", ".github/workflows/main.yml"]) {
    const protectedFinding = buildSourceSyntaxFinding(path, "invalid syntax");
    assert.equal(protectedFinding.code, "protected_source_syntax_invalid");
    assert.equal(protectedFinding.targetPath, path);
    assert.equal(classifyGithubNativeFinding(protectedFinding).lane, "manual_review");
    assert.equal(classifyGithubNativeFinding(protectedFinding).automated, false);
  }
});


test("repository inspection fails closed when any repository scan read failed", async () => {
  const { dispatchGithubNativeAction } = await import("./intelligence-github-native-queue.mjs");
  const diagnostics = {
    scanCompleteness: { complete: true, readErrors: 0 },
    sourceScan: { truncated: false, filesDiscovered: 2, filesChecked: 2 },
    syntaxChecks: [{ passed: true }],
    importScan: { filesChecked: 1, importsChecked: 1 },
    importChecks: [{ present: true }]
  };
  assert.equal(dispatchGithubNativeAction("inspect_repository", diagnostics).passed, true);

  diagnostics.scanCompleteness = { complete: false, readErrors: 1, errors: [{ path: "scripts", operation: "readdir_source_directory" }] };
  assert.equal(dispatchGithubNativeAction("inspect_repository", diagnostics).passed, false);
});

test("Python absolute-import diagnosis recognizes every declared project dependency root", async () => {
  const { inspectPythonAbsoluteImports } = await import("./intelligence-github-native-tick.mjs");
  const checks = inspectPythonAbsoluteImports("ai-singer/server.py", [
    "import fastapi",
    "import uvicorn",
    "import pydantic",
    "import numpy",
    "import torch",
    "from playwright.sync_api import sync_playwright"
  ].join("\n"), () => false);
  assert.deepEqual(checks, []);
});


test("HTML semantic inventory counts controls, labels, ARIA and inline handlers without parsing raw text", () => {
  const html = `
    <!-- <input id="commented"> -->
    <script>const fake = '<input id="scripted">';</script>
    <form>
      <label for="email">Email</label><input id="email" oninput="save()">
      <label><select aria-label="Country"><option>UK</option></select></label>
      <input type="hidden" name="token">
      <button aria-label="Save">Save</button>
      <input id="lonely">
      <input id="lonely">
      <label for="missing">Missing</label>
    </form>`;
  const result = inspectHtmlSemanticInventory(["index.html"], () => html);
  assert.equal(result.pagesChecked, 1);
  assert.equal(result.controls, 4);
  assert.equal(result.controlsWithAccessibleName, 2);
  assert.equal(result.controlsWithoutAccessibleName, 2);
  assert.equal(result.hiddenControlsExcluded, 1);
  assert.deepEqual(result.pagesWithUnnamedControls.map(page => ({
    pagePath: page.pagePath, count: page.count
  })), [{ pagePath: "index.html", count: 2 }]);
  const unnamed = result.pagesWithUnnamedControls[0].controls;
  assert.equal(unnamed.length, 2);
  assert.deepEqual(unnamed.map(control => ({
    controlIndex: control.controlIndex, tag: control.tag, id: control.id
  })), [
    { controlIndex: 3, tag: "input", id: "lonely" },
    { controlIndex: 4, tag: "input", id: "lonely" }
  ]);
  assert.ok(unnamed.every(control => /^[a-f0-9]{64}$/.test(control.sourceSha256)));
  assert.equal(unnamed[0].sourceSha256, unnamed[1].sourceSha256);
});

test("HTML semantic inventory records unreadable pages without aborting the scan", () => {
  const errors = [];
  const result = inspectHtmlSemanticInventory(["broken.html", "ok.html"], path => {
    if (path === "broken.html") throw new Error("private read detail");
    return '<label for="field">Field</label><input id="field">';
  }, error => errors.push(error));
  assert.equal(result.pagesChecked, 1);
  assert.equal(result.unreadablePages, 1);
  assert.equal(result.controlsWithAccessibleName, 1);
  assert.equal(errors.length, 1);
  assert.equal(JSON.stringify(result).includes("private read detail"), false);
});


test("diagnostics-only tick groups repeated findings by shared root-cause family", () => {
  const result = runGithubNativeIntelligenceTick({
    baseSha: "c".repeat(40), diagnosticsOnly: true,
    observeFindings: () => ({ findings: [
      { severity: "high", code: "critical_source_syntax_invalid", targetPath: "scripts/a.mjs" },
      { severity: "high", code: "critical_source_syntax_invalid", targetPath: "scripts/b.mjs" },
      { severity: "medium", code: "protected_source_syntax_invalid", targetPath: "scripts/c.mjs" }
    ], operationalRisks: [], independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false } })
  });
  assert.equal(result.findingGroups.length, 1);
  assert.equal(result.findingGroups[0].rootCauseKey, "source_syntax");
  assert.equal(result.findingGroups[0].count, 3);
  assert.equal(result.findingGroups[0].recurrence, "frequent");
  assert.equal(result.diagnostics.findingGroups[0].rootCauseKey, "source_syntax");
});


test("diagnostics-only pipeline aggregates simultaneous injected findings into deterministic cause groups", () => {
  const injected = [
    { severity: "high", code: "missing_import_target", targetPath: "src/a.mjs", detail: "fixture A" },
    { severity: "medium", code: "missing_import_target", targetPath: "src/b.mjs", detail: "fixture B" },
    { severity: "high", code: "critical_source_syntax_invalid", targetPath: "src/c.mjs", detail: "fixture C" },
    { severity: "low", code: "css_asset_missing", targetPath: "styles/site.css", detail: "fixture D" }
  ];
  const result = runGithubNativeIntelligenceTick({
    baseSha: "c".repeat(40),
    diagnosticsOnly: true,
    observeFindings: () => ({
      findings: structuredClone(injected),
      operationalRisks: [],
      independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false }
    })
  });
  assert.equal(result.success, true);
  assert.equal(result.healthy, false);
  assert.equal(result.findings.length, 4);
  assert.deepEqual(result.findingGroups.map(group => group.rootCauseKey), [
    "module_resolution", "source_syntax", "asset_references"
  ]);
  const imports = result.findingGroups.find(group => group.rootCauseKey === "module_resolution");
  assert.equal(imports.count, 2);
  assert.equal(imports.maxSeverity, "high");
  assert.deepEqual(imports.affectedTargets, ["src/a.mjs", "src/b.mjs"]);
  assert.equal(result.selfRepair.skipped, true);
  assert.equal(result.execution, null);
  assert.equal(result.queue, null);
});

test("reuses bounded source snapshots across repeated diagnostics", () => {
  let reads = 0;
  const reader = createBoundedDiagnosticSourceReader({
    maxBytes: 32,
    maxFileBytes: 24,
    readSource: path => { reads += 1; return path === "small.js" ? "const a = 1;" : "x".repeat(40); }
  });
  assert.equal(reader.read("small.js"), "const a = 1;");
  assert.equal(reader.read("small.js"), "const a = 1;");
  assert.equal(reads, 1);
  assert.deepEqual(reader.summary(), {
    hits: 1, misses: 1, retainedFiles: 1,
    retainedBytes: Buffer.byteLength("const a = 1;"),
    maxBytes: 32, maxFileBytes: 24
  });
});

test("does not retain files that exceed per-file or total cache budgets", () => {
  let reads = 0;
  const reader = createBoundedDiagnosticSourceReader({
    maxBytes: 8,
    maxFileBytes: 6,
    readSource: path => { reads += 1; return path === "large" ? "1234567" : "123456"; }
  });
  reader.read("large");
  reader.read("large");
  reader.read("small-a");
  reader.read("small-b");
  reader.read("small-b");
  assert.equal(reads, 5);
  assert.equal(reader.summary().retainedFiles, 1);
  assert.equal(reader.summary().retainedBytes, 6);
});

test("does not cache failed source reads", () => {
  let reads = 0;
  const reader = createBoundedDiagnosticSourceReader({
    readSource: () => { reads += 1; throw new Error("temporary_read_failure"); }
  });
  assert.throws(() => reader.read("missing"), /temporary_read_failure/);
  assert.throws(() => reader.read("missing"), /temporary_read_failure/);
  assert.equal(reads, 2);
  assert.equal(reader.summary().retainedFiles, 0);
});

test("rejects invalid diagnostic source cache budgets", () => {
  assert.throws(() => createBoundedDiagnosticSourceReader({ maxBytes: -1 }), /invalid_diagnostic_source_cache_options/);
  assert.throws(() => createBoundedDiagnosticSourceReader({ maxFileBytes: 1.5 }), /invalid_diagnostic_source_cache_options/);
});

test("accepts a deterministic batch only when every exact target has same-SHA verification", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "b".repeat(40);
  const rootCauseKey = "finding:standalone_debugger_statement";
  const findingCodes = ["standalone_debugger_statement"];
  const targetPaths = ["scripts/a.js", "scripts/b.js"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: targetPaths,
    targetPath: targetPaths[0], targetPaths
  })).digest("hex");
  const files = targetPaths.map((path, i) => ({ path, sha256: String(i + 1).repeat(64) }));
  const checks = targetPaths.map((path, i) => ({ path,
    ruleId: "remove-standalone-debugger-v1", matchedCount: 1,
    sourceSha256: files[i].sha256, passed: true }));
  const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
    baseSha, files, diagnostic: { rootCauseKey, findingCodes, targetPaths, targetPath: targetPaths[0], digest },
    verification: { status: "confirmed", checks }
  } } };
  const findings = targetPaths.map(targetPath => ({ severity: "medium",
    code: findingCodes[0], targetPath }));
  const accepted = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(accepted.targets.length, 2);
  assert.equal(accepted.targets[1].target_path, targetPaths[1]);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, {
    baseSha, findings: findings.slice(0, 1)
  }), null);
  const failed = structuredClone(taskResult);
  failed.result.evidence.verification.checks[1].passed = false;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(failed, { baseSha, findings }), null);
});

test("reuses cached diagnostics only for the exact immutable base SHA", () => {
  const baseSha = "a".repeat(40);
  const diagnostics = { baseSha, findings: [], operationalRisks: [], independence: { d1Free: true } };
  assert.deepEqual(resolveCachedGithubNativeDiagnostics({ baseSha, diagnostics }, baseSha), diagnostics);
  assert.equal(resolveCachedGithubNativeDiagnostics({ baseSha: "b".repeat(40), diagnostics }, baseSha), null);
  assert.equal(resolveCachedGithubNativeDiagnostics({ baseSha, diagnostics: { findings: [] } }, baseSha), null);
});


test("resolver accepts only exact same-SHA JSON and missing-import evidence", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "e".repeat(40);
  const cases = [
    { code: "repository_json_invalid", path: "scripts/settings.json", sourceSha: "1".repeat(64) },
    { code: "relative_import_target_missing", path: "scripts/app.mjs", missingSpecifier: "./missing.mjs", sourceSha: "2".repeat(64) },
    { code: "python_relative_import_target_missing", path: "scripts/app.py", missingSpecifier: ".missing", sourceSha: "3".repeat(64) },
    { code: "python_absolute_import_target_missing", path: "scripts/app.py", missingSpecifier: "missing_package", sourceSha: "4".repeat(64) }
  ];
  for (const item of cases) {
    const rootCauseKey = item.code;
    const findingCodes = [item.code];
    const digest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [item.path], targetPath: item.path,
      ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {})
    })).digest("hex");
    const check = {
      path: item.path, findingCode: item.code, sourceSha256: item.sourceSha,
      passed: true, ...(item.code === "repository_json_invalid"
        ? { invalid: true } : { missing: true, missingSpecifier: item.missingSpecifier })
    };
    const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
      baseSha, files: [{ path: item.path, sha256: item.sourceSha }],
      diagnostic: { rootCauseKey, targetPath: item.path, findingCodes, digest,
        ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {}) },
      verification: { status: "confirmed", checks: [check] }
    } } };
    const findings = [{ severity: "high", code: item.code, targetPath: item.path,
      ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {}) }];
    const resolved = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
    assert.equal(resolved?.finding_code, item.code);
    if (item.missingSpecifier) assert.equal(resolved?.missing_specifier, item.missingSpecifier);
    assert.equal(resolved?.targets?.[0]?.source_sha256, item.sourceSha);
    assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, {
      baseSha: "f".repeat(40), findings
    }), null);
  }
});


test("resolver accepts exact same-SHA Python syntax evidence only with matching source hash", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "9".repeat(40);
  const targetPath = "scripts/broken.py";
  const sourceSha256 = "8".repeat(64);
  const rootCauseKey = "syntax:python";
  const findingCodes = ["critical_source_syntax_invalid"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
    baseSha, files: [{ path: targetPath, sha256: sourceSha256 }],
    diagnostic: { rootCauseKey, targetPath, findingCodes, digest },
    verification: { status: "confirmed", checks: [{
      path: targetPath, passed: false, error_code: null, exit_code: 1,
      sourceSha256, stderr: "SyntaxError: invalid syntax"
    }] }
  } } };
  const findings = [{ severity: "high", code: "critical_source_syntax_invalid", targetPath }];
  const resolved = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(resolved?.finding_code, "critical_source_syntax_invalid");
  assert.equal(resolved?.targets?.[0]?.source_sha256, sourceSha256);
  const bad = structuredClone(taskResult);
  bad.result.evidence.verification.checks[0].sourceSha256 = "7".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(bad, { baseSha, findings }), null);
});


test("resolver attaches exact same-SHA proof for an invalid embedded HTML script", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "4".repeat(40);
  const targetPath = "pages/home.html";
  const findingCode = "embedded_html_script_syntax_invalid";
  const rootCauseKey = "finding:embedded_html_script_syntax_invalid";
  const findingCodes = [findingCode];
  const inlineScriptIndex = 2;
  const inlineScriptSha256 = "5".repeat(64);
  const scriptModule = true;
  const sourceSha256 = "6".repeat(64);
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
    inlineScriptIndex, inlineScriptSha256, scriptModule
  })).digest("hex");
  const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
    baseSha, files: [{ path: targetPath, sha256: sourceSha256 }],
    diagnostic: {
      rootCauseKey, findingCodes, targetPath, inlineScriptIndex,
      inlineScriptSha256, scriptModule, digest
    },
    verification: { status: "confirmed", checks: [{
      path: targetPath + "#inline-script-" + inlineScriptIndex, findingCode,
      inlineScriptIndex, inlineScriptSha256, scriptModule,
      syntaxError: true, passed: true, error_code: null,
      exit_code: 1, sourceSha256
    }] }
  } } };
  const findings = [{
    severity: "high", code: findingCode, targetPath, inlineScriptIndex,
    inlineScriptSha256, scriptModule
  }];
  const resolved = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(resolved?.finding_code, findingCode);
  assert.equal(resolved?.inline_script_index, inlineScriptIndex);
  assert.equal(resolved?.inline_script_sha256, inlineScriptSha256);
  assert.equal(resolved?.script_module, true);
  assert.equal(resolved?.targets?.[0]?.source_sha256, sourceSha256);
  const wrongVirtualPath = structuredClone(taskResult);
  wrongVirtualPath.result.evidence.verification.checks[0].path = targetPath;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(wrongVirtualPath, { baseSha, findings }), null);
  const forged = structuredClone(taskResult);
  forged.result.evidence.verification.checks[0].inlineScriptIndex = 3;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(forged, { baseSha, findings }), null);
});

test("resolver accepts exact same-SHA evidence for one unnamed HTML control only", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "6".repeat(40);
  const targetPath = "pages/form.html";
  const rootCauseKey = "finding:html_control_accessible_name_missing";
  const findingCodes = ["html_control_accessible_name_missing"];
  const controlEvidence = {
    controlIndex: 2, controlTag: "input", controlId: "email",
    controlSourceSha256: "a".repeat(64)
  };
  const sourceSha256 = "b".repeat(64);
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath, ...controlEvidence
  })).digest("hex");
  const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
    baseSha, files: [{ path: targetPath, sha256: sourceSha256 }],
    diagnostic: { rootCauseKey, findingCodes, targetPath, ...controlEvidence, digest },
    verification: { status: "confirmed", checks: [{
      path: targetPath, findingCode: findingCodes[0], ...controlEvidence,
      sourceSha256, unnamed: true, passed: true
    }] }
  } } };
  const findings = [{
    severity: "medium", code: findingCodes[0], targetPath,
    controlEvidence: [{ controlIndex: 2, tag: "input", id: "email", sourceSha256: controlEvidence.controlSourceSha256 }]
  }];
  const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(verification?.finding_code, findingCodes[0]);
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const planned = buildGithubNativeSelfRepairMission({
    baseSha, findings, diagnosticVerification: verification
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.mode, "bounded_app_repair");
  assert.equal(planned.mission.scope.patch_target_path, targetPath);
  assert.equal(planned.mission.ai_required, true);
  assert.equal(planned.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);
  const forged = structuredClone(taskResult);
  forged.result.evidence.verification.checks[0].controlIndex = 3;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(forged, { baseSha, findings }), null);
});


test("only valid current-base repair missions block current repair intake", async () => {
  const { isBlockingGithubNativeRepairWorkPackage } = await import("./intelligence-github-native-tick.mjs");
  const targetPath = "scripts/example.js";
  const baseSha = "a".repeat(40);
  const evidence = {
    status: "confirmed", base_sha: baseSha, target_path: targetPath,
    finding_code: "standalone_debugger_statement", digest: "d".repeat(64)
  };
  const current = {
    mode: "bounded_app_repair", status: "queued", base_sha: baseSha,
    diagnostic_verification: evidence,
    findings: [{ code: evidence.finding_code, targetPath }],
    scope: { patch_target_path: targetPath, allowed_actions: ["inspect_repository", "propose_code_patch"] }
  };
  const stale = {
    ...current, base_sha: "b".repeat(40),
    diagnostic_verification: { ...evidence, base_sha: "b".repeat(40) }
  };
  const malformed = { ...current, diagnostic_verification: undefined };
  assert.equal(isBlockingGithubNativeRepairWorkPackage(stale, { baseSha }), false);
  assert.equal(isBlockingGithubNativeRepairWorkPackage(current, { baseSha }), true);
  assert.equal(isBlockingGithubNativeRepairWorkPackage(malformed, { baseSha }), false);
  assert.equal(isBlockingGithubNativeRepairWorkPackage(stale), true);
});


test("confirmed missing-script diagnostics return the owner hash and exact reference identity", async () => {
  const { createHash } = await import("node:crypto");
  const baseSha = "e".repeat(40);
  const targetPath = "index.html";
  const referencedTargetPath = "assets/js/missing-entry.js";
  const rootCauseKey = "finding:html_script_target_missing";
  const findingCodes = ["html_script_target_missing"];
  const referenceEvidence = {
    referencedTargetPath,
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 2
  };
  const ownerSha256 = "c".repeat(64);
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
    ...referenceEvidence
  })).digest("hex");
  const taskResult = {
    executed: true,
    status: "completed",
    result: {
      success: true,
      evidence: {
        baseSha,
        files: [{ path: targetPath, sha256: ownerSha256 }],
        diagnostic: {
          rootCauseKey, targetPath, findingCodes, digest,
          referencedTargetPath,
          referenceSource: referenceEvidence.referenceSource,
          referenceTag: "script",
          referenceAttribute: "src",
          referenceIndex: 2
        },
        verification: {
          status: "confirmed",
          checks: [{
            path: targetPath,
            findingCode: "html_script_target_missing",
            referencedTargetPath,
            referenceSource: referenceEvidence.referenceSource,
            referenceTag: "script",
            referenceAttribute: "src",
            referenceIndex: 2,
            missing: true,
            passed: true,
            sourceSha256: ownerSha256
          }]
        }
      }
    }
  };
  const findings = [{
    severity: "high",
    code: "html_script_target_missing",
    targetPath,
    referencedTargetPath,
    referenceSource: referenceEvidence.referenceSource,
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 2
  }];
  const confirmed = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(confirmed?.status, "confirmed");
  assert.equal(confirmed?.target_path, targetPath);
  assert.equal(confirmed?.referenced_target_path, referencedTargetPath);
  assert.equal(confirmed?.reference_source, referenceEvidence.referenceSource);
  assert.equal(confirmed?.reference_tag, "script");
  assert.equal(confirmed?.reference_attribute, "src");
  assert.equal(confirmed?.reference_index, 2);
  assert.equal(confirmed?.owner_sha256, ownerSha256);
});


test("same-base failed repair identity blocks duplicate intake but a new base can retry", () => {
  const baseSha = "a".repeat(40);
  const verification = {
    status: "confirmed", base_sha: baseSha,
    target_path: "scripts/example.js",
    finding_code: "standalone_debugger_statement"
  };
  const failed = [{
    mission: {
      status: "failed", base_sha: baseSha,
      diagnostic_verification: verification
    }
  }];
  assert.equal(hasFailedGithubNativeRepairForDiagnostic(failed, {
    baseSha, diagnosticVerification: verification
  }), true);
  assert.equal(hasFailedGithubNativeRepairForDiagnostic(failed, {
    baseSha: "b".repeat(40),
    diagnosticVerification: { ...verification, base_sha: "b".repeat(40) }
  }), false);
  assert.equal(hasFailedGithubNativeRepairForDiagnostic(failed, {
    baseSha,
    diagnosticVerification: { ...verification, finding_code: "repository_json_invalid" }
  }), false);
  assert.equal(hasFailedGithubNativeRepairForDiagnostic(failed, {
    baseSha,
    diagnosticVerification: {
      ...verification,
      targets: [
        { target_path: "scripts/other.js", finding_code: "standalone_debugger_statement" },
        { target_path: "scripts/example.js", finding_code: "standalone_debugger_statement" }
      ]
    }
  }), false);
});


test("resolves an unknown finding only with exact same-SHA source identity and matching scanner finding", async () => {
  const { createHash } = await import("node:crypto");
  const { resolveConfirmedGithubNativeDiagnostic } = await import("./intelligence-github-native-tick.mjs");
  const baseSha = "6".repeat(40);
  const code = "custom_runtime_invariant_failed";
  const targetPath = "scripts/example.mjs";
  const rootCauseKey = "custom_runtime_invariant";
  const findingCodes = [code];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const sourceSha256 = "d".repeat(64);
  const taskResult = {
    executed: true, status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: [{ path: targetPath, sha256: sourceSha256 }],
      diagnostic: { rootCauseKey, findingCodes, targetPath, severity: "high", digest },
      verification: { status: "confirmed", checks: [{
        path: targetPath, findingCode: code, sourceSha256,
        verifier: "same_sha_source_identity", passed: true
      }] }
    } }
  };
  const findings = [{ code, targetPath, severity: "high", detail: "Custom invariant failed." }];
  const result = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(result?.status, "confirmed");
  assert.equal(result?.verification_method, "same_sha_source_identity");
  assert.equal(result?.finding_code, code);
  const wrongHash = structuredClone(taskResult);
  wrongHash.result.evidence.files[0].sha256 = "e".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(wrongHash, { baseSha, findings }), null);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings: [] }), null);
  const wrongTarget = structuredClone(taskResult);
  wrongTarget.result.evidence.diagnostic.targetPath = "worker.js";
  assert.equal(resolveConfirmedGithubNativeDiagnostic(wrongTarget, { baseSha, findings }), null);
});




test("verified diagnostic findings match their effective failureCode without weakening target identity", async () => {
  const { matchesVerifiedGithubNativeFinding } = await import("./intelligence-github-native-tick.mjs");
  const target = {
    target_path: "scripts/example.mjs",
    finding_code: "custom_runtime_invariant_failed"
  };
  assert.equal(matchesVerifiedGithubNativeFinding({
    code: "recent_github_native_mission_failure",
    failureCode: target.finding_code,
    targetPath: target.target_path
  }, target), true);
  assert.equal(matchesVerifiedGithubNativeFinding({
    code: target.finding_code,
    targetPath: target.target_path
  }, target), true);
  assert.equal(matchesVerifiedGithubNativeFinding({
    code: "recent_github_native_mission_failure",
    failureCode: "different_failure",
    targetPath: target.target_path
  }, target), false);
  assert.equal(matchesVerifiedGithubNativeFinding({
    code: target.finding_code,
    targetPath: "scripts/other.mjs"
  }, target), false);
});

test("resolved historical repair findings are excluded from active health only after exact-SHA passing evidence", async () => {
  const { filterResolvedHistoricalRepairFindings } = await import("./intelligence-github-native-tick.mjs");
  const baseSha = "f".repeat(40);
  const testTargetPath = "scripts/example.test.mjs";
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["isolated_repair_tests_failed"];
  const digest = (await import("node:crypto")).createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const taskResult = {
    executed: true, status: "completed", result: { success: true, evidence: {
      baseSha,
      diagnostic: { rootCauseKey, failureCodes, findingCodes: ["recent_github_native_mission_failure"],
        severity: "medium", digest, testTargetPath },
      verification: { status: "not_reproduced", checks: [{
        path: testTargetPath, exitCode: 0, timedOut: false, runnerError: null,
        total: 1, passed: 1, failed: 0, failureClass: "none"
      }] }
    } }
  };
  const historical = {
    severity: "medium", code: "recent_github_native_mission_failure",
    failureCode: "repository_tests_failed", testTargetPath, testTargetKind: "test",
    historical: true
  };
  const current = { ...historical, historical: false };
  assert.deepEqual(filterResolvedHistoricalRepairFindings([historical, current], taskResult, { baseSha }), [current]);

  const staleEvidence = structuredClone(taskResult);
  staleEvidence.result.evidence.baseSha = "e".repeat(40);
  assert.deepEqual(filterResolvedHistoricalRepairFindings([historical], staleEvidence, { baseSha }), [historical]);

  const failedEvidence = structuredClone(taskResult);
  failedEvidence.result.evidence.verification.checks[0].exitCode = 1;
  assert.deepEqual(filterResolvedHistoricalRepairFindings([historical], failedEvidence, { baseSha }), [historical]);
});

test("exact repair-test triage distinguishes a resolved historical failure from a reproducible one", async () => {
  const { resolveConfirmedGithubNativeDiagnostic } = await import("./intelligence-github-native-tick.mjs");
  const baseSha = "f".repeat(40);
  const testTargetPath = "scripts/example.test.mjs";
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["isolated_repair_tests_failed"];
  const digest = (await import("node:crypto")).createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const makeResult = status => ({
    executed: true, status: "completed", result: { success: true, evidence: {
      baseSha,
      diagnostic: { rootCauseKey, failureCodes, findingCodes: ["recent_github_native_mission_failure"],
        severity: "medium", digest, testTargetPath },
      verification: { status, checks: [{ path: testTargetPath, exitCode: status === "not_reproduced" ? 0 : 1,
        timedOut: false, runnerError: null, total: 1,
        passed: status === "not_reproduced" ? 1 : 0,
        failed: status === "not_reproduced" ? 0 : 1,
        failureClass: status === "not_reproduced" ? "none" : "assertion" }] }
    } }
  });
  assert.equal(resolveConfirmedGithubNativeDiagnostic(makeResult("not_reproduced"), { baseSha })?.status, "not_reproduced");
  assert.equal(resolveConfirmedGithubNativeDiagnostic(makeResult("test_failure_reproduced"), { baseSha })?.status, "test_failure_reproduced");
  assert.equal(resolveConfirmedGithubNativeDiagnostic(makeResult("not_reproduced"), { baseSha: "e".repeat(40) }), null);
});


test("bounded repair workflow gives exact repair-test triage priority over risk-only tasks", () => {
  const workflow = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
  assert.match(workflow, /repair_failure_triage_task_id/);
  assert.match(workflow, /repair_failure_triage_status/);
  assert.match(workflow, /const triagePending = typeof triageId === "string"/);
  assert.match(workflow, /\["queued", "leased"\]\.includes\(triageStatus\)/);
  assert.doesNotMatch(workflow, /\["queued", "leased", "completed"\]\.includes\(triageStatus\)/);
  assert.match(workflow, /triagePending \? triageId/);
  assert.match(workflow, /!triagePending && !genericPending/);
});


test("resolves verified scanner-limit findings on the exact recovery allowlist into runner-eligible missions", async () => {
  const { createHash } = await import("node:crypto");
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "7".repeat(40);
  const code = "queue_scan_limit_exceeded";
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const rootCauseKey = "queue_scan_limit";
  const findingCodes = [code];
  const sourceSha256 = "8".repeat(64);
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const taskResult = {
    executed: true, status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: [{ path: targetPath, sha256: sourceSha256 }],
      diagnostic: { rootCauseKey, findingCodes, targetPath, severity: "medium", digest },
      verification: { status: "confirmed", checks: [{
        path: targetPath, findingCode: code, sourceSha256,
        verifier: "same_sha_source_identity", passed: true
      }] }
    } }
  };
  const findings = [{ code: "recent_github_native_mission_failure", failureCode: code, targetPath, severity: "medium",
    detail: "The scanner reached its configured limit before all findings were examined." }];
  assert.equal(isAllowedDiagnosticSourcePath(targetPath), false);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/intelligence-patch-policy.mjs"), false);
  const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(verification?.status, "confirmed");
  assert.equal(verification?.verification_method, "same_sha_source_identity");
  assert.equal(verification?.targets?.length, 1);
  const planned = buildGithubNativeSelfRepairMission({
    baseSha, findings, diagnosticVerification: verification
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.scope.patch_lane, "control_plane_recovery");
  assert.equal(planned.mission.scope.patch_target_path, targetPath);
  assert.equal(planned.mission.ai_required, true);
  assert.equal(planned.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);

  const wrongHash = structuredClone(taskResult);
  wrongHash.result.evidence.files[0].sha256 = "9".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(wrongHash, { baseSha, findings }), null);

  const protectedPath = "scripts/intelligence-patch-policy.mjs";
  const protectedDigest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [protectedPath], targetPath: protectedPath
  })).digest("hex");
  const protectedTask = structuredClone(taskResult);
  protectedTask.result.evidence.files[0] = { path: protectedPath, sha256: sourceSha256 };
  protectedTask.result.evidence.diagnostic.targetPath = protectedPath;
  protectedTask.result.evidence.diagnostic.digest = protectedDigest;
  protectedTask.result.evidence.verification.checks[0].path = protectedPath;
  assert.equal(resolveConfirmedGithubNativeDiagnostic(protectedTask, {
    baseSha, findings: [{ ...findings[0], targetPath: protectedPath }]
  }), null);
});


test("protected syntax and relative-import findings are repairable only through exact same-SHA recovery evidence", async () => {
  const { createHash } = await import("node:crypto");
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "6".repeat(40);
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const sourceSha256 = "5".repeat(64);
  const cases = [
    {
      code: "protected_source_syntax_invalid",
      rootCauseKey: "source_syntax",
      severity: "high",
      check: { path: targetPath, passed: false, error_code: null, exit_code: 1,
        sourceSha256, stderr: "SyntaxError: Unexpected token" }
    },
    {
      code: "protected_relative_import_target_missing",
      rootCauseKey: "module_resolution",
      severity: "high",
      missingSpecifier: "./missing-recovery-module.mjs",
      check: { path: targetPath, findingCode: "protected_relative_import_target_missing",
        missingSpecifier: "./missing-recovery-module.mjs", missing: true, passed: true, sourceSha256 }
    }
  ];
  for (const item of cases) {
    const findingCodes = [item.code];
    const digest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey: item.rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {})
    })).digest("hex");
    const taskResult = { executed: true, status: "completed", result: { success: true, evidence: {
      baseSha, files: [{ path: targetPath, sha256: sourceSha256 }],
      diagnostic: { rootCauseKey: item.rootCauseKey, findingCodes, targetPath, digest,
        ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {}) },
      verification: { status: "confirmed", checks: [item.check] }
    } } };
    const findings = [{ code: item.code, targetPath, severity: item.severity,
      ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {}) }];
    const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
    assert.equal(verification?.status, "confirmed", item.code);
    assert.equal(verification?.verification_method, "same_sha_source_identity", item.code);
    const planned = buildGithubNativeSelfRepairMission({
      baseSha, findings, diagnosticVerification: verification
    });
    assert.equal(planned.skipped, false, item.code);
    assert.equal(planned.mission.scope.patch_lane, "control_plane_recovery", item.code);
    assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true, item.code);
  }
});


test("queue integrity scans every mission by default and tags explicit truncation with its repair target", async () => {
  const { inspectQueueIntegrity } = await import("./intelligence-github-native-tick.mjs");
  const root = mkdtempSync(join(tmpdir(), "mehran-queue-scan-"));
  try {
    mkdirSync(join(root, "queue"), { recursive: true });
    writeFileSync(join(root, "queue", "one.json"), JSON.stringify({ id: "one", status: "queued" }));
    writeFileSync(join(root, "queue", "two.json"), JSON.stringify({ id: "two", status: "queued" }));
    const defaultFindings = [];
    const all = inspectQueueIntegrity(defaultFindings, root);
    assert.equal(all.queued, 2);
    assert.equal(all.truncated.length, 0);
    assert.equal(defaultFindings.some(item => item.code === "queue_scan_limit_exceeded"), false);

    const boundedFindings = [];
    const bounded = inspectQueueIntegrity(boundedFindings, root, 1);
    assert.equal(bounded.truncated.length, 1);
    const scanLimit = boundedFindings.find(item => item.code === "queue_scan_limit_exceeded");
    assert.equal(scanLimit?.targetPath, "scripts/intelligence-github-native-queue.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("protected relative imports expose a target only for the exact recovery allowlist", async () => {
  const { buildRelativeImportFinding } = await import("./intelligence-github-native-tick.mjs");
  const recoveryPath = "scripts/intelligence-github-native-queue.mjs";
  const recovery = buildRelativeImportFinding(recoveryPath, "./missing-recovery-module.mjs");
  assert.equal(recovery.code, "protected_relative_import_target_missing");
  assert.equal(recovery.targetPath, recoveryPath);
  assert.equal(recovery.missingSpecifier, "./missing-recovery-module.mjs");

  const protectedPath = "scripts/intelligence-patch-policy.mjs";
  const protectedFinding = buildRelativeImportFinding(protectedPath, "./missing-policy-helper.mjs");
  assert.equal(protectedFinding.code, "protected_relative_import_target_missing");
  assert.equal(protectedFinding.targetPath, undefined);
});


test("generic path-scoped batches of 40 targets reach quota-gated repair after exact same-SHA verification", async () => {
  const { createHash } = await import("node:crypto");
  const { MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE } = await import("./intelligence-github-native-task-queue.mjs");
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const baseSha = "a".repeat(40);
  const targetPaths = Array.from({ length: MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE }, (_, index) =>
    "scripts/example-runtime-module-" + String(index).padStart(3, "0") + ".mjs");
  const targetPath = targetPaths[0];
  const code = "runtime_contract_violation";
  const rootCauseKey = "runtime_contract";
  const findingCodes = [code];
  const sourceSha256ByPath = new Map(targetPaths.map(path =>
    [path, createHash("sha256").update(path).digest("hex")]));
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: targetPaths, targetPath, targetPaths
  })).digest("hex");
  const taskResult = {
    executed: true,
    status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: targetPaths.map(path => ({ path, sha256: sourceSha256ByPath.get(path) })),
      diagnostic: { rootCauseKey, findingCodes, targetPath, targetPaths, digest },
      verification: { status: "confirmed", checks: targetPaths.map(path => ({
        path, findingCode: code, sourceSha256: sourceSha256ByPath.get(path),
        verifier: "same_sha_source_identity", passed: true
      })) }
    } }
  };

  for (const severity of ["medium", "low"]) {
    const findings = targetPaths.map(targetPath => ({ severity, code, targetPath }));
    const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
    assert.equal(verification?.status, "confirmed", severity);
    assert.equal(verification.targets.length, MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE, severity);
    const planned = buildGithubNativeSelfRepairMission({
      baseSha, findings, diagnosticVerification: verification
    });
    assert.equal(planned.skipped, false, severity);
    assert.equal(planned.mission.scope.patch_lane, undefined, severity);
    assert.equal(planned.mission.scope.ai_patch_allowed, true, severity);
    assert.equal(planned.mission.ai_required, true, severity);
    assert.equal(planned.mission.d1_required, false, severity);
    assert.deepEqual(planned.mission.scope.patch_target_paths, targetPaths, severity);
    assert.equal(planned.mission.findings.filter(item => item.code === code).length,
      MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE, severity);
  }

  const invalidSeverity = resolveConfirmedGithubNativeDiagnostic(taskResult, {
    baseSha, findings: targetPaths.map(targetPath => ({ severity: "informational", code, targetPath }))
  });
  assert.equal(invalidSeverity, null);
  const wrongHash = structuredClone(taskResult);
  wrongHash.result.evidence.files[0].sha256 = "d".repeat(64);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(wrongHash, {
    baseSha, findings: targetPaths.map(targetPath => ({ severity: "low", code, targetPath }))
  }), null);
});

test("test-authoring PRs do not block the source-repair merge gate", async () => {
  const { isBlockingGithubNativeMergeGate } = await import("./intelligence-github-native-tick.mjs");
  const authoring = { mission: { source: "github_native_self_evolution_test_authoring",
    mode: "bounded_test_authoring", scope: { lane: "test_authoring" } } };
  const repair = { mission: { source: "github_native_repair", mode: "bounded_app_repair",
    scope: { lane: "repair" } } };
  assert.equal(isBlockingGithubNativeMergeGate(authoring), false);
  assert.equal(isBlockingGithubNativeMergeGate(repair), true);
  assert.equal(isBlockingGithubNativeMergeGate({ mission: { mode: "bounded_test_authoring" } }), false);
});


test("builds the isolated repair image before the full same-SHA repository test mission", () => {
  const workflow = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
  const imageStep = workflow.indexOf("- name: Build isolated repair image");
  const testMissionStep = workflow.indexOf("- name: Diagnose current main and enqueue one eligible repair mission");
  assert.ok(imageStep >= 0 && testMissionStep >= 0 && imageStep < testMissionStep);
});

test("same-SHA repository test evidence combines Node and Python failures with exact paths", () => {
  const combined = combineGithubNativeRepositoryTestEvidence({
    valid: true, passed: true, summary: { total: 5, passed: 5, failed: 0 },
    failedTests: [], failureDetails: []
  }, {
    passed: false, test_file_count: 1, test_files: ["ai-singer/test_dataset_audit.py"],
    test_total: 2, tests_passed: 1, tests_failed: 1, failure_class: "assertion",
    roots_checked: ["ai-singer"],
    test_suites: [{
      root: "ai-singer", test_file_count: 1, test_total: 2, tests_passed: 1, tests_failed: 1,
      passed: false, failure_class: "assertion",
      failed_tests: [{ test_id: "test_contract (test_dataset_audit.ContractTests.test_contract)", test_file: "ai-singer/test_dataset_audit.py" }]
    }],
    failure_details: [{
      test: "test_contract", test_file: "ai-singer/test_dataset_audit.py",
      failureType: "assertion", diagnostic: "location: 'ai-singer/dataset_audit.py:42:1'"
    }]
  }, "a".repeat(40));
  assert.equal(combined.status, "failed");
  assert.equal(combined.baseSha, "a".repeat(40));
  assert.equal(combined.testsPassed, 6);
  assert.equal(combined.testsFailed, 1);
  assert.equal(combined.testTotal, 7);
  assert.equal(combined.failureClass, "assertion");
  assert.equal(combined.pythonTestFileCount, 1);
  assert.deepEqual(combined.pythonTestFiles, ["ai-singer/test_dataset_audit.py"]);
  assert.ok(combined.failedTests.some(value => value.includes("ai-singer/test_dataset_audit.py")));
  assert.equal(combined.failureDetails[0].test_file, "ai-singer/test_dataset_audit.py");
});

test("same-SHA repository test evidence passes only when both Node and Python suites pass", () => {
  const combined = combineGithubNativeRepositoryTestEvidence({
    valid: true, passed: true, summary: { total: 3, passed: 3, failed: 0 },
    failedTests: [], failureDetails: []
  }, {
    passed: true, test_file_count: 2, test_files: ["engine/test_preflight.py", "scripts/test_quality_check.py"],
    test_total: 4, tests_passed: 4, tests_failed: 0, failure_class: "none",
    roots_checked: ["engine", "scripts"], test_suites: [], failure_details: []
  }, "b".repeat(40));
  assert.equal(combined.status, "passed");
  assert.equal(combined.testsPassed, 7);
  assert.equal(combined.testsFailed, 0);
  assert.equal(combined.testTotal, 7);
  assert.equal(combined.pythonTestFileCount, 2);
  assert.equal(combined.pythonTestsPassed, 4);
});


test("bounded repair explicitly enqueues one same-SHA Node and Python repository test mission", async () => {
  const { shouldEnqueueRepositoryTestMission } = await import("./intelligence-github-native-tick.mjs");
  const workflow = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
  assert.equal(shouldEnqueueRepositoryTestMission({ explicit: true }), true);
  assert.equal(shouldEnqueueRepositoryTestMission({
    workflowRef: "Mehranmsh/mehranmsh.github.io/.github/workflows/intelligence-github-native-bounded-repair.yml@refs/heads/main"
  }), true);
  assert.equal(shouldEnqueueRepositoryTestMission({
    workflowRef: "Mehranmsh/mehranmsh.github.io/.github/workflows/intelligence-github-native.yml@refs/heads/main"
  }), false);
  assert.match(workflow, /MEHRAN_ENQUEUE_REPOSITORY_TEST_MISSION:\s*"true"/);
});


test("repository test failure triage reproduces only the exact test and never authorizes a source patch", async () => {
  const { resolveConfirmedGithubNativeDiagnostic } = await import("./intelligence-github-native-tick.mjs");
  const baseSha = "f".repeat(40);
  const testTargetPath = "scripts/repository-failure.test.mjs";
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["repository_tests_failed"];
  const digest = (await import("node:crypto")).createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const makeResult = status => ({
    executed: true, status: "completed", result: { success: true, evidence: {
      baseSha,
      diagnostic: { rootCauseKey, failureCodes,
        findingCodes: ["recent_github_native_mission_failure"], severity: "medium", digest, testTargetPath },
      verification: { status, checks: [{
        path: testTargetPath, exitCode: status === "not_reproduced" ? 0 : 1,
        timedOut: false, runnerError: null, total: 1,
        passed: status === "not_reproduced" ? 1 : 0,
        failed: status === "not_reproduced" ? 0 : 1,
        failureClass: status === "not_reproduced" ? "none" : "assertion"
      }] }
    } }
  });
  const passing = resolveConfirmedGithubNativeDiagnostic(makeResult("not_reproduced"), { baseSha });
  assert.equal(passing?.status, "not_reproduced");
  assert.equal(passing?.failure_code, "repository_tests_failed");
  const reproduced = resolveConfirmedGithubNativeDiagnostic(makeResult("test_failure_reproduced"), { baseSha });
  assert.equal(reproduced?.status, "test_failure_reproduced");
  assert.equal(reproduced?.failure_code, "repository_tests_failed");
  assert.equal(reproduced?.repair_verification, undefined);
  assert.equal(resolveConfirmedGithubNativeDiagnostic(makeResult("not_reproduced"), { baseSha: "e".repeat(40) }), null);
});


test("JSONC scanner accepts comments and trailing commas while preserving comment-like strings", async () => {
  const { inspectRepositoryJsonFiles } = await import("./intelligence-github-native-tick.mjs");
  const valid = "{\n  // Worker configuration comment\n  \"url\": \"https://example.test/a//b\",\n  \"note\": \"literal /* comment */ and // text\",\n  \"items\": [1, 2,],\n}";
  const checks = inspectRepositoryJsonFiles(
    ["wrangler.jsonc", "broken.jsonc"],
    path => path === "wrangler.jsonc" ? valid : '{ "items": [1, /* unterminated ]'
  );
  assert.equal(checks[0].passed, true);
  assert.equal(checks[1].passed, false);
  assert.equal(checks[1].reason, "invalid_json");
});


test("scan completeness reports framework and validation-unavailable source files", async () => {
  const { summarizeRepositoryScanCompleteness } = await import("./intelligence-github-native-tick.mjs");
  const result = summarizeRepositoryScanCompleteness([], false, [
    "src/NoParser.tsx", "pages/home.vue"
  ]);
  assert.equal(result.complete, false);
  assert.equal(result.readErrors, 0);
  assert.equal(result.unsupportedSourceFiles, 2);
  assert.deepEqual(result.unsupportedSourceFileSamples, [
    "pages/home.vue", "src/NoParser.tsx"
  ]);
});


test("supported source inventory discovers TypeScript and JSX while framework files remain explicit gaps", async () => {
  const { collectRepositorySourceFiles, collectRepositoryUnsupportedSourceFiles, collectRepositoryDockerfiles } =
    await import("./intelligence-github-native-tick.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-unsupported-source-"));
  try {
    process.chdir(root);
    for (const dir of ["src", "dist", "scripts", "pages", "components"]) mkdirSync(dir, { recursive: true });
    writeFileSync("src/App.tsx", "export const App = () => <main />;");
    writeFileSync("src/runtime.ts", "export const value: number = 1;");
    writeFileSync("dist/generated.jsx", "export default 1;");
    writeFileSync("src/runtime.mjs", "export const value = 1;");
    writeFileSync("pages/home.vue", "<template><main /></template>");
    writeFileSync("components/Card.svelte", "<main />");
    writeFileSync("Dockerfile", "FROM node:22");
    writeFileSync("scripts/runner.Dockerfile", "FROM python:3.12");
    assert.deepEqual(collectRepositorySourceFiles(), [
      "src/App.tsx", "src/runtime.mjs", "src/runtime.ts"
    ]);
    assert.deepEqual(collectRepositoryUnsupportedSourceFiles(), [
      "components/Card.svelte", "pages/home.vue"
    ]);
    assert.deepEqual(collectRepositoryDockerfiles(), ["Dockerfile", "scripts/runner.Dockerfile"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("repository YAML inventory includes issue templates as well as workflow files", async () => {
  const { collectRepositoryYamlFiles } = await import("./intelligence-github-native-tick.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repository-yaml-"));
  try {
    process.chdir(root);
    mkdirSync(".github/ISSUE_TEMPLATE", { recursive: true });
    mkdirSync(".github/workflows", { recursive: true });
    mkdirSync("dist", { recursive: true });
    writeFileSync(".github/ISSUE_TEMPLATE/health.yml", "name: Health\nbody: []\n");
    writeFileSync(".github/workflows/check.yml", "name: Check\non: workflow_dispatch\n");
    writeFileSync("dist/generated.yml", "invalid: [");
    const files = collectRepositoryYamlFiles();
    assert.deepEqual(files.map(item => item.path), [
      ".github/ISSUE_TEMPLATE/health.yml",
      ".github/workflows/check.yml"
    ]);
    assert.match(files[0].source, /name: Health/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("root-cause analysis accepts only SHA-bound supplied files and never authorizes a patch", async () => {
  const { createHash } = await import("node:crypto");
  const { analyzeGithubNativeRootCause } = await import("./intelligence-github-native-root-cause-analysis.mjs");
  const digest = value => createHash("sha256").update(value).digest("hex");
  const testPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const testContent = 'import { run } from "./example.mjs";\\ntest("works", () => run());';
  const sourceContent = "export function run() { return false; }";
  const files = [
    { path: testPath, sourceSha256: digest(testContent), content: testContent,
      contentSha256: digest(testContent), truncated: false },
    { path: sourcePath, sourceSha256: digest(sourceContent), content: sourceContent,
      contentSha256: digest(sourceContent), truncated: false }
  ];
  const body = {
    baseSha: "a".repeat(40), requestId: "b".repeat(64),
    failureCode: "repository_tests_failed", testTargetPath: testPath,
    testSourceSha256: digest(testContent), sourceTargetPath: sourcePath, failureClass: "assertion",
    testSummary: { total: 1, passed: 0, failed: 1 },
    failureOutput: "not ok 1 - works\\nAssertionError: expected true",
    files
  };
  const model = {
    schemaVersion: 1, classification: "source_defect", confidence: 0.91,
    summary: "The imported source function returns a value that violates the test assertion.",
    causalChain: ["The exact test imports the supplied implementation.", "The implementation returns false where the test requires true."],
    candidateTargets: [{ path: sourcePath, sourceSha256: digest(sourceContent),
      rationale: "The supplied implementation contradicts the reproduced assertion.",
      evidenceLines: [1] }],
    missingEvidence: [],
    repairDisposition: "separate_source_verification_required"
  };
  let called = false;
  const result = await analyzeGithubNativeRootCause({ body, runAI: async input => {
    called = true;
    assert.equal(input.responseSchema.required.includes("candidateTargets"), true);
    return { ok: true, text: JSON.stringify(model) };
  }});
  assert.equal(called, true);
  assert.equal(result.ok, true);
  assert.equal(result.patchAuthorized, false);
  assert.equal(result.sourceVerificationRequired, true);
  assert.equal(result.sourceTargetPath, sourcePath);
  assert.equal(result.analysis.candidateTargets[0].path, sourcePath);
});

test("root-cause analysis rejects a paired source path that is absent from same-SHA evidence", async () => {
  const { createHash } = await import("node:crypto");
  const { analyzeGithubNativeRootCause } = await import("./intelligence-github-native-root-cause-analysis.mjs");
  const content = 'test("fails", () => { throw new Error("failure"); });';
  const digest = createHash("sha256").update(content).digest("hex");
  const result = await analyzeGithubNativeRootCause({ body: {
    baseSha: "1".repeat(40), requestId: "2".repeat(64),
    failureCode: "unclassified_test_failure", testTargetPath: "scripts/failure.test.mjs",
    sourceTargetPath: "scripts/missing-source.mjs",
    testSourceSha256: digest, failureClass: "test_failure_unclassified",
    testSummary: { total: 1, passed: 0, failed: 1 }, failureOutput: "failure",
    files: [{ path: "scripts/failure.test.mjs", sourceSha256: digest,
      content, contentSha256: digest, truncated: false }]
  }, runAI: async () => { throw new Error("must not call model without paired source evidence"); } });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_root_cause_analysis_request");
});

test("root-cause analysis accepts an exactly reproduced unclassified test failure for diagnosis only", async () => {
  const { createHash } = await import("node:crypto");
  const { analyzeGithubNativeRootCause } = await import("./intelligence-github-native-root-cause-analysis.mjs");
  const content = 'test("fails", () => { throw new Error("unclassified"); });';
  const digest = value => createHash("sha256").update(value).digest("hex");
  const body = {
    baseSha: "f".repeat(40), requestId: "e".repeat(64),
    failureCode: "unclassified_test_failure", testTargetPath: "scripts/unclassified.test.mjs",
    testSourceSha256: digest(content), failureClass: "test_failure_unclassified",
    testSummary: { total: 1, passed: 0, failed: 1 }, failureOutput: "unclassified failure",
    files: [{ path: "scripts/unclassified.test.mjs", sourceSha256: digest(content),
      content, contentSha256: digest(content), truncated: false }]
  };
  const result = await analyzeGithubNativeRootCause({ body, runAI: async () => ({
    ok: true, text: JSON.stringify({
      schemaVersion: 1, classification: "inconclusive", confidence: 0.4,
      summary: "The reproduced failure does not yet establish a source defect.",
      causalChain: ["The exact test fails, but supplied evidence does not isolate a cause."],
      candidateTargets: [], missingEvidence: ["A verified source dependency is not yet available."],
      repairDisposition: "manual_review"
    })
  }) });
  assert.equal(result.ok, true);
  assert.equal(result.failureCode, "unclassified_test_failure");
  assert.equal(result.patchAuthorized, false);
});

test("root-cause analysis rejects hallucinated paths and mismatched evidence hashes", async () => {
  const { createHash } = await import("node:crypto");
  const { analyzeGithubNativeRootCause } = await import("./intelligence-github-native-root-cause-analysis.mjs");
  const digest = value => createHash("sha256").update(value).digest("hex");
  const testContent = 'test("fails", () => { throw new Error("failure"); });';
  const body = {
    baseSha: "c".repeat(40), requestId: "d".repeat(64),
    failureCode: "repository_tests_failed", testTargetPath: "scripts/failure.test.mjs",
    testSourceSha256: digest(testContent), failureClass: "assertion",
    testSummary: { total: 1, passed: 0, failed: 1 }, failureOutput: "AssertionError",
    files: [{ path: "scripts/failure.test.mjs", sourceSha256: digest(testContent),
      content: testContent, contentSha256: digest(testContent), truncated: false }]
  };
  const invalidModel = {
    schemaVersion: 1, classification: "source_defect", confidence: 0.95,
    summary: "A likely source defect was identified in an unavailable file.",
    causalChain: ["The test fails against the checked-out source."],
    candidateTargets: [{ path: "scripts/not-supplied.mjs", sourceSha256: "e".repeat(64),
      rationale: "The model guessed an implementation target.", evidenceLines: [1] }],
    missingEvidence: [], repairDisposition: "separate_source_verification_required"
  };
  const result = await analyzeGithubNativeRootCause({ body, runAI: async () => ({ ok: true, text: JSON.stringify(invalidModel) }) });
  assert.equal(result.ok, false);
  assert.equal(result.code, "root_cause_analysis_evidence_validation_failed");
  const tampered = { ...body, files: [{ ...body.files[0], content: "changed" }] };
  const rejected = await analyzeGithubNativeRootCause({ body: tampered, runAI: async () => {
    throw new Error("must not call model with tampered evidence");
  }});
  assert.equal(rejected.code, "root_cause_evidence_digest_mismatch");
});

test("the GitHub-native root-cause endpoint is D1-exempt and uses the complex analysis quota lane", () => {
  const worker = readFileSync("worker.js", "utf8");
  assert.match(worker, /githubNativeRootCauseAnalysisRoute/);
  assert.match(worker, /!githubNativePatchGenerationRoute && !githubNativeRootCauseAnalysisRoute/);
  assert.match(worker, /operation: "root_cause_analysis"/);
  assert.match(worker, /cloudflareReservation: 160/);
});


test("reproduced source defects enqueue read-only root-cause verification without authorizing a patch", () => {
  const source = readFileSync("scripts/intelligence-github-native-tick.mjs", "utf8");
  const queue = readFileSync("scripts/intelligence-github-native-queue.mjs", "utf8");
  assert.match(source, /root_cause_candidate_queued_for_read_only_verification/);
  assert.match(source, /root_cause_candidate_recorded_for_manual_review/);
  assert.match(source, /persistGithubNativeRootCauseReview/);
  assert.match(source, /rootCause\.result\?\.patchAuthorized === false/);
  assert.match(source, /rootCauseAnalysis: options\.diagnosticRootCauseAnalysis/);
  assert.match(queue, /createGithubNativeTask/);
  assert.match(queue, /enqueueGithubNativeTask/);
  assert.match(queue, /automatic_verification_pending/);
  assert.match(queue, /patch_authorized: false/);
  assert.match(queue, /allowed_actions: \[\]/);
});


test("HTML structure scan detects malformed nesting and unclosed elements without false positives for optional tags", () => {
  const valid = "<!doctype html><html><head><title>ok</title></head><body><ul><li>one<li>two</ul><p>text<div>block</div></body></html>";
  const invalid = "<main><section><div></section><article>missing close</main>";
  const result = inspectHtmlStructure(["valid.html", "broken.html"], path => path === "valid.html" ? valid : invalid);
  assert.equal(result.pagesChecked, 2);
  assert.equal(result.pagesWithStructuralErrors.length, 1);
  assert.equal(result.pagesWithStructuralErrors[0].pagePath, "broken.html");
  assert.ok(result.pagesWithStructuralErrors[0].errors.some(error => error.kind === "misnested_closing_tag"));
  assert.ok(result.pagesWithStructuralErrors[0].errors.some(error => error.kind === "unclosed_element"));
  assert.ok(result.pagesWithStructuralErrors[0].errors.every(error => /^[a-f0-9]{64}$/.test(error.sourceSha256)));
});

test("HTML structure scan isolates unreadable pages", () => {
  const errors = [];
  const result = inspectHtmlStructure(["broken.html", "ok.html"], path => {
    if (path === "broken.html") throw new Error("private read detail");
    return "<main><p>ok</main>";
  }, error => errors.push(error));
  assert.equal(result.pagesChecked, 1);
  assert.equal(result.unreadablePages, 1);
  assert.equal(errors.length, 1);
});


test("JavaScript relative imports do not treat a directory as a resolvable module without a file entry", async () => {
  const { inspectJavaScriptRelativeImports } = await import("./intelligence-github-native-tick.mjs");
  const existing = new Set(["src", "src/empty", "src/package", "src/package/index.mjs"]);
  const regular = new Set(["src/package/index.mjs"]);
  const checks = inspectJavaScriptRelativeImports("src/consumer.mjs",
    'import "./empty"; import "./package";',
    path => existing.has(path), path => regular.has(path));
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: "./empty", present: false },
    { target: "./package", present: true }
  ]);
});


test("root-cause cache key is stable for the same immutable test evidence and changes with failure output", async () => {
  const { createHash } = await import("node:crypto");
  const { createGithubNativeRootCauseCacheKey, isValidGithubNativeRootCauseCacheEntry } =
    await import("./intelligence-github-native-root-cause-analysis.mjs");
  const digest = value => createHash("sha256").update(value).digest("hex");
  const testContent = 'test("fails", () => { throw new Error("failure"); });';
  const body = {
    baseSha: "a".repeat(40), requestId: "b".repeat(64),
    failureCode: "repository_tests_failed", testTargetPath: "scripts/failure.test.mjs",
    testSourceSha256: digest(testContent), failureClass: "assertion",
    testSummary: { total: 1, passed: 0, failed: 1 },
    failureOutput: "not ok 1 - fails\\nAssertionError: expected true",
    files: [{ path: "scripts/failure.test.mjs", sourceSha256: digest(testContent),
      content: testContent, contentSha256: digest(testContent), truncated: false }]
  };
  const first = await createGithubNativeRootCauseCacheKey(body);
  const same = await createGithubNativeRootCauseCacheKey({ ...body, requestId: "c".repeat(64) });
  const changed = await createGithubNativeRootCauseCacheKey({ ...body, failureOutput: "different failure output" });
  assert.equal(first, same);
  assert.notEqual(first, changed);
  const cachedResult = { ok: true, baseSha: body.baseSha,
    testTargetPath: body.testTargetPath, patchAuthorized: false,
    analysis: { classification: "source_defect", confidence: 0.9 } };
  assert.equal(isValidGithubNativeRootCauseCacheEntry({
    schemaVersion: 1, cacheKey: first, baseSha: body.baseSha,
    failureCode: body.failureCode, failureClass: body.failureClass,
    testTargetPath: body.testTargetPath, testSourceSha256: body.testSourceSha256,
    failureOutputSha256: digest(body.failureOutput), result: cachedResult
  }, body, first), true);
  assert.equal(isValidGithubNativeRootCauseCacheEntry({
    schemaVersion: 1, cacheKey: first, baseSha: "d".repeat(40),
    failureCode: body.failureCode, failureClass: body.failureClass,
    testTargetPath: body.testTargetPath, testSourceSha256: body.testSourceSha256,
    failureOutputSha256: digest(body.failureOutput), result: cachedResult
  }, body, first), false);
});


test("root-cause runner requires and includes an explicitly paired same-SHA source target", () => {
  const runner = readFileSync("scripts/intelligence-github-native-root-cause-analysis-runner.mjs", "utf8");
  assert.match(runner, /const sourceTargetPath = diagnostic\?\.sourceTargetPath/);
  assert.match(runner, /exact_source_target_identity_unavailable/);
  assert.match(runner, /collectBoundedDependencyPaths/);
  assert.match(runner, /sourceCandidatePaths\.length > 40/);
  assert.match(runner, /maxPaths: Math\.max\(0, 81 - files\.length\)/);
  assert.match(runner, /maxPending: 160/);
  assert.match(runner, /if \(files\.length > 81\)/);
  assert.match(runner, /if \(!dependencyGraph\.complete\)/);
  assert.ok(runner.includes("isAllowedInspectionPath(path)"));
  assert.ok(runner.includes("SOURCE_EXTENSION.test(path)"));
});

test("root-cause evidence excerpts preserve original source line numbers", () => {
  const runner = readFileSync("scripts/intelligence-github-native-root-cause-analysis-runner.mjs", "utf8");
  assert.match(runner, /const content = truncated \? source\.slice\(0, maxChars\) : source/);
  assert.match(runner, /Keep excerpts anchored at byte\/line zero/);
  assert.doesNotMatch(runner, /source\.slice\(0, Math\.floor\(maxChars \* 0\.8\)\)[\s\S]{0,120}source\.slice\(-Math\.floor\(maxChars \* 0\.2\)\)/);
});

test("root-cause cache writes parseable JSON with a real newline terminator", () => {
  const runner = readFileSync("scripts/intelligence-github-native-root-cause-analysis-runner.mjs", "utf8");
  assert.ok(runner.includes('}) + "\\n");'));
  assert.ok(!runner.includes('}) + "\\\\n");'));
});


test("root-cause review handoff is durable, deduplicated, and non-executable", async () => {
  const { persistGithubNativeRootCauseReview, listGithubNativeMissions } =
    await import("./intelligence-github-native-queue.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-tick-root-cause-review-"));
  try {
    process.chdir(root);
    const input = {
      baseSha: "e".repeat(40), requestId: "f".repeat(64),
      failureCode: "repository_tests_failed",
      testTargetPath: "scripts/failure.test.mjs",
      failureEvidence: { schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1, signatureSha256: "a".repeat(64), frames: [] },
      analysis: {
        classification: "source_defect", confidence: 0.9,
        summary: "The source module produces the value that breaks the test.",
        causalChain: ["The test calls the module.", "The module returns an invalid value."],
        candidateTargets: [{
          path: "scripts/runtime.mjs", sourceSha256: "a".repeat(64),
          rationale: "The candidate function produces the observed invalid value.",
          evidenceLines: [10]
        }],
        missingEvidence: ["A deterministic source rule has not confirmed the defect."],
        repairDisposition: "separate_source_verification_required"
      }
    };
    const first = persistGithubNativeRootCauseReview(input);
    const repeated = persistGithubNativeRootCauseReview(input);
    assert.equal(first.created, true);
    assert.equal(repeated.created, false);
    const saved = listGithubNativeMissions("review_required")
      .find(entry => entry.mission.id === first.missionId)?.mission;
    assert.equal(saved?.base_sha, input.baseSha);
    assert.equal(saved?.patch_authorized, false);
    assert.deepEqual(saved?.scope.allowed_actions, []);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("review listing exposes root-cause candidates alongside operational risks", async () => {
  const { listOperationalRiskReviews } =
    await import("./intelligence-github-native-risk-review.mjs");
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-review-list-"));
  try {
    const id = "root-cause-" + "a".repeat(40);
    writeFileSync(join(root, id + ".json"), JSON.stringify({
      id, status: "review_required",
      source: "github_native_root_cause_analysis",
      base_sha: "b".repeat(40), test_target_path: "scripts/failure.test.mjs",
      observed_at: "2026-12-27T00:00:00.000Z",
      patch_authorized: false,
      analysis: {
        summary: "A source candidate requires independent verification.",
        repair_disposition: "separate_source_verification_required",
        candidate_targets: [{ path: "scripts/runtime.mjs" }]
      }
    }));
    const listed = listOperationalRiskReviews({ root });
    assert.equal(listed.count, 1);
    assert.equal(listed.records[0].review_type, "root_cause_analysis");
    assert.equal(listed.records[0].source_path, "scripts/failure.test.mjs");
    assert.deepEqual(listed.records[0].candidate_targets, ["scripts/runtime.mjs"]);
    assert.equal(listed.records[0].patch_authorized, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("root-cause review dispositions are audited, SHA-bound, candidate-bound, and never authorize patches", async () => {
  const { applyRootCauseReviewDisposition, listOperationalRiskReviews } =
    await import("./intelligence-github-native-risk-review.mjs");
  const { githubNativeTaskQueueSummary } =
    await import("./intelligence-github-native-task-queue.mjs");
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-disposition-"));
  const baseSha = "c".repeat(40);
  const candidatePath = "scripts/runtime.mjs";
  const makeRecord = (id, recordBaseSha = baseSha, provenanceVerified = true) => writeFileSync(join(root, id + ".json"), JSON.stringify({
    id, status: "review_required", source: "github_native_root_cause_analysis",
    base_sha: recordBaseSha, patch_authorized: false,
    scope: { allowed_actions: [] },
    failure_code: "isolated_repair_tests_failed", test_target_path: "scripts/runtime.test.mjs",
    failure_evidence: { schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1, signatureSha256: "b".repeat(64), frames: [] },
    candidate_verifications: provenanceVerified ? [{ path: candidatePath, outcome: "source_hash_and_line_provenance_verified", source_sha256: "d".repeat(64), evidence_lines: [1] }] : [],
    analysis: { classification: "source_defect", candidate_targets: [{ path: candidatePath, source_sha256: "d".repeat(64), evidence_lines: [1] }] }
  }));
  const nonce = "11111111-1111-4111-8111-111111111111";
  const previous = process.cwd();
  try {
    process.chdir(root);
    const confirmedId = "root-cause-" + "a".repeat(40);
    makeRecord(confirmedId);
    const confirmed = applyRootCauseReviewDisposition({
      root, rootCauseId: confirmedId, decision: "source_defect_confirmed",
      reviewer: "reviewer.one", expectedBaseSha: baseSha, candidatePath,
      rationale: "Candidate matches the recorded failure evidence.",
      attestationNonce: nonce
    });
    assert.equal(confirmed.status, "source_defect_confirmed");
    assert.equal(confirmed.patch_authorized, false);
    assert.deepEqual(confirmed.allowed_actions, []);
    assert.equal(confirmed.verification_task.action_type, "verify_root_cause_candidate");
    assert.equal(confirmed.verification_task.requires_ai, false);
    assert.equal(confirmed.verification_task.requires_d1, false);
    assert.equal(confirmed.verification_task_enqueue.created, true);
    assert.equal(confirmed.verification_task_enqueue.status, "queued");
    assert.equal(githubNativeTaskQueueSummary().queued, 1);
    const listed = listOperationalRiskReviews({ root });
    assert.equal(listed.records[0].status, "source_defect_confirmed");
    assert.equal(listed.records[0].verification_task_id, confirmed.verification_task.id);
    assert.equal(listed.records[0].verification_task_enqueue_status, "queued");
    assert.equal(listed.records[0].patch_authorized, false);

    const unverifiedId = "root-cause-" + "f".repeat(40);
    makeRecord(unverifiedId, baseSha, false);
    assert.throws(() => applyRootCauseReviewDisposition({
      root, rootCauseId: unverifiedId, decision: "source_defect_confirmed",
      reviewer: "reviewer.one", expectedBaseSha: baseSha, candidatePath,
      rationale: "Candidate needs source provenance first.",
      attestationNonce: "55555555-5555-4555-8555-555555555555"
    }), /root_cause_candidate_provenance_not_verified/);

    const evidenceId = "root-cause-" + "b".repeat(40);
    makeRecord(evidenceId);
    const pending = {
      root, rootCauseId: evidenceId, decision: "needs_more_evidence",
      reviewer: "reviewer.one", expectedBaseSha: baseSha, candidatePath,
      rationale: "The causal link needs one more independent check.",
      attestationNonce: "22222222-2222-4222-8222-222222222222"
    };
    applyRootCauseReviewDisposition(pending);
    assert.throws(() => applyRootCauseReviewDisposition(pending), /attestation_replayed/);
    const staleId = "root-cause-" + "c".repeat(40);
    makeRecord(staleId, "f".repeat(40));
    assert.throws(() => applyRootCauseReviewDisposition({
      ...pending, rootCauseId: staleId,
      expectedBaseSha: "e".repeat(40), attestationNonce: "33333333-3333-4333-8333-333333333333"
    }), /stale_root_cause_review_base_sha/);
    assert.throws(() => applyRootCauseReviewDisposition({
      ...pending, rootCauseId: "root-cause-" + "d".repeat(40),
      candidatePath: "../outside.mjs", attestationNonce: "44444444-4444-4444-8444-444444444444"
    }), /invalid_root_cause_candidate_path/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("root-cause evidence verifier binds checkout SHA, source digest, and evidence line ranges without confirming semantics", async () => {
  const { createHash } = await import("node:crypto");
  const { verifyRootCauseCandidateEvidence, listOperationalRiskReviews } = await import("./intelligence-github-native-risk-review.mjs");
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-verify-state-"));
  const checkout = mkdtempSync(join(tmpdir(), "mehran-root-cause-verify-checkout-"));
  const baseSha = "9".repeat(40);
  const id = "root-cause-" + "e".repeat(40);
  const source = "export function run() { return false; }\n// evidence line\n";
  const digest = createHash("sha256").update(source).digest("hex");
  try {
    mkdirSync(join(checkout, "scripts"));
    writeFileSync(join(checkout, "scripts", "runtime.mjs"), source);
    writeFileSync(join(root, id + ".json"), JSON.stringify({
      id, status: "review_required", source: "github_native_root_cause_analysis",
      base_sha: baseSha, patch_authorized: false, scope: { allowed_actions: [] },
      analysis: { candidate_targets: [
        { path: "scripts/runtime.mjs", source_sha256: digest, evidence_lines: [2] },
        { path: "scripts/other.mjs", source_sha256: "a".repeat(64), evidence_lines: [1] }
      ] }
    }));
    const result = verifyRootCauseCandidateEvidence({ root, checkoutRoot: checkout, rootCauseId: id, currentBaseSha: baseSha });
    assert.equal(result.success, true);
    assert.equal(result.verified_candidates, 1);
    assert.equal(result.verifications[0].outcome, "source_hash_and_line_provenance_verified");
    assert.equal(result.verifications[1].outcome, "rejected_missing_or_unsafe_source");
    assert.equal(result.semantic_defect_confirmed, false);
    assert.equal(result.patch_authorized, false);
    assert.deepEqual(result.allowed_actions, []);
    const reviewListing = listOperationalRiskReviews({ root });
    assert.equal(reviewListing.records[0].candidate_verifications[0].outcome, "source_hash_and_line_provenance_verified");
    assert.equal(reviewListing.records[0].semantic_defect_confirmed, false);
    const stale = verifyRootCauseCandidateEvidence({
      root, checkoutRoot: checkout, rootCauseId: id, currentBaseSha: "8".repeat(40)
    });
    assert.equal(stale.success, false);
    assert.equal(stale.code, "stale_root_cause_checkout_sha");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
  }
});


test("root-cause verification task rechecks exact source provenance without semantic approval or patch authority", async () => {
  const { createHash } = await import("node:crypto");
  const { executeGithubNativeTask } = await import("./intelligence-github-native-task-executor.mjs");
  const { createGithubNativeTask, validateGithubNativeTask } = await import("./intelligence-github-native-task-queue.mjs");
  const { listOperationalRiskReviews } = await import("./intelligence-github-native-risk-review.mjs");
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-task-executor-"));
  const previous = process.cwd();
  const previousSha = process.env.GITHUB_SHA;
  const { spawnSync } = await import("node:child_process");
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: previous, encoding: "utf8" });
  const baseSha = head.status === 0 ? head.stdout.trim() : (previousSha || "a".repeat(40));
  try {
    process.chdir(root);
    process.env.GITHUB_SHA = baseSha;
    mkdirSync("scripts", { recursive: true });
    const source = "export function run() { return 1; }\n// evidence line\n";
    writeFileSync("scripts/runtime.mjs", source);
    writeFileSync("scripts/runtime.test.mjs", "import test from \"node:test\";\ntest(\"runtime\", () => {});\n");
    const payload = {
      rootCauseId: "root-cause-" + "9".repeat(40),
      candidatePath: "scripts/runtime.mjs",
      sourceSha256: createHash("sha256").update(source).digest("hex"),
      evidenceLines: [2],
      testTargetPath: "scripts/runtime.test.mjs",
      failureCode: "isolated_repair_tests_failed"
    };
    const task = createGithubNativeTask({
      id: "root-cause-runtime-check", idempotency_key: "root-cause-runtime-check-key",
      title: "Verify root-cause candidate", objective: "Recheck candidate source provenance at the recorded immutable SHA.",
      action_type: "verify_root_cause_candidate", payload, base_sha: baseSha, max_attempts: 1
    });
    assert.equal(validateGithubNativeTask(task).valid, true);
    mkdirSync("intelligence/github-native/review_required", { recursive: true });
    const reviewPath = join("intelligence/github-native/review_required", payload.rootCauseId + ".json");
    writeFileSync(reviewPath, JSON.stringify({
      id: payload.rootCauseId, status: "source_defect_confirmed",
      source: "github_native_root_cause_analysis", base_sha: baseSha,
      reviewed_candidate_path: payload.candidatePath,
      failure_code: payload.failureCode, test_target_path: payload.testTargetPath,
      verification_task_id: task.id, patch_authorized: false, scope: { allowed_actions: [] },
      analysis: { classification: "source_defect", candidate_targets: [{
        path: payload.candidatePath, source_sha256: payload.sourceSha256,
        evidence_lines: payload.evidenceLines
      }] }
    }));
    const result = executeGithubNativeTask(task);
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.evidence.verification.status, "candidate_provenance_verified_test_not_reproduced");
    assert.equal(result.evidence.testVerification.status, "not_reproduced");
    assert.equal(result.evidence.reviewRecordUpdate.success, true);
    assert.equal(JSON.parse(readFileSync(reviewPath, "utf8")).candidate_task_verification.test_status, "not_reproduced");
    assert.equal(listOperationalRiskReviews().records[0].candidate_task_verification.test_status, "not_reproduced");
    assert.equal(result.evidence.semanticDefectConfirmed, false);
    assert.equal(result.evidence.patchAuthorized, false);
    assert.deepEqual(result.evidence.allowedActions, []);

    writeFileSync("scripts/runtime.mjs", "export function run() { return 2; }\n// changed evidence\n");
    const mismatch = executeGithubNativeTask(task);
    assert.equal(mismatch.success, false);
    assert.equal(mismatch.evidence.verification.status, "source_hash_mismatch");
    assert.equal(mismatch.evidence.patchAuthorized, false);
    assert.equal(JSON.parse(readFileSync(reviewPath, "utf8")).candidate_task_verification.outcome, "source_hash_mismatch");
  } finally {
    process.chdir(previous);
    if (previousSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = previousSha;
    rmSync(root, { recursive: true, force: true });
  }
});

test("pairs an unclassified reproduced test failure with same-SHA source identity before repair planning", async () => {
  const { createHash } = await import("node:crypto");
  const { resolveConfirmedGithubNativeDiagnostic } = await import("./intelligence-github-native-tick.mjs");
  const { buildGithubNativeSelfRepairMission } =
    await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } =
    await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "e".repeat(40);
  const rootCauseKey = "repair_test_verification";
  const testTargetPath = "scripts/unclassified-runtime.test.mjs";
  const sourceTargetPath = "scripts/unclassified_runtime_source.py";
  const failureCode = "unclassified_test_failure";
  const failureCodes = [failureCode];
  const sourceSha256 = createHash("sha256").update("source snapshot").digest("hex");
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, testTargetPath, sourceTargetPath, failureCodes
  })).digest("hex");
  const taskResult = {
    executed: true,
    status: "completed",
    result: { success: true, evidence: {
      baseSha,
      files: [{ path: sourceTargetPath, sha256: sourceSha256 }],
      diagnostic: { rootCauseKey, testTargetPath, sourceTargetPath, failureCodes, digest },
      verification: { status: "test_failure_reproduced", checks: [
        { path: testTargetPath, exitCode: 1, timedOut: false, runnerError: null,
          total: 1, failed: 1, failureClass: "assertion" },
        { path: sourceTargetPath, findingCode: failureCode,
          verifier: "same_sha_source_identity", passed: true, sourceSha256 }
      ]}
    }}
  };
  const findings = [{
    severity: "medium", code: "recent_github_native_mission_failure",
    failureCode, targetKind: "source", targetPath: sourceTargetPath
  }];
  const resolved = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  assert.equal(resolved?.status, "test_failure_reproduced");
  assert.equal(resolved?.repair_verification?.status, "confirmed");
  assert.equal(resolved?.repair_verification?.finding_code, failureCode);
  const planned = buildGithubNativeSelfRepairMission({
    baseSha, findings, diagnosticVerification: resolved.repair_verification
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.scope.patch_target_path, sourceTargetPath);
  assert.equal(planned.mission.scope.patch_target_paths, undefined);
  assert.equal(planned.mission.scope.ai_patch_allowed, true);
  assert.equal(planned.mission.ai_required, true);
  assert.equal(planned.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);
});


test("Wrangler diagnostics use the JSONC parser for wrangler.jsonc", () => {
  const tick = readFileSync("scripts/intelligence-github-native-tick.mjs", "utf8");
  assert.ok(tick.includes('return /\\.jsonc$/i.test(path) ? parseJsoncSource(source) : JSON.parse(source);'));
});


test("control-plane and repository coverage findings retain evidence-only paths", () => {
  const tick = readFileSync("scripts/intelligence-github-native-tick.mjs", "utf8");
  assert.match(tick, /workflow_yaml_invalid[^\n]*evidencePath: check\.path/);
  assert.match(tick, /wrangler_config_invalid[^\n]*evidencePath: "wrangler\.jsonc"/);
  assert.match(tick, /github_native_workflow_invalid[^\n]*evidencePath: workflowPath/);
  assert.match(tick, /unsupported_source_syntax_scan[\s\S]{0,300}evidencePaths: unsupportedSourceFiles\.slice\(0, 20\)/);
});


test("scheduled Worker D1 inventory retains exact read-only callsite evidence", async () => {
  const { inspectWorkerScheduledD1Usage } = await import("./intelligence-github-native-tick.mjs");
  const source = [
    "export default {",
    "  async scheduled(controller, env, ctx) {",
    '    if (env.MEHRAN_LEGACY_SCHEDULER_ENABLED !== "true") return;',
    '    await env.DB.prepare("SELECT 1").run();',
    "  },",
    "  async fetch(request, env) { return new Response('ok'); }",
    "};"
  ].join("\n");
  const guarded = inspectWorkerScheduledD1Usage(source);
  assert.equal(guarded.path, "worker.js");
  assert.equal(guarded.handlerPresent, true);
  assert.equal(guarded.referencesD1, true);
  assert.equal(guarded.schedulingDisabled, true);
  assert.equal(guarded.guardLine, 3);
  assert.equal(guarded.firstD1Line, 4);
  assert.deepEqual(guarded.d1CallSites, [{ operation: "prepare", line: 4 }]);
  assert.equal(JSON.stringify(guarded).includes("SELECT 1"), false);
  const unguarded = inspectWorkerScheduledD1Usage(source.replace(
    '    if (env.MEHRAN_LEGACY_SCHEDULER_ENABLED !== "true") return;\n', ""
  ));
  assert.equal(unguarded.schedulingDisabled, false);
  assert.equal(unguarded.firstD1Line, 3);
});


test("task-claim D1 inventory preserves stage, SQL operation, table, and line without SQL text", async () => {
  const { inspectWorkerTaskClaimD1Usage } = await import("./intelligence-github-native-tick.mjs");
  const source = [
    'if (path === "/agent/v1/tasks/next" && method === "GET") {',
    '  let diagnosticStage = "validate_claim_mode";',
    '  diagnosticStage = "recover_expired_max_attempts_select";',
    '  const rows = await runIntelligenceD1OperationWithRetry(() => env.DB.prepare("SELECT id FROM intelligence_tasks WHERE status=\'in_progress\'").all());',
    '  diagnosticStage = "recover_expired_max_attempts_update";',
    '  await runIntelligenceD1OperationWithRetry(() => env.DB.prepare("UPDATE intelligence_tasks SET status=\'blocked\' WHERE id=?").bind("id").run());',
    "} catch (err) {",
    '  console.error("INTELLIGENCE_TASK_NEXT_FAILURE", { message: String(err?.message || err).slice(0, 300) });',
    '  diagnosticStage = "unknown";',
    "}"
  ].join("\n");
  const result = inspectWorkerTaskClaimD1Usage(source, {
    errorClassifierSource: 'if (code === "d1_internal_error") return "d1_internal_error";',
    d1RetrySource: 'const DEFAULT_MAX_ATTEMPTS = 3; if (/daily row read limit/i.test(message)) return false; return code === "d1_internal_error"; const attempts = Math.min(4, maxAttempts); await sleep(100 * attempt);'
  });
  assert.equal(result.routePresent, true);
  assert.equal(result.referencesD1, true);
  assert.equal(result.routeOperation, "task_claim");
  assert.equal(result.firstD1Line, 4);
  assert.equal(result.guardedByLegacySchedulerFlag, false);
  assert.deepEqual(result.d1CallSites, [
    { stage: "recover_expired_max_attempts_select", operation: "select", table: "intelligence_tasks", line: 4 },
    { stage: "recover_expired_max_attempts_update", operation: "update", table: "intelligence_tasks", line: 6 }
  ]);
  assert.equal(JSON.stringify(result).includes("SELECT id"), false);
  assert.equal(JSON.stringify(result).includes("UPDATE intelligence_tasks"), false);
  assert.equal(result.usesJson1, false);
  assert.deepEqual(result.json1CallSites, []);
  assert.deepEqual(result.errorClassification, {
    d1InternalErrorMapped: true,
    logsErrorMessage: true,
    errorLogMessageCap: 300,
    errorLogLine: 8
  });
  assert.deepEqual(result.retryPolicy, {
    defaultMaxAttempts: 3,
    maxAllowedAttempts: 4,
    retriesD1InternalError: true,
    dailyReadLimitNonRetryable: true,
    baseDelayMs: 100
  });
});


test("workflow routing recognizes the durable scheduled D1-free bounded repair path", async () => {
  const { inspectAutonomyWorkflowRouting } = await import("./intelligence-github-native-tick.mjs");
  const legacy = [
    "name: Legacy runner",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      run:",
    "        required: true",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  run:",
    "    steps:",
    "      - name: Claim",
    "        if: github.event_name == 'schedule' || github.event_name == 'push'",
    '        run: curl "$WORKER_URL/agent/v1/tasks/next?mode=deterministic"',
    '      - run: curl "$WORKER_URL/agent/v1/tasks/next?mode=patch-proposals-only"',
    '      - run: curl "$WORKER_URL/agent/v1/tasks/next?mode=deterministic-repair-proposals"',
    '      - run: echo "d1_connectivity_probe"'
  ].join("\n");
  const native = [
    "name: GitHub-native runner",
    "# No Cloudflare D1 required for this path.",
    "# Automatic schedule and push execution are paused until diagnosis and repair expansion is complete.",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      confirm_autonomy_cycle:",
    "        required: true",
    "permissions:",
    "  contents: write",
    "jobs:",
    "  run:",
    "    steps:",
    "      - name: Verify GitHub-native AI and D1 isolation"
  ].join("\n");
  const boundedRepair = [
    "name: Bounded repair",
    "on:",
    "  schedule:",
    '    - cron: "47 * * * *"',
    "  push:",
    "    branches: [main]",
    "    paths:",
    '      - "scripts/intelligence-github-native-*.mjs"',
    "  workflow_dispatch:",
    "    inputs:",
    "      confirm_bounded_repair:",
    "        required: true",
    "jobs:",
    "  bounded-repair:",
    "    if: (github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'push')) || (github.event_name == 'workflow_dispatch' && inputs.confirm_bounded_repair == true)",
    "    env:",
    '      MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED: "false"'
  ].join("\n");
  const supervisorWorkflow = [
    "name: Independent recovery supervisor",
    "on:",
    "  workflow_run:",
    '    workflows: ["MEHRAN INTELLIGENCE private work-package runner"]',
    "    types: [completed]",
    "permissions:",
    "  actions: write"
  ].join("\n");
  const supervisorScript = [
    "const RUNNER_WORKFLOW_ID = 426834000;",
    "if (attempt < 2) {",
    '  await github.request("POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs", args);',
    "}"
  ].join("\n");
  const result = inspectAutonomyWorkflowRouting(legacy, native, supervisorWorkflow, supervisorScript, boundedRepair);
  assert.equal(result.legacyRunner.manualOnly, true);
  assert.equal(result.legacyRunner.usesD1TaskClaim, true);
  assert.equal(result.legacyRunner.schedulePushStepConditionUnreachable, true);
  assert.deepEqual(result.legacyRunner.taskClaimModes, [
    "deterministic", "patch-proposals-only", "deterministic-repair-proposals"
  ]);
  assert.equal(result.legacyRunner.hasD1ConnectivityProbeOnFailure, true);
  assert.equal(result.githubNative.manualOnly, true);
  assert.equal(result.githubNative.d1FreeDeclared, true);
  assert.equal(result.githubNative.confirmationRequired, true);
  assert.equal(result.githubNative.automaticSchedulePushPaused, true);
  assert.equal(result.boundedRepair.triggers.schedule, true);
  assert.equal(result.boundedRepair.triggers.push, true);
  assert.equal(result.boundedRepair.automatic, true);
  assert.equal(result.boundedRepair.manualConfirmationRequired, true);
  assert.equal(result.boundedRepair.mainBranchGuarded, true);
  assert.equal(result.boundedRepair.schedulePushExecutionAllowed, true);
  assert.equal(result.boundedRepair.autoMergeDisabled, true);
  assert.equal(result.boundedRepair.usesLegacyD1TaskClaim, false);
  assert.equal(result.automaticD1FreeRouteEnabled, true);
  assert.equal(result.routingGap, false);
  assert.equal(result.recoverySupervisor.workflowRunTriggered, true);
  assert.equal(result.recoverySupervisor.targetsLegacyRunner, true);
  assert.equal(result.recoverySupervisor.automaticallyRerunsFailedJobs, true);
  assert.equal(result.recoverySupervisor.maxAutomaticRetries, 1);
});


test("task-claim inventory follows authorization helper D1 calls transitively", async () => {
  const { inspectWorkerTaskClaimD1Usage } = await import("./intelligence-github-native-tick.mjs");
  const source = [
    "async function resolveIntelligenceAuthorizedTaskIds(env, taskRows) {",
    "  const packageIds = taskRows.map(row => row.work_package_id);",
    "  if (packageIds.length) {",
    '    const packages = await runIntelligenceD1OperationWithRetry(() => env.DB.prepare("SELECT id,scope_json FROM intelligence_work_packages WHERE id IN (" + placeholders + ")").bind(...packageIds).all());',
    "  }",
    "}",
    'if (path === "/agent/v1/tasks/next" && method === "GET") {',
    "  const authorizedTaskIds = async taskRows => resolveIntelligenceAuthorizedTaskIds(env, taskRows);",
    '  diagnosticStage = "recover_expired_max_attempts_authorize";',
    "  await authorizedTaskIds(expiredMaxRows.results || []);",
    '  diagnosticStage = "recover_expired_retryable_claims";',
    "  await authorizedTaskIds(expiredRetryableRows.results || []);",
    '  diagnosticStage = "repair_stale_approval_labels";',
    "  await authorizedTaskIds(staleApprovalRows.results || []);",
    '  diagnosticStage = "select_candidate";',
    "  await authorizedTaskIds(candidateRows.results || []);",
    "} catch (err) {",
    "}"
  ].join("\n");
  const result = inspectWorkerTaskClaimD1Usage(source);
  assert.equal(result.referencesD1, true);
  assert.equal(result.d1CallSites.length, 0);
  assert.equal(result.transitiveD1CallSites.length, 4);
  assert.equal(result.potentialD1CallCount, 4);
  assert.deepEqual(result.transitiveD1CallSites, [
    { helper: "resolveIntelligenceAuthorizedTaskIds", stage: "recover_expired_max_attempts_authorize",
      operation: "select", table: "intelligence_work_packages", definitionLine: 4, invokedAtLine: 10, conditional: true },
    { helper: "resolveIntelligenceAuthorizedTaskIds", stage: "recover_expired_retryable_claims",
      operation: "select", table: "intelligence_work_packages", definitionLine: 4, invokedAtLine: 12, conditional: true },
    { helper: "resolveIntelligenceAuthorizedTaskIds", stage: "repair_stale_approval_labels",
      operation: "select", table: "intelligence_work_packages", definitionLine: 4, invokedAtLine: 14, conditional: true },
    { helper: "resolveIntelligenceAuthorizedTaskIds", stage: "select_candidate",
      operation: "select", table: "intelligence_work_packages", definitionLine: 4, invokedAtLine: 16, conditional: true }
  ]);
  assert.equal(JSON.stringify(result).includes("SELECT id,scope_json"), false);
});
