import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGithubNativeMission, dispatchGithubNativeAction } from "./intelligence-github-native-queue.mjs";
import { observeGithubNativeFindings } from "./intelligence-github-native-tick.mjs";
import { inspectWorkerD1Inventory } from "./intelligence-github-native-tick.mjs";
import { inspectWorkerScheduledD1Usage } from "./intelligence-github-native-tick.mjs";
import { inspectPythonRelativeImports } from "./intelligence-github-native-tick.mjs";

test("GitHub-native executor never marks an unimplemented bounded repair as completed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-github-native-repair-guard-"));
  try {
    process.chdir(root);
    for (const path of [
      "worker.js",
      "wrangler.jsonc",
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      ".github/workflows/intelligence-github-native.yml"
    ]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      const fixture = path === "wrangler.jsonc"
        ? JSON.stringify({ vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" }, triggers: { crons: [] } })
        : path === ".github/workflows/intelligence-github-native.yml"
          ? 'name: native fixture\non:\n  workflow_dispatch:\n    inputs:\n      confirm_autonomy_cycle:\n        required: true\n        type: boolean\n        default: false\npermissions:\n  contents: write\n  pull-requests: write\nconcurrency:\n  cancel-in-progress: false\njobs:\n  run:\n    if: github.ref == \'refs/heads/main\' && github.event_name == \'workflow_dispatch\' && inputs.confirm_autonomy_cycle == true\n    timeout-minutes: 10\n    env:\n      MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED: "true"\n      GITHUB_NATIVE_DIAGNOSTICS_ONLY: "false"\n'
        : "// fixture\n";
      writeFileSync(join(root, path), fixture + (path === ".github/workflows/intelligence-github-native.yml" ? "\nREPORTS_TOKEN: ${{ secrets.MEHRAN_REPORTS_GITHUB_TOKEN }}\n" : ""));
    }
    const mission = {
      id: "native-bounded-repair-test",
      mode: "bounded_app_repair",
      scope: { mode: "bounded_app_repair", allowed_actions: ["propose_code_patch"] },
      objective: "Repair an allowlisted application source file",
      base_sha: "b".repeat(40)
    };
    const outcome = executeGithubNativeMission({
      name: "native-bounded-repair-test.json",
      path: join(root, "queue", "native-bounded-repair-test.json"),
      mission
    }, { baseSha: "b".repeat(40) });
    assert.equal(outcome.success, false);
    assert.ok(outcome.failed_checks.includes("bounded_repair_executor"));
    assert.ok(outcome.checks.some(item =>
      item.name === "bounded_repair_executor" &&
      item.detail === "proposal_generation_and_isolated_pr_execution_not_implemented"
    ));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("GitHub-native routine checks stay independent when AI is enabled for complex analysis", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-github-native-policy-"));
  try {
    process.chdir(root);
    for (const path of [
      "worker.js",
      "wrangler.jsonc",
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/worker-smoke.test.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      ".github/workflows/intelligence-github-native.yml",
      ".github/workflows/mehran-intelligence-runner.yml",
      ".github/workflows/intelligence-error-watchdog.yml",
      ".github/workflows/intelligence-proposal-pr-runner.yml",
      "scripts/intelligence-self-improvement.mjs",
      "scripts/intelligence-routine-planner.mjs",
      "scripts/intelligence-ai-policy.mjs",
      "scripts/intelligence-ai-budget-policy.mjs",
      "scripts/intelligence-github-native-inbox-bridge.mjs",
      "scripts/intelligence-inbox-schema.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs",
      "scripts/intelligence-repair-routing.mjs",
      "scripts/intelligence-deterministic-repair.mjs",
      "scripts/intelligence-patch-apply.mjs",
      "scripts/intelligence-patch-policy.mjs"
    ]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      const fixture = path === "worker.js"
        ? 'const a = "/agent/v1/work-packages/scope-diagnostics"; const b = "/agent/v1/missions/plan"; const worker = { async scheduled(controller, env, ctx) { if (env.DB) await env.DB.prepare("SELECT 1").first(); } };\nasync function runIntelligenceAI(env, options) { await reserveSocialWorkersAIBudget(env); }\nasync function reserveSocialWorkersAIBudget(env) { return reserveGitHubWorkersAIBudget(env); }\nasync function releaseSocialWorkersAIBudget(env, reservation) { return releaseGitHubWorkersAIBudget(env, reservation); }\nasync function unrelatedInboxDiagnostics(env) { return env.DB.prepare("SELECT 1").first(); }\n'
        : path === "scripts/worker-smoke.test.mjs"
          ? '// import "./scripts/not-real.mjs";\n'
        : path === "scripts/intelligence-self-improvement.mjs"
          ? 'const a = "/agent/v1/work-packages/scope-diagnostics"; const b = "/agent/v1/missions/plan";\n'
        : path === "wrangler.jsonc"
        ? JSON.stringify({ d1_databases: [{ binding: "DB" }], vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" }, triggers: { crons: [] } })
        : path === "scripts/intelligence-github-native-repair-runner.mjs"
          ? 'const dockerArgs = ["--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "96", "--memory", "1536m", "--cpus", "2", "--mount", "dst=/workspace,readonly"]; const pathGuard = "isAllowedPatchPath startsWith(root + sep) lstatSync mission.base_sha !== baseSha"; const tests = "node --check worker.js && node --check scripts/example.mjs && node --test --test-reporter=tap"; const ai = "mission.ai_required === true || mission.scope?.ai_patch_allowed === true"; const transport = "generateGithubNativeAIProposal delete childEnv.MEHRAN_ORCHESTRATOR_TOKEN"; const test = run(DOCKER, dockerArgs, { timeout: 240000 }); const prUrl = createOrFindRepairPullRequest({ testsPassed: true }); const result = { d1_required: false, ai_required: true };\n'
        : path === ".github/workflows/mehran-intelligence-runner.yml"
          ? 'name: legacy runner\non:\n  workflow_dispatch:\nenv:\n  MEHRAN_AGENT_URL: https://example.workers.dev\n'
        : path === ".github/workflows/intelligence-error-watchdog.yml"
          ? 'name: watchdog fixture\non:\n  workflow_dispatch:\n'
        : path === ".github/workflows/intelligence-proposal-pr-runner.yml"
          ? 'name: proposal runner fixture\non:\n  workflow_dispatch:\n  workflow_run:\n    workflows: ["legacy"]\n    types: [completed]\n'
        : path === ".github/workflows/intelligence-github-native.yml"
          ? 'name: native fixture\non:\n  workflow_dispatch:\n    inputs:\n      confirm_autonomy_cycle:\n        required: true\n        type: boolean\n        default: false\npermissions:\n  contents: write\n  pull-requests: write\nconcurrency:\n  cancel-in-progress: false\njobs:\n  run:\n    if: github.ref == \'refs/heads/main\' && github.event_name == \'workflow_dispatch\' && inputs.confirm_autonomy_cycle == true\n    timeout-minutes: 10\n    env:\n      MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED: \"true\"\n      GITHUB_NATIVE_DIAGNOSTICS_ONLY: \"false\"\n'
        : path.startsWith(".github/workflows/")
          ? 'name: fixture\non:\n  workflow_dispatch:\npermissions:\n  contents: write\n  pull-requests: write\nconcurrency:\n  cancel-in-progress: false\njobs:\n  run:\n    timeout-minutes: 10\n'
            : "// fixture\n";
      writeFileSync(join(root, path), fixture + (path === ".github/workflows/intelligence-github-native.yml" ? "\nREPORTS_TOKEN: ${{ secrets.MEHRAN_REPORTS_GITHUB_TOKEN }}\n" : ""));
    }

    const observed = observeGithubNativeFindings();
    assert.deepEqual(observed.findings, []);
    assert.ok(observed.importScan.excludedTestFiles >= 1);
    assert.ok(observed.importChecks.every(item => item.source !== "scripts/worker-smoke.test.mjs"));
    assert.equal(observed.independence.automaticAiEnabledInConfig, true);
    assert.equal(observed.independence.aiRequiredForThisTick, false);
    assert.equal(observed.independence.d1RequiredForThisTick, false);
    assert.equal(observed.independence.scheduledWorkerQuotaRisk, false);
    assert.deepEqual(observed.independence.scheduledWorkerWorkflows, []);
    assert.equal(observed.workflowInventory.find(item => item.path === ".github/workflows/intelligence-github-native.yml")?.conditionalGithubNativeAiRepair, false);
    assert.equal(observed.independence.cloudflareD1BindingConfigured, true);
    assert.equal(observed.independence.legacyWorkerD1UseConfirmed, false);
    assert.equal(observed.independence.legacyWorkerScheduledD1DependencyPresent, true);
    assert.equal(observed.independence.legacyWorkerScheduledTriggerConfiguredInWrangler, false);
    assert.ok(observed.operationalRisks.some(item =>
      item.code === "legacy_worker_scheduled_handler_d1_dependency" &&
      item.triggerActivationUnknown === true &&
      item.confirmedD1Use === false
    ));
    assert.equal(observed.independence.workerCronD1UseConfirmed, false);
    assert.deepEqual(observed.independence.workerCronModes, []);
    assert.equal(observed.independence.complexAiBudgetUsesD1, false);
    assert.equal(observed.independence.aiBudgetStorage, "github_contents_api");
    assert.ok(!observed.operationalRisks.some(item => item.code === "complex_ai_budget_reservation_uses_d1"));
    assert.ok(!observed.operationalRisks.some(item => item.path === "wrangler.jsonc" && item.code === "cloudflare_worker_cron_d1_usage_confirmed"));
    assert.ok(observed.aiBudgetChecks.every(item => item.passed));
    assert.ok(observed.isolationChecks.every(item => item.passed));
    assert.ok(!observed.operationalRisks.some(item =>
      item.path === ".github/workflows/mehran-intelligence-runner.yml" && item.confirmedD1Use === true
    ));

    const mission = {
      id: "native-policy-test",
      objective: "Verify deterministic routine checks",
      base_sha: "a".repeat(40)
    };
    const outcome = executeGithubNativeMission({
      name: "native-policy-test.json",
      path: join(root, "queue", "native-policy-test.json"),
      mission
    }, { baseSha: "a".repeat(40) });
    assert.equal(outcome.success, false);
    assert.equal(outcome.d1_required, false);
    assert.equal(outcome.ai_required, false);
    assert.ok(outcome.failed_checks.includes("action_contract"));
    assert.ok(outcome.checks.some(item =>
      item.name === "action_contract" &&
      item.detail === "requested_actions_missing"
    ));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("Python relative-import diagnosis accepts namespace packages without __init__.py", () => {
  const files = new Set([
    "pkg/subpkg",
    "pkg/subpkg/module.py",
    "pkg/subpkg/helpers.py"
  ]);
  const checks = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "from . import module\nfrom .helpers import run",
    path => files.has(path)
  );
  assert.equal(checks.length, 2);
  assert.ok(checks.every(item => item.present === true), JSON.stringify(checks));
});


test("Python relative-import diagnosis ignores comments and string literals", () => {
  const files = new Set([
    "pkg/subpkg",
    "pkg/subpkg/module.py",
    "pkg/subpkg/helpers.py"
  ]);
  const checks = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "# from .ghost import missing\nmessage = \"from .fake import missing\"\nnotes = \"\"\"\nfrom .triple_fake import missing\n\"\"\"\nfrom . import module\nfrom .helpers import run",
    path => files.has(path)
  );
  assert.equal(checks.length, 2, JSON.stringify(checks));
  assert.ok(checks.every(item => item.present === true), JSON.stringify(checks));
});

test("Python relative-import diagnosis detects imports after a semicolon", () => {
  const files = new Set(["pkg/subpkg", "pkg/subpkg/available.py"]);
  const checks = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "value = 1; from . import available, missing",
    path => files.has(path)
  );
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: ".available", present: true },
    { target: ".missing", present: false }
  ]);
});

test("Python relative-import diagnosis checks every name in comma-separated imports", () => {
  const files = new Set([
    "pkg/subpkg",
    "pkg/subpkg/alpha.py"
  ]);
  const checks = inspectPythonRelativeImports(
    "pkg/subpkg/consumer.py",
    "from . import alpha, missing\nfrom . import (\n  alpha,\n  missing,\n)",
    path => files.has(path)
  );
  assert.deepEqual(checks.map(item => ({ target: item.target, present: item.present })), [
    { target: ".alpha", present: true },
    { target: ".missing", present: false },
    { target: ".alpha", present: true },
    { target: ".missing", present: false }
  ]);
});

test("GitHub-native diagnosis detects invalid syntax in critical source files", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-github-native-syntax-"));
  try {
    process.chdir(root);
    const files = [
      "worker.js",
      "scripts/diagnostic-invalid.py",
      "wrangler.jsonc",
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs",
      "scripts/intelligence-repair-routing.mjs",
      "scripts/intelligence-deterministic-repair.mjs",
      "scripts/intelligence-patch-apply.mjs",
      "scripts/intelligence-patch-policy.mjs",
      "scripts/intelligence-self-improvement.mjs",
      "scripts/intelligence-routine-planner.mjs",
      "scripts/intelligence-ai-policy.mjs",
      "scripts/intelligence-ai-budget-policy.mjs",
      "scripts/intelligence-github-native-inbox-bridge.mjs",
      "scripts/intelligence-inbox-schema.mjs",
      "index.html",
      ".github/workflows/intelligence-github-native.yml",
      ".github/workflows/mehran-intelligence-runner.yml"
    ];
    for (const path of files) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      const fixture = path === "index.html" ? "<script>const = ;</script><script type=\"module\">import './missing-inline-module.mjs';</script>"
        : path === "worker.js" ? "const = ;\n"
        : path.endsWith(".py") ? "def broken(:\n    pass\n"
        : path === "scripts/intelligence-github-native-tick.mjs" ? 'import "./missing-module.mjs";\nexport const ok = true;\n'
        : path === "wrangler.jsonc" ? "{}"
        : path.startsWith(".github/workflows/")
          ? 'name: fixture\non:\n  workflow_dispatch:\n    inputs:\n      confirm_autonomy_cycle:\n        required: true\n        type: boolean\n        default: false\npermissions:\n  contents: write\n  pull-requests: write\nconcurrency:\n  cancel-in-progress: false\njobs:\n  run:\n    if: github.ref == \'refs/heads/main\' && github.event_name == \'workflow_dispatch\' && inputs.confirm_autonomy_cycle == true\n    timeout-minutes: 10\n'
          : "// valid fixture\n";
      writeFileSync(join(root, path), fixture);
    }
    const observed = observeGithubNativeFindings();
    assert.ok(observed.syntaxChecks.length >= 14);
    assert.equal(observed.syntaxChecks.find(item => item.path === "worker.js").passed, false);
    assert.equal(observed.syntaxChecks.find(item => item.path === "scripts/diagnostic-invalid.py").passed, false);
    assert.equal(observed.findings.some(item =>
      item.code === "critical_source_syntax_invalid" && item.detail.startsWith("worker.js:")
    ), false);
    assert.equal(observed.findings.some(item =>
      item.code === "critical_source_syntax_invalid" && item.detail.startsWith("scripts/intelligence-github-native-tick.mjs:")
    ), false);
    assert.ok(observed.findings.some(item =>
      item.code === "embedded_html_script_syntax_invalid" && item.detail.startsWith("index.html#inline-script-1:")
    ));
    assert.equal(observed.findings.some(item =>
      item.code === "relative_import_target_missing" && item.detail.includes("missing-module.mjs") &&
      item.targetPath === "scripts/intelligence-github-native-tick.mjs"
    ), true);
    const inlineImportFinding = observed.findings.find(item =>
      item.code === "protected_relative_import_target_missing" &&
      item.detail.startsWith("index.html#inline-script-2 ->") &&
      item.detail.includes("missing-inline-module.mjs")
    );
    assert.ok(inlineImportFinding);
    assert.equal(inlineImportFinding.targetPath, undefined);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


const registerFullRepositoryScanTest = process.env.MEHRAN_SKIP_FULL_REPOSITORY_SCAN_TEST === "true" ? test.skip : test;

registerFullRepositoryScanTest("GitHub-native diagnosis resolves every relative import in the checked-in core", () => {
  const observed = observeGithubNativeFindings();
  const missing = observed.importChecks.filter(item => item.present !== true);
  assert.deepEqual(missing, []);
  assert.equal(observed.sourceScan.truncated, false);
  assert.equal(observed.sourceScan.filesDiscovered, observed.sourceScan.filesChecked);
  assert.equal(observed.embeddedScriptScan.scriptsDiscovered, observed.embeddedScriptScan.scriptsChecked);
  assert.ok(observed.embeddedScriptScan.htmlFilesChecked > 0);
  assert.ok(observed.embeddedScriptScan.scriptsDiscovered > 0);
  assert.equal(observed.securityAudit.summary.status, "passed");
  const inspectionDispatch = dispatchGithubNativeAction("inspect_repository", observed);
  assert.equal(inspectionDispatch.passed, true, JSON.stringify({
    sourceScan: observed.sourceScan,
    importScan: observed.importScan,
    importChecksCount: observed.importChecks.length,
    imports: observed.importChecks.filter(item => item.present !== true).slice(0, 10),
    syntaxFailures: observed.syntaxChecks.filter(item => item.passed !== true).slice(0, 10),
    dispatch: inspectionDispatch
  }));
  const qualityDispatch = dispatchGithubNativeAction("repository_quality_check", observed);
  assert.equal(qualityDispatch.passed, true, JSON.stringify({
    workflowChecks: observed.workflowChecks,
    isolationChecks: observed.isolationChecks,
    aiBudgetChecks: observed.aiBudgetChecks,
    queueMalformed: observed.queueIntegrity?.malformed,
    sourceScan: observed.sourceScan,
    importScan: observed.importScan,
    dispatch: qualityDispatch
  }));
  assert.equal(dispatchGithubNativeAction("source_security_audit", observed).passed, true);
  assert.ok(observed.syntaxChecks.every(item => item.passed === true));
  assert.ok(observed.workflowInventory.length > 0);
  assert.ok(observed.queueIntegrity && Array.isArray(observed.queueIntegrity.malformed));
});


test("GitHub-native diagnosis still flags an AI budget helper that directly uses D1", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-ai-budget-d1-diagnostic-"));
  try {
    process.chdir(root);
    writeFileSync("worker.js", [
      "async function runIntelligenceAI(env) { return reserveSocialWorkersAIBudget(env, 100, \"intelligence\"); }",
      "async function reserveSocialWorkersAIBudget(env) { return env.DB.prepare(\"SELECT 1\").first(); }"
    ].join("\n"));
    writeFileSync("wrangler.jsonc", JSON.stringify({ triggers: { crons: [] } }));
    const observed = observeGithubNativeFindings();
    assert.equal(observed.independence.complexAiBudgetUsesD1, true);
    assert.equal(observed.independence.aiBudgetStorage, "cloudflare_d1");
    assert.ok(observed.operationalRisks.some(item => item.code === "complex_ai_budget_reservation_uses_d1"));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Worker D1 inventory reports static references without opening a database", () => {
  const result = inspectWorkerD1Inventory(`
    async function loadMemory(env) {
      return env.DB.prepare("SELECT * FROM intelligence_memory_items WHERE id=?").first();
    }
    async function updateSocial(env) {
      return env.DB.batch([
        env.DB.prepare("UPDATE social_users SET bio=? WHERE id=?")
      ]);
    }
  `);
  assert.equal(result.prepareCalls, 2);
  assert.equal(result.batchCalls, 1);
  assert.equal(result.execCalls, 0);
  assert.deepEqual(result.intelligenceTables, ["intelligence_memory_items"]);
  assert.deepEqual(result.otherTables, ["social_users"]);
  assert.match(result.note, /Static source references only/);
  const noisy = inspectWorkerD1Inventory("// an action does not mean a SQL table; task and storage are prose\nconst note = \"a configured task is supplied\";\nDB.prepare(\"SELECT * FROM social_users\");");
  assert.deepEqual(noisy.otherTables, ["social_users"]);
});


test("scheduled Worker D1 detection separates source dependency from trigger activation", () => {
  const active = inspectWorkerScheduledD1Usage(`
    export default {
      async scheduled(controller, env, ctx) {
        await env.DB.prepare("SELECT 1").first();
      },
      async fetch(request, env) { return new Response("ok"); }
    };
  `);
  assert.deepEqual(active, {
    path: "worker.js", handlerPresent: true, referencesD1: true, schedulingDisabled: false,
    firstD1Line: 4, d1CallSites: [{ operation: "prepare", line: 4 }]
  });

  const clean = inspectWorkerScheduledD1Usage(`
    export default {
      async scheduled(controller, env, ctx) {
        return { success: true };
      },
      async fetch(request, env) { return new Response("ok"); }
    };
  `);
  assert.deepEqual(clean, {
    path: "worker.js", handlerPresent: true, referencesD1: false, schedulingDisabled: false,
    d1CallSites: []
  });

  const guarded = inspectWorkerScheduledD1Usage(`
    export default {
      async scheduled(controller, env, ctx) {
        if (env.MEHRAN_LEGACY_SCHEDULER_ENABLED !== "true") return;
        await env.DB.prepare("SELECT 1").first();
      },
      async fetch(request, env) { return new Response("ok"); }
    };
  `);
  assert.deepEqual(guarded, {
    path: "worker.js", handlerPresent: true, referencesD1: true, schedulingDisabled: true,
    guardLine: 4, firstD1Line: 5, d1CallSites: [{ operation: "prepare", line: 5 }]
  });

  assert.deepEqual(inspectWorkerScheduledD1Usage("export default { async fetch() {} };"), {
    path: "worker.js",
    handlerPresent: false,
    referencesD1: false,
    schedulingDisabled: false,
    d1CallSites: []
  });
});


test("GitHub-native action dispatch requires complete evidence for each capability", () => {
  const evidence = {
    scanCompleteness: { complete: true, readErrors: 0 },
    sourceScan: { filesDiscovered: 12, filesChecked: 12, truncated: false },
    syntaxChecks: [{ passed: true }, { passed: true }],
    importScan: { filesChecked: 10, importsChecked: 2 },
    importChecks: [{ present: true }, { present: true }],
    workflowChecks: [{ passed: true }],
    isolationChecks: [{ passed: true }],
    aiBudgetChecks: [{ passed: true }],
    queueIntegrity: { malformed: [] },
    securityAudit: {
      type: "source_security_audit",
      mode: "deterministic_read_only_static_audit",
      summary: { checks: 6, passed: 6, failed: 0, status: "passed" },
      checks: Array.from({ length: 6 }, () => ({ passed: true }))
    }
  };
  assert.equal(dispatchGithubNativeAction("inspect_repository", evidence).passed, true);
  assert.equal(dispatchGithubNativeAction("repository_quality_check", evidence).passed, true);
  assert.equal(dispatchGithubNativeAction("source_security_audit", evidence).passed, true);
  assert.equal(dispatchGithubNativeAction("run_repository_tests", {
    repositoryTests: { status: "passed", baseSha: "a".repeat(40), testsPassed: 4, testsFailed: 0, testTotal: 4 }
  }, { baseSha: "a".repeat(40) }).passed, true);
  assert.equal(dispatchGithubNativeAction("run_repository_tests", {
    repositoryTests: { status: "passed", baseSha: "b".repeat(40), testsPassed: 4, testsFailed: 0, testTotal: 4 }
  }, { baseSha: "a".repeat(40) }).passed, false);
  assert.equal(dispatchGithubNativeAction("run_repository_tests", {
    repositoryTests: { status: "passed", baseSha: "a".repeat(40), testsPassed: 0, testsFailed: 0, testTotal: 0 }
  }, { baseSha: "a".repeat(40) }).passed, false);
  assert.equal(dispatchGithubNativeAction("run_repository_tests", {
    repositoryTests: { status: "passed", baseSha: "a".repeat(40), testsPassed: 4, testsFailed: 1, testTotal: 5 }
  }, { baseSha: "a".repeat(40) }).passed, false);
  assert.equal(dispatchGithubNativeAction("run_repository_tests", {}, { baseSha: "a".repeat(40) }).passed, false);
  assert.equal(dispatchGithubNativeAction("unrecognized_action", evidence).passed, false);
});

test("GitHub-native action dispatch fails closed on truncated or incomplete evidence", () => {
  const incomplete = {
    sourceScan: { filesDiscovered: 12, filesChecked: 10, truncated: true },
    syntaxChecks: [{ passed: true }],
    importScan: { filesChecked: 8, importsChecked: 1 },
    importChecks: [{ present: false }]
  };
  assert.equal(dispatchGithubNativeAction("inspect_repository", incomplete).passed, false);
  assert.equal(dispatchGithubNativeAction("repository_quality_check", incomplete).passed, false);
  assert.equal(dispatchGithubNativeAction("source_security_audit", {}).passed, false);
});


test("preserves bounded same-commit test failure details for diagnosis", () => {
  const result = dispatchGithubNativeAction("run_repository_tests", {
    repositoryTests: {
      status: "failed", baseSha: "a".repeat(40),
      testsPassed: 2, testsFailed: 1, testTotal: 3,
      failureClass: "assertion", failedTests: ["rejects invalid mission state"],
      failedTestsTruncated: 0
    }
  }, { baseSha: "a".repeat(40) });
  assert.equal(result.passed, false);
  assert.equal(result.failure_class, "assertion");
  assert.deepEqual(result.failed_tests, ["rejects invalid mission state"]);
  assert.equal(result.failed_tests_truncated, 0);
  assert.equal(result.detail, "same_commit_repository_tests_failed");
});

test("GitHub-native workflow enables certified repair while retaining isolated certification gates", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-github-native.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:[\s\S]*confirm_autonomy_cycle:[\s\S]*type:\s*boolean[\s\S]*default:\s*false/);
  assert.match(workflow, /if:\s*github\.ref == 'refs\/heads\/main' && github.event_name == 'workflow_dispatch' && inputs\.confirm_autonomy_cycle == true/);
  assert.doesNotMatch(workflow, /^ {2}(?:schedule|push):/m);
  assert.match(workflow, /MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED:\s*"true"/);
  assert.match(workflow, /GITHUB_NATIVE_DIAGNOSTICS_ONLY:\s*"false"/);
  assert.match(workflow, /permissions:\s*\n\s+contents:\s*write\s+pull-requests:\s*write/);
  assert.match(workflow, /pull-requests:\s*write/);
  assert.doesNotMatch(workflow, /mehran-msh-auth\.mehran79mehran\.workers\.dev|MEHRAN_ORCHESTRATOR_TOKEN/);
  assert.doesNotMatch(workflow, /- "intelligence\/github-native\/\*\*"/);
  const inboxStep = workflow.match(/- name: Bridge private inbox → github-native queue \(no D1\)([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(inboxStep, "private inbox bridge must remain present");
  assert.match(inboxStep[1], /if:\s*env\.MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED == 'true' && env\.GITHUB_NATIVE_DIAGNOSTICS_ONLY != 'true'/);
  const certificationStep = workflow.match(/- name: Validate isolated repairer with controlled test fixtures([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(certificationStep, "isolated repairer certification must run separately");
  assert.match(certificationStep[1], /node --test scripts\/intelligence-github-native-repair-runner\.test\.mjs/);
  assert.match(certificationStep[1], /MEHRAN_REPAIR_CERTIFICATION_REAL_DOCKER:\s*"true"/,
    "repairer certification must exercise the real Docker CLI, never a mock");
  assert.match(certificationStep[1], /MEHRAN_REPAIR_DOCKER_IMAGE:\s*mehran-repair-runner:/,
    "repairer certification must use the image built by this workflow");
  const runnerStep = workflow.match(/- name: Execute one bounded repair and open a gated PR([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(runnerStep, "bounded repair workflow step must remain present");
  assert.match(runnerStep[1], /if:\s*env\.MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED == 'true' && env\.GITHUB_NATIVE_DIAGNOSTICS_ONLY != 'true'/);
  assert.doesNotMatch(workflow, /Persist queue.*state branch and PR/,
    "manual-confirmed autonomy workflow must not create or immediately merge queue-state PRs");
  assert.match(workflow, /Durable queue state is persisted by the separately gated bounded-repair workflow/);
  assert.match(workflow, /dedicated intelligence-state branch/);
  assert.doesNotMatch(runnerStep[1], /MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED:\s*"true"|--auto/);
  assert.doesNotMatch(runnerStep[1], /MEHRAN_AGENT_URL|MEHRAN_ORCHESTRATOR_TOKEN/);
});

test("bounded repair and test-authoring lanes do not block each other after a repair failure", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-github-native-bounded-repair.yml", import.meta.url), "utf8");
  assert.match(workflow, /id: restore_queue_state/);
  assert.match(workflow, /id: enqueue_self_evolution/);
  assert.match(workflow, /id: build_repair_image/);
  assert.match(workflow, /id: certify_lanes/);
  const testAuthoringStep = workflow.match(/- name: Execute one bounded test-authoring mission([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(testAuthoringStep, "test-authoring executor must remain a separate workflow step");
  assert.match(testAuthoringStep[1], /if: always\(\)/,
    "test-authoring must still run when the independent repair step fails");
  assert.match(testAuthoringStep[1], /steps\.checkout_main\.outcome == 'success'/);
  assert.match(testAuthoringStep[1], /steps\.restore_queue_state\.outcome == 'success'/);
  assert.match(testAuthoringStep[1], /steps\.enqueue_self_evolution\.outcome == 'success'/);
  assert.match(testAuthoringStep[1], /steps\.build_repair_image\.outcome == 'success'/);
  assert.match(testAuthoringStep[1], /steps\.certify_lanes\.outcome == 'success'/);
});


test("test-authoring executor is paused behind explicit manual confirmation", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-test-authoring-executor.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:[\s\S]*confirm_test_authoring:[\s\S]*type:\s*boolean[\s\S]*default:\s*false/);
  assert.match(workflow, /if:\s*github\.ref == 'refs\/heads\/main' && github\.event_name == 'workflow_dispatch' && inputs\.confirm_test_authoring == true/);
  assert.doesNotMatch(workflow, /^ {2}(?:workflow_run|pull_request|schedule|push):/m);
});


test("one-mission repair dispatch accepts the full 40-target diagnostic batch", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-github-native-repair-once.yml", import.meta.url), "utf8");
  assert.match(workflow, /targets\.length >= 1 && targets\.length <= 40/);
  assert.doesNotMatch(workflow, /targets\.length <= 4(?:\s|&|$)/);
  const runner = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(runner, /targetPaths\.length > 240/);
});
