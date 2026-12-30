import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueGithubNativeMission, enqueueRepositoryTestMission, claimNextGithubNativeMission, executeGithubNativeMission, buildGithubNativeSelfRepairMission, classifyGithubNativeFinding, listGithubNativeMissions, inspectGithubNativeQueueIntegrity, persistGithubNativeRootCauseReview, GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_COMPLETED_DIR } from "./intelligence-github-native-queue.mjs";
import { readdirSync } from "node:fs";
import { isBoundedGithubNativeRepairMission } from "./intelligence-github-native-repair-runner.mjs";

test("diagnostic queue claimant skips bounded repair missions", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-isolation-"));
  try {
    process.chdir(root);
    const bounded = {
      id: "bounded-repair-001", mode: "bounded_app_repair",
      scope: { allowed_actions: ["propose_code_patch"] }
    };
    const diagnostic = { id: "diagnostic-001", mode: "read_only_diagnostic", scope: { allowed_actions: ["inspect_repository"] } };
    enqueueGithubNativeMission(bounded);
    enqueueGithubNativeMission(diagnostic);
    const claimed = claimNextGithubNativeMission();
    assert.equal(claimed.mission.id, diagnostic.id);
    assert.equal(claimNextGithubNativeMission().mission.id, diagnostic.id);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("terminal mission records suppress a stale duplicate left in the queued directory", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-terminal-dedupe-"));
  try {
    process.chdir(root);
    mkdirSync(GITHUB_NATIVE_QUEUE_DIR, { recursive: true });
    mkdirSync(GITHUB_NATIVE_COMPLETED_DIR, { recursive: true });
    const name = "same-mission.json";
    writeFileSync(join(GITHUB_NATIVE_QUEUE_DIR, name), JSON.stringify({ id: "same", status: "queued" }));
    writeFileSync(join(GITHUB_NATIVE_COMPLETED_DIR, name), JSON.stringify({ id: "same", status: "completed" }));
    assert.equal(listGithubNativeMissions("queued").some(entry => entry.name === name), false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("diagnostic claimant leaves a repair-only queue untouched", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-repair-only-"));
  try {
    process.chdir(root);
    enqueueGithubNativeMission({
      id: "bounded-repair-only", mode: "auto_classify",
      scope: { allowed_actions: ["inspect_repository", "propose_code_patch"] }
    });
    assert.equal(claimNextGithubNativeMission(), null);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("diagnostic finding becomes a single-target deterministic repair mission", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40),
    findings: [{ severity: "medium", code: "standalone_debugger_statement", targetPath: "scripts/example.js", detail: "safe structured finding" }]
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, "scripts/example.js");
  assert.ok(result.mission.scope.allowed_actions.includes("propose_code_patch"));
  assert.equal(result.mission.d1_required, false);
  assert.equal(result.mission.ai_required, false);
});

test("verified AI findings create bounded quota-gated missions across application source directories", async () => {
  const baseSha = "b".repeat(40);
  const targetPath = "src/runtime/importer.mjs";
  const finding = {
    severity: "high", code: "relative_import_target_missing",
    targetPath, missingSpecifier: "../missing-module.mjs",
    detail: "one exact missing relative import"
  };
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: targetPath,
    finding_code: finding.code, digest: "c".repeat(64),
    targets: [{
      target_path: targetPath, finding_code: finding.code,
      source_sha256: "d".repeat(64)
    }]
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.d1_required, false);
});

test("repair mission retains exact missing HTML and CSS reference evidence", () => {
  const findings = [
    {
      severity: "high", code: "html_script_target_missing",
      targetPath: "index.html", referencedTargetPath: "assets/js/missing-entry.js",
      referenceSource: "./assets/js/missing-entry.js", referenceTag: "script",
      referenceAttribute: "src", referenceIndex: 2,
      detail: "index.html -> missing external script"
    }
  ];
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "e".repeat(40), findings
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.findings[0].referencedTargetPath, "assets/js/missing-entry.js");
  assert.equal(result.mission.findings[0].referenceSource, "./assets/js/missing-entry.js");
  assert.equal(result.mission.findings[0].referenceTag, "script");
  assert.equal(result.mission.findings[0].referenceAttribute, "src");
  assert.equal(result.mission.findings[0].referenceIndex, 2);
  assert.equal(result.mission.scope.patch_target_path, undefined);
  assert.equal(result.mission.ai_required, false);
});

test("mixed diagnostics select one explicitly repairable finding without widening the patch scope", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40),
    findings: [
      { severity: "high", code: "unknown_problem", targetPath: "worker.js", detail: "unsupported" },
      { severity: "medium", code: "standalone_debugger_statement", targetPath: "scripts/example.js", detail: "multiple findings" }
    ]
  });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, "scripts/example.js");
  assert.deepEqual(result.mission.scope.patch_target_paths, undefined);
  assert.equal(result.mission.scope.allowed_actions.includes("propose_code_patch"), true);
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
  assert.match(result.mission.objective, /debugger/);
});


test("standalone debugger scanner detects one statement including tab indentation", async () => {
  const { findStandaloneDebuggerStatements } = await import("./intelligence-github-native-tick.mjs");
  const sources = new Map([
    ["scripts/one.js", "\tdebugger;\nconst safe = true;"],
    ["scripts/inline.js", "function f() { debugger; }"],
    ["scripts/comment.js", "// debugger;"],
    ["scripts/multiple.js", "debugger;\n  debugger;"]
  ]);
  const findings = findStandaloneDebuggerStatements([...sources.keys()], path => sources.get(path));
  assert.deepEqual(findings, [{ targetPath: "scripts/one.js" }]);
});

test("trailing-whitespace scanner reports only one unambiguous line per allowlisted file", async () => {
  const { findSingleTrailingWhitespaceLines } = await import("./intelligence-github-native-tick.mjs");
  const sources = new Map([
    ["src/one.js", "const a = 1;  \nreturn a;\n"],
    ["src/multiple.js", "const a = 1;  \nconst b = 2;  \n"],
    ["src/clean.js", "const ok = true;\n"],
    [".github/workflows/blocked.js", "const blocked = true;  \n"]
  ]);
  const findings = findSingleTrailingWhitespaceLines([...sources.keys()], path => sources.get(path));
  assert.deepEqual(findings, [{ targetPath: "src/one.js" }]);
});

test("standalone debugger scanner ignores disallowed paths and unreadable files", async () => {
  const { findStandaloneDebuggerStatements } = await import("./intelligence-github-native-tick.mjs");
  const findings = findStandaloneDebuggerStatements(
    [".github/workflows/blocked.js", "scripts/missing.js"],
    path => {
      if (path === "scripts/missing.js") throw new Error("missing");
      return "debugger;";
    }
  );
  assert.deepEqual(findings, []);
});


test("diagnostic mission cannot complete until requested actions have real dispatchers", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-no-false-success-"));
  try {
    process.chdir(root);
    const mission = {
      id: "diagnostic-no-false-success",
      objective: "Run the repository inspection and security audit.",
      mode: "read_only_diagnostic",
      scope: { allowed_actions: ["inspect_repository", "source_security_audit"] }
    };
    enqueueGithubNativeMission(mission);
    const entry = claimNextGithubNativeMission();
    const result = executeGithubNativeMission(entry, { baseSha: "a".repeat(40) });
    assert.equal(result.success, false);
    assert.ok(result.failed_checks.includes("action_dispatch:inspect_repository"));
    assert.ok(result.failed_checks.includes("action_dispatch:source_security_audit"));
    assert.deepEqual(readdirSync("intelligence/github-native/completed"), []);
    assert.equal(readdirSync("intelligence/github-native/failed").length, 1);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("single safe JavaScript syntax and import findings become bounded AI repair missions", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const syntax = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40),
    findings: [{
      severity: "high", code: "critical_source_syntax_invalid",
      targetPath: "scripts/example.mjs", detail: "Unexpected token at line 12"
    }]
  });
  assert.equal(syntax.mission.mode, "bounded_app_repair");
  assert.equal(syntax.mission.scope.patch_target_path, "scripts/example.mjs");
  assert.equal(syntax.mission.scope.ai_patch_allowed, true);
  assert.equal(syntax.mission.ai_required, true);
  assert.equal(syntax.mission.d1_required, false);
  assert.equal(syntax.mission.scope.forbidden.includes("ai_inference"), false);
  assert.equal(syntax.mission.repairability.ai_assisted, 1);

  const missingImport = buildGithubNativeSelfRepairMission({
    baseSha: "b".repeat(40),
    findings: [{
      severity: "high", code: "relative_import_target_missing",
      targetPath: "scripts/example.mjs", missingSpecifier: "./missing-helper.mjs",
      detail: "scripts/example.mjs -> ./missing-helper.mjs"
    }]
  });
  assert.equal(missingImport.mission.mode, "bounded_app_repair");
  assert.equal(missingImport.mission.scope.patch_target_path, "scripts/example.mjs");
  assert.equal(missingImport.mission.scope.ai_patch_allowed, true);
  assert.equal(missingImport.mission.ai_required, true);
  assert.match(missingImport.mission.objective, /missing-helper\.mjs/);
});

test("complex repair findings remain manual-review without a configured GitHub-only AI provider", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  for (const targetPath of ["worker.js", "scripts/example.test.mjs"]) {
    const result = buildGithubNativeSelfRepairMission({
      baseSha: "a".repeat(40),
      findings: [{ severity: "high", code: "critical_source_syntax_invalid", targetPath, detail: "syntax failure" }]
    });
    assert.equal(result.mission.mode, "read_only_diagnostic");
    assert.equal(result.mission.ai_required, false);
    assert.equal(result.mission.scope.ai_patch_allowed, undefined);
  }
});


test("selected diagnostic core findings create a bounded quota-gated repair mission", () => {
  const targetPath = "scripts/intelligence-github-native-tick.mjs";
  const finding = {
    severity: "high", code: "critical_source_syntax_invalid",
    targetPath, detail: targetPath + ": invalid syntax"
  };
  const classification = classifyGithubNativeFinding(finding);
  assert.equal(classification.lane, "ai_assisted");
  assert.equal(classification.automated, true);
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "d".repeat(40), findings: [finding], runId: "diagnostic-core-repair"
  });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.d1_required, false);
  assert.equal(result.mission.scope.allowed_actions.includes("propose_code_patch"), true);
});

test("TypeScript and JSX syntax/import findings reach bounded AI repair while MTS/CTS remain review-only", () => {
  const repairable = [
    { severity: "high", code: "critical_source_syntax_invalid",
      targetPath: "src/components/App.tsx", detail: "src/components/App.tsx: parse error" },
    { severity: "high", code: "relative_import_target_missing",
      targetPath: "src/components/App.tsx", missingSpecifier: "./missing-runtime",
      detail: "src/components/App.tsx -> ./missing-runtime" },
    { severity: "high", code: "critical_source_syntax_invalid",
      targetPath: "src/widgets/Panel.jsx", detail: "src/widgets/Panel.jsx: parse error" }
  ];
  for (const [index, finding] of repairable.entries()) {
    const classification = classifyGithubNativeFinding(finding);
    assert.equal(classification.lane, "ai_assisted", finding.targetPath);
    assert.equal(classification.automated, true, finding.targetPath);
    const baseSha = String(index + 1).repeat(40);
    const diagnosticVerification = {
      status: "confirmed", base_sha: baseSha, target_path: finding.targetPath,
      finding_code: finding.code, digest: String(index + 4).repeat(64),
      targets: [{
        target_path: finding.targetPath, finding_code: finding.code,
        source_sha256: String(index + 7).repeat(64)
      }]
    };
    const result = buildGithubNativeSelfRepairMission({
      baseSha, findings: [finding], diagnosticVerification,
      runId: "typescript-repair-handoff-" + index
    });
    assert.equal(result.mission.mode, "bounded_app_repair", finding.targetPath);
    assert.equal(result.mission.scope.patch_target_path, finding.targetPath);
    assert.equal(result.mission.scope.ai_patch_allowed, true);
    assert.equal(result.mission.ai_required, true);
    assert.equal(result.mission.d1_required, false);
    assert.equal(isBoundedGithubNativeRepairMission(result.mission), true, finding.targetPath + ':' + finding.code);
  }

  for (const targetPath of ["src/components/App.test.mts", "src/components/App.cts", "src/components/App.mts"]) {
    const finding = {
      severity: "high", code: "critical_source_syntax_invalid",
      targetPath, detail: targetPath + ": parse error"
    };
    assert.equal(classifyGithubNativeFinding(finding).lane, "manual_review", targetPath);
    const result = buildGithubNativeSelfRepairMission({
      baseSha: "f".repeat(40), findings: [finding]
    });
    assert.equal(result.mission.mode, "read_only_diagnostic", targetPath);
    assert.equal(result.mission.scope.patch_target_path, undefined, targetPath);
    assert.equal(result.mission.ai_required, false, targetPath);
  }
});

test("every diagnostic finding has an explicit repairability lane", async () => {
  const { classifyGithubNativeFinding, summarizeGithubNativeRepairability } = await import("./intelligence-github-native-queue.mjs");
  const codes = [
    "embedded_html_script_syntax_invalid", "queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable", "queue_scan_limit_exceeded", "queue_json_corrupt",
    "queue_status_mismatch", "critical_path_missing", "css_asset_target_missing",
    "html_media_target_missing", "html_script_target_missing", "source_scan_limit_exceeded",
    "critical_source_syntax_invalid", "standalone_debugger_statement", "single_trailing_whitespace_line", "single_standalone_console_debug", "single_standalone_console_log", "single_standalone_console_info", "single_standalone_console_warn", "single_standalone_console_error", "relative_import_target_missing",
    "repository_json_invalid", "workflow_yaml_invalid", "wrangler_config_invalid",
    "high_frequency_worker_cron", "github_native_workflow_invalid", "repair_isolation_contract_broken",
    "ai_budget_policy_invalid", "repository_scan_incomplete", "custom_runtime_invariant_failed"
  ];
  const findings = codes.map(code => ({
    severity: "high", code,
    targetPath: ["critical_source_syntax_invalid", "relative_import_target_missing", "standalone_debugger_statement", "single_trailing_whitespace_line", "single_standalone_console_debug", "single_standalone_console_log", "single_standalone_console_info", "single_standalone_console_warn", "single_standalone_console_error", "custom_runtime_invariant_failed"].includes(code)
      ? "scripts/example.mjs" : "worker.js"
  }));
  const summary = summarizeGithubNativeRepairability(findings);
  assert.equal(summary.total, codes.length);
  assert.equal(summary.generic_ai_assisted, 1);
  assert.equal(summary.deterministic, 7);
  assert.equal(summary.ai_assisted, 2);
  assert.equal(summary.blocked, 15);
  assert.equal(summary.manual_review, 5);
  for (const finding of findings) {
    const classification = classifyGithubNativeFinding(finding);
    assert.ok(["deterministic", "ai_assisted", "generic_ai_assisted", "control_plane_recovery", "create_file", "manual_review", "blocked"].includes(classification.lane), finding.code);
    assert.equal(typeof classification.reason, "string");
  }
});

test("single standalone console.debug finding becomes a repair-runner-eligible deterministic no-AI mission", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const baseSha = "d".repeat(40);
  const targetPath = "src/example.js";
  const ruleId = "remove-standalone-console-debug-v1";
  const result = buildGithubNativeSelfRepairMission({
    baseSha,
    findings: [{ severity: "medium", code: "single_standalone_console_debug", targetPath, detail: "one simple debug call" }],
    diagnosticVerification: {
      status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: "single_standalone_console_debug", digest: "e".repeat(64),
      targets: [{ target_path: targetPath, finding_code: "single_standalone_console_debug",
        rule_id: ruleId, source_sha256: "f".repeat(64) }]
    }
  });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.scope.deterministic_rule_id, ruleId);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
  assert.ok(result.mission.objective.includes("console.debug"));
});
test("scanner only reports one simple standalone console.debug call", async () => {
  const { findSingleStandaloneConsoleDebugStatements } = await import("./intelligence-github-native-tick.mjs");
  const sources = new Map([
    ["src/one.js", 'function run() {\n  console.debug("trace");\n  return true;\n}\n'],
    ["src/multiple.js", 'console.debug("a");\nconsole.debug("b");\n'],
    ["src/complex.js", 'console.debug(format(value));\n'],
    [".github/workflows/blocked.js", 'console.debug("blocked");\n']
  ]);
  const findings = findSingleStandaloneConsoleDebugStatements([...sources.keys()], path => sources.get(path));
  assert.deepEqual(findings, [{ targetPath: "src/one.js" }]);
});

test("single trailing-whitespace finding becomes a deterministic no-AI repair mission", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "c".repeat(40),
    findings: [{ severity: "medium", code: "single_trailing_whitespace_line", targetPath: "src/example.js", detail: "one line" }]
  });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, "src/example.js");
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
  assert.match(result.mission.objective, /trailing whitespace/);
});

test("repairability classifier blocks deterministic repairs targeting test sources before queueing", async () => {
  const { classifyGithubNativeFinding, buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  for (const targetPath of [
    "scripts/example.test.mjs",
    "scripts/test-intelligence-production-rollout-workflow.mjs",
    "scripts/test_example.py",
    "scripts/tests/fixture.js"
  ]) {
    const finding = { severity: "medium", code: "single_standalone_console_log", targetPath, detail: "one confirmed console call" };
    const result = classifyGithubNativeFinding(finding);
    assert.equal(result.lane, "manual_review", targetPath);
    assert.equal(result.automated, false, targetPath);
    const mission = buildGithubNativeSelfRepairMission({ baseSha: "f".repeat(40), findings: [finding] });
    assert.equal(mission.mission.mode, "read_only_diagnostic", targetPath);
    assert.equal(mission.mission.scope.patch_target_path, undefined, targetPath);
    assert.equal(mission.mission.ai_required, false, targetPath);
  }
});


test("standalone console log/info/warn/error findings route to deterministic no-AI repair", async () => {
  const { buildGithubNativeSelfRepairMission, classifyGithubNativeFinding } = await import("./intelligence-github-native-queue.mjs");
  const methods = ["log", "info", "warn", "error"];
  for (const method of methods) {
    const code = "single_standalone_console_" + method;
    const finding = { severity: "medium", code, targetPath: "src/example.js", detail: "one simple console call" };
    assert.equal(classifyGithubNativeFinding(finding).lane, "deterministic");
    const result = buildGithubNativeSelfRepairMission({ baseSha: "e".repeat(40), findings: [finding] });
    assert.equal(result.mission.mode, "bounded_app_repair");
    assert.equal(result.mission.scope.patch_target_path, "src/example.js");
    assert.equal(result.mission.ai_required, false);
    assert.equal(result.mission.d1_required, false);
    assert.match(result.mission.objective, new RegExp("console\\." + method));
  }
});

test("console scanner detects exactly one simple standalone call per method and rejects ambiguous forms", async () => {
  const { findSingleStandaloneConsoleStatements } = await import("./intelligence-github-native-tick.mjs");
  const sources = new Map([
    ["src/log.js", 'console.log("one");\nconst ok = true;'],
    ["src/info.js", '  console.info("one")\n'],
    ["src/warn.js", 'console.warn("one");\n'],
    ["src/error.js", 'console.error("one");\n'],
    ["src/multiple.js", 'console.log("one");\nconsole.log("two");'],
    ["src/nested.js", 'console.log(format(value));'],
    ["src/inline.js", 'if (ok) console.log("inline");'],
    ["src/comment.js", '// console.log("comment");'],
    ["src/multiline.js", 'console.log(\n  "split"\n);'],
    [".github/workflows/blocked.js", 'console.log("blocked");']
  ]);
  const findings = findSingleStandaloneConsoleStatements([...sources.keys()], path => sources.get(path));
  assert.deepEqual(findings.map(({ targetPath, method, code }) => ({ targetPath, method, code })), [
    { targetPath: "src/log.js", method: "log", code: "single_standalone_console_log" },
    { targetPath: "src/info.js", method: "info", code: "single_standalone_console_info" },
    { targetPath: "src/warn.js", method: "warn", code: "single_standalone_console_warn" },
    { targetPath: "src/error.js", method: "error", code: "single_standalone_console_error" }
  ]);
});

test("missing HTML/CSS assets remain manual while verified inline-script syntax can enter repair", async () => {
  const { classifyGithubNativeFinding, buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const manualFindings = [
    { severity: "high", code: "css_asset_target_missing", targetPath: "assets/css/site.css", detail: "style.css -> ./missing.svg" },
    { severity: "high", code: "html_media_target_missing", targetPath: "pages/index.html", detail: "index.html -> img[src] ./missing.png" },
    { severity: "high", code: "html_script_target_missing", targetPath: "pages/index.html", detail: "index.html -> ./missing.js" }
  ];
  for (const finding of manualFindings) {
    const classification = classifyGithubNativeFinding(finding);
    assert.equal(classification.lane, "manual_review", finding.code);
    assert.equal(classification.automated, false, finding.code);
  }
  const missingAssetMission = buildGithubNativeSelfRepairMission({
    baseSha: "e".repeat(40), findings: [manualFindings[0]]
  });
  assert.equal(missingAssetMission.mission.mode, "read_only_diagnostic");
  assert.equal(missingAssetMission.mission.scope.patch_target_path, undefined);
  assert.equal(missingAssetMission.mission.ai_required, false);

  const targetPath = "pages/index.html";
  const finding = {
    severity: "high", code: "embedded_html_script_syntax_invalid",
    targetPath, inlineScriptIndex: 1, inlineScriptSha256: "b".repeat(64),
    scriptModule: false, detail: targetPath + "#inline-script-1"
  };
  assert.equal(classifyGithubNativeFinding(finding).lane, "ai_assisted");
  const diagnosticVerification = {
    status: "confirmed", base_sha: "f".repeat(40), target_path: targetPath,
    finding_code: finding.code, digest: "a".repeat(64),
    inline_script_index: 1, inline_script_sha256: "b".repeat(64),
    script_module: false,
    targets: [{ target_path: targetPath, finding_code: finding.code, source_sha256: "c".repeat(64) }]
  };
  const repairMission = buildGithubNativeSelfRepairMission({
    baseSha: "f".repeat(40), findings: [finding], diagnosticVerification
  });
  assert.equal(repairMission.mission.mode, "bounded_app_repair");
  assert.equal(repairMission.mission.ai_required, true);
  assert.equal(repairMission.mission.scope.patch_target_path, targetPath);
  assert.equal(repairMission.mission.diagnostic_verification.inline_script_index, 1);
  assert.equal(repairMission.mission.diagnostic_verification.script_module, false);
  assert.match(repairMission.mission.objective, /inline script number 1/);
  assert.match(repairMission.mission.objective, /classic JavaScript/);
  assert.match(repairMission.mission.objective, new RegExp("b".repeat(64)));
  assert.equal(repairMission.mission.d1_required, false);
});


test("multiple complex findings select one allowlisted AI target per repair run", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40),
    runId: "multi-finding-regression",
    findings: [
      { severity: "high", code: "critical_source_syntax_invalid", targetPath: "scripts/first.mjs", detail: "Unexpected token in first module" },
      { severity: "high", code: "relative_import_target_missing", targetPath: "scripts/second.mjs", missingSpecifier: "./helper.mjs", detail: "Unresolved import in second module" }
    ]
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, "scripts/first.mjs");
  assert.equal(result.mission.scope.patch_target_paths, undefined);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.d1_required, false);
  assert.equal(result.mission.scope.forbidden.includes("ai_inference"), false);
  assert.match(result.mission.objective, /first\.mjs/);
  assert.doesNotMatch(result.mission.objective, /second\.mjs/);
});

test("multi-finding repair selects one bounded target and prefers deterministic work over AI", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const baseSha = "b".repeat(40);
  const issue = targetPath => ({ severity: "high", code: "critical_source_syntax_invalid", targetPath, detail: "syntax issue" });
  const cases = [
    { findings: [issue("scripts/one.mjs"), issue("scripts/one.mjs")], target: "scripts/one.mjs", ai: true },
    { findings: [issue("scripts/one.mjs"), issue("scripts/intelligence-agent.mjs")], target: "scripts/one.mjs", ai: true },
    { findings: [issue("scripts/one.mjs"), { severity: "medium", code: "standalone_debugger_statement", targetPath: "scripts/two.mjs" }], target: "scripts/two.mjs", ai: false },
    { findings: [issue("scripts/one.mjs"), issue("scripts/two.mjs"), issue("scripts/three.mjs"), issue("scripts/four.mjs"), issue("scripts/five.mjs")], target: "scripts/one.mjs", ai: true }
  ];
  for (const item of cases) {
    const result = buildGithubNativeSelfRepairMission({ baseSha, findings: item.findings });
    assert.equal(result.mission.mode, "bounded_app_repair");
    assert.equal(result.mission.scope.patch_target_path, item.target);
    assert.equal(result.mission.scope.patch_target_paths, undefined);
    assert.equal(result.mission.ai_required, item.ai);
    assert.equal(result.mission.d1_required, false);
  }
});


test("allowlisted Python and JSON findings enter AI repair while protected targets remain manual review", () => {
  for (const finding of [
    { severity: "high", code: "critical_source_syntax_invalid", targetPath: "scripts/tool.py" },
    { severity: "high", code: "repository_json_invalid", targetPath: "scripts/settings.json" }
  ]) {
    const classification = classifyGithubNativeFinding(finding);
    assert.equal(classification.lane, "ai_assisted");
    assert.equal(classification.automated, true);
  }
  for (const finding of [
    { severity: "high", code: "critical_source_syntax_invalid", targetPath: "scripts/quality-check.py" },
    { severity: "high", code: "repository_json_invalid", targetPath: "scripts/secrets.json" }
  ]) assert.equal(classifyGithubNativeFinding(finding).lane, "manual_review");
});


test("single allowlisted JSON syntax failure becomes quota-gated AI repair", () => {
  const baseSha = "c".repeat(40);
  const json = buildGithubNativeSelfRepairMission({
    baseSha, findings: [{ severity: "high", code: "repository_json_invalid", targetPath: "scripts/settings.json", detail: "unexpected token" }]
  });
  assert.equal(json.mission.mode, "bounded_app_repair");
  assert.equal(json.mission.scope.ai_patch_allowed, true);
  assert.equal(json.mission.ai_required, true);
  assert.equal(json.mission.d1_required, false);
  assert.match(json.mission.objective, /settings\.json/);
});


test("allowlisted Python relative-import findings enter the quota-gated AI lane", () => {
  const baseSha = "d".repeat(40);
  const finding = {
    severity: "high",
    code: "python_relative_import_target_missing",
    targetPath: "scripts/tool.py",
    missingSpecifier: ".helpers",
    detail: "scripts/tool.py -> .helpers"
  };
  const classification = classifyGithubNativeFinding(finding);
  assert.equal(classification.lane, "ai_assisted");
  assert.equal(classification.automated, true);
  const result = buildGithubNativeSelfRepairMission({ baseSha, findings: [finding] });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, "scripts/tool.py");
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.match(result.mission.objective, /python_relative_import_target_missing/);
  assert.match(result.mission.objective, /\.helpers/);

  const protectedFinding = {
    ...finding,
    code: "protected_python_relative_import_target_missing",
    targetPath: undefined
  };
  assert.equal(classifyGithubNativeFinding(protectedFinding).lane, "manual_review");
  const protectedMission = buildGithubNativeSelfRepairMission({ baseSha, findings: [protectedFinding] });
  assert.equal(protectedMission.mission.mode, "read_only_diagnostic");
  assert.equal(protectedMission.mission.scope.patch_target_path, undefined);
});


test("GitHub-native mission builder uses only the target allowlist and contains no Worker client", () => {
  const source = readFileSync(new URL("./intelligence-github-native-queue.mjs", import.meta.url), "utf8");
  assert.match(source, /isAllowedAIPatchTarget/);
  assert.doesNotMatch(source, /cloudflare_workers_ai|workers_ai|fetchGithubNativeAiPatchProposal|ai_patch_provider/i);
});

test("same-code deterministic findings in two to four distinct files become one bounded batch mission", async () => {
  const baseSha = "e".repeat(40);
  const findings = ["scripts/one.mjs", "scripts/two.mjs", "scripts/three.mjs"].map(targetPath => ({
    severity: "high", code: "standalone_debugger_statement", targetPath
  }));
  const result = buildGithubNativeSelfRepairMission({ baseSha, findings });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.deepEqual(result.mission.scope.patch_target_paths, findings.map(item => item.targetPath).sort());
  assert.equal(result.mission.scope.deterministic_rule_id, "remove-standalone-debugger-v1");
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
});
test("canonicalizes batch target evidence to the exact patch target order", () => {
  const baseSha = "e".repeat(40);
  const findings = [
    { severity: "medium", code: "standalone_debugger_statement", targetPath: "scripts/a-last.mjs" },
    { severity: "medium", code: "standalone_debugger_statement", targetPath: "scripts/Z-first.mjs" }
  ];
  const verification = {
    status: "confirmed", base_sha: baseSha,
    target_path: "scripts/a-last.mjs",
    finding_code: "standalone_debugger_statement",
    digest: "d".repeat(64),
    targets: [
      { target_path: "scripts/a-last.mjs", finding_code: "standalone_debugger_statement",
        rule_id: "remove-standalone-debugger-v1", source_sha256: "f".repeat(64) },
      { target_path: "scripts/Z-first.mjs", finding_code: "standalone_debugger_statement",
        rule_id: "remove-standalone-debugger-v1", source_sha256: "a".repeat(64) }
    ]
  };
  const result = buildGithubNativeSelfRepairMission({ baseSha, findings, diagnosticVerification: verification });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
  assert.deepEqual(result.mission.scope.patch_target_paths, ["scripts/Z-first.mjs", "scripts/a-last.mjs"]);
  assert.deepEqual(
    result.mission.diagnostic_verification.targets.map(target => target.target_path),
    result.mission.scope.patch_target_paths
  );
  assert.deepEqual(
    result.mission.diagnostic_verification.targets.map(target => target.source_sha256),
    ["a".repeat(64), "f".repeat(64)]
  );
});

test("mixed deterministic findings and duplicate targets select one bounded target, never a batch", () => {
  const baseSha = "f".repeat(40);
  const mixed = buildGithubNativeSelfRepairMission({ baseSha, findings: [
    { severity: "high", code: "standalone_debugger_statement", targetPath: "scripts/one.mjs" },
    { severity: "high", code: "single_trailing_whitespace_line", targetPath: "scripts/two.mjs" }
  ] });
  assert.equal(mixed.mission.mode, "bounded_app_repair");
  assert.equal(mixed.mission.scope.patch_target_path, "scripts/one.mjs");
  assert.equal(mixed.mission.scope.patch_target_paths, undefined);
  assert.equal(mixed.mission.ai_required, false);
  assert.equal(mixed.mission.d1_required, false);
  const duplicate = buildGithubNativeSelfRepairMission({ baseSha, findings: [
    { severity: "high", code: "standalone_debugger_statement", targetPath: "scripts/one.mjs" },
    { severity: "high", code: "standalone_debugger_statement", targetPath: "scripts/one.mjs" }
  ] });
  assert.equal(duplicate.mission.mode, "bounded_app_repair");
  assert.equal(duplicate.mission.scope.patch_target_path, "scripts/one.mjs");
  assert.equal(duplicate.mission.scope.patch_target_paths, undefined);
  assert.equal(duplicate.mission.ai_required, false);
  assert.equal(duplicate.mission.d1_required, false);
});


test("tick does not enqueue a duplicate repair while a previous repair PR awaits merge", async () => {
  const { runGithubNativeIntelligenceTick } = await import("./intelligence-github-native-tick.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-awaiting-merge-dedupe-"));
  try {
    process.chdir(root);
    const awaiting = join("intelligence", "github-native", "awaiting_merge");
    mkdirSync(awaiting, { recursive: true });
    writeFileSync(join(awaiting, "pending-repair.json"), JSON.stringify({
      id: "pending-repair",
      base_sha: "a".repeat(40),
      mode: "bounded_app_repair",
      status: "awaiting_merge",
      outcome: { pr_number: 123, pr_url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/123" }
    }));
    const result = runGithubNativeIntelligenceTick({
      baseSha: "a".repeat(40),
      runId: "dedupe-test",
      observeFindings: () => ({
        findings: [{
          severity: "medium",
          code: "standalone_debugger_statement",
          targetPath: "scripts/example.js",
          detail: "same finding while the previous PR remains open"
        }],
        operationalRisks: [],
        independence: {},
        inventory: {}
      })
    });
    assert.equal(result.selfRepair.skipped, true);
    assert.equal(result.selfRepair.reason, "repair_pr_awaiting_merge");
    assert.equal(result.selfRepair.awaitingMerge, 1);
    assert.equal(result.queue.queued, 0);
    assert.equal(result.queue.awaiting_merge, 1);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("recent mission findings preserve and classify their concrete failure code without enabling automatic repair", () => {
  const finding = {
    severity: "medium",
    code: "recent_github_native_mission_failure",
    failureCode: "isolated_test_authoring_failed",
    detail: "bounded test-authoring failure"
  };
  const classification = classifyGithubNativeFinding(finding);
  assert.equal(classification.code, "isolated_test_authoring_failed");
  assert.equal(classification.lane, "manual_review");
  assert.equal(classification.automated, false);

  const result = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40),
    findings: [finding]
  });
  assert.equal(result.mission.mode, "read_only_diagnostic");
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
  assert.equal(result.mission.findings[0].code, "recent_github_native_mission_failure");
  assert.equal(result.mission.findings[0].failureCode, "isolated_test_authoring_failed");
  assert.equal(result.mission.findings[0].repairability.code, "isolated_test_authoring_failed");
});


test("confirmed missing-script evidence is preserved intact in the queued mission", () => {
  const targetPath = "index.html";
  const verification = {
    status: "confirmed",
    base_sha: "f".repeat(40),
    target_path: targetPath,
    finding_code: "html_script_target_missing",
    digest: "a".repeat(64),
    referenced_target_path: "assets/js/missing-entry.js",
    reference_source: "./assets/js/missing-entry.js",
    reference_tag: "script",
    reference_attribute: "src",
    reference_index: 2,
    owner_sha256: "b".repeat(64)
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha: verification.base_sha,
    findings: [{
      severity: "high",
      code: "html_script_target_missing",
      targetPath,
      referencedTargetPath: verification.referenced_target_path,
      referenceSource: verification.reference_source,
      referenceTag: verification.reference_tag,
      referenceAttribute: verification.reference_attribute,
      referenceIndex: verification.reference_index
    }],
    diagnosticVerification: verification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.diagnostic_verification.referenced_target_path, verification.referenced_target_path);
  assert.equal(result.mission.diagnostic_verification.reference_source, verification.reference_source);
  assert.equal(result.mission.diagnostic_verification.reference_tag, "script");
  assert.equal(result.mission.diagnostic_verification.reference_attribute, "src");
  assert.equal(result.mission.diagnostic_verification.reference_index, 2);
  assert.equal(result.mission.diagnostic_verification.owner_sha256, "b".repeat(64));
});


test("confirmed missing local script becomes an AI-quota-gated create-file mission", async () => {
  const baseSha = "9".repeat(40);
  const targetPath = "assets/js/missing-entry.js";
  const finding = {
    severity: "high",
    code: "html_script_target_missing",
    targetPath: "index.html",
    referencedTargetPath: targetPath,
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 3,
    detail: "confirmed missing local script"
  };
  const verification = {
    status: "confirmed",
    base_sha: baseSha,
    target_path: "index.html",
    finding_code: finding.code,
    digest: "a".repeat(64),
    referenced_target_path: targetPath,
    reference_source: finding.referenceSource,
    reference_tag: "script",
    reference_attribute: "src",
    reference_index: finding.referenceIndex,
    owner_sha256: "b".repeat(64)
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(classifyGithubNativeFinding(finding).lane, "create_file");
  assert.equal(result.skipped, false);
  assert.equal(result.mission.scope.operation, "create_file");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.deepEqual(result.mission.scope.inspect_paths, ["index.html", targetPath]);
  assert.deepEqual(result.mission.scope.create_file_evidence, {
    owner_path: "index.html",
    owner_sha256: verification.owner_sha256,
    reference_source: finding.referenceSource,
    reference_tag: "script",
    reference_attribute: "src",
    reference_index: finding.referenceIndex
  });
});

test("confirmed missing local script produces a runner-eligible create-file mission", async () => {
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "a".repeat(40);
  const finding = {
    severity: "high", code: "html_script_target_missing",
    targetPath: "index.html", referencedTargetPath: "assets/js/missing-entry.js",
    referenceSource: "./assets/js/missing-entry.js", referenceTag: "script",
    referenceAttribute: "src", referenceIndex: 2,
    detail: "confirmed local script reference"
  };
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: finding.targetPath,
    finding_code: finding.code, digest: "b".repeat(64),
    referenced_target_path: finding.referencedTargetPath,
    reference_source: finding.referenceSource, reference_tag: "script",
    reference_attribute: "src", reference_index: finding.referenceIndex,
    owner_sha256: "c".repeat(64)
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.operation, "create_file");
  assert.equal(result.mission.scope.patch_target_path, finding.referencedTargetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
  assert.equal(classifyGithubNativeFinding({ ...finding, targetPath: ".github/workflows/unsafe.html" }).lane, "manual_review");

  const stale = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding],
    diagnosticVerification: { ...verification, base_sha: "d".repeat(40) }
  });
  assert.equal(stale.mission.mode, "read_only_diagnostic");
  assert.equal(stale.mission.scope.operation, undefined);
  assert.equal(isBoundedGithubNativeRepairMission(stale.mission), false);

  const malformedDigest = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding],
    diagnosticVerification: { ...verification, digest: "not-a-digest" }
  });
  assert.equal(malformedDigest.mission.mode, "read_only_diagnostic");
  assert.equal(isBoundedGithubNativeRepairMission(malformedDigest.mission), false);
});


test("durable mission inventory rejects symlinked directories and mission files", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-symlink-"));
  try {
    process.chdir(root);
    mkdirSync("intelligence", { recursive: true });
    mkdirSync("outside", { recursive: true });
    writeFileSync("outside/mission.json", JSON.stringify({ id: "outside", status: "queued" }));
    // Symlinked queue directories must be rejected before any mission read.\n    symlinkSync(join(root, "outside"), join(root, "intelligence", "github-native"));\n    assert.throws(() => listGithubNativeMissions(), /queue_directory_symlink/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("confirmed inline HTML CSS @import becomes a runner-eligible create-file mission", async () => {
  const { classifyGithubNativeFinding, buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "8".repeat(40);
  const finding = {
    severity: "high", code: "css_asset_target_missing",
    targetPath: "pages/home.html",
    referencedTargetPath: "pages/theme.css",
    referenceSource: "./theme.css", referenceKind: "import",
    referenceIndex: 1, inlineStyleIndex: 2,
    detail: "confirmed missing local CSS import in inline style block 2"
  };
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: finding.targetPath,
    finding_code: finding.code, digest: "a".repeat(64),
    referenced_target_path: finding.referencedTargetPath,
    reference_source: finding.referenceSource, reference_kind: "import",
    reference_index: finding.referenceIndex, inline_style_index: 2,
    owner_sha256: "b".repeat(64)
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(classifyGithubNativeFinding(finding).lane, "create_file");
  assert.equal(result.skipped, false);
  assert.equal(result.mission.scope.operation, "create_file");
  assert.equal(result.mission.scope.patch_target_path, finding.referencedTargetPath);
  assert.equal(result.mission.scope.create_file_evidence.owner_path, finding.targetPath);
  assert.equal(result.mission.scope.create_file_evidence.inline_style_index, 2);
  assert.equal(result.mission.diagnostic_verification.inline_style_index, 2);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
});

test("confirmed local CSS @import becomes a runner-eligible create-file mission", async () => {
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const baseSha = "7".repeat(40);
  const finding = {
    severity: "high", code: "css_asset_target_missing",
    targetPath: "assets/css/main.css",
    referencedTargetPath: "assets/css/theme.css",
    referenceSource: "./theme.css", referenceKind: "import",
    referenceIndex: 2, inlineStyleIndex: null,
    detail: "confirmed missing local CSS import"
  };
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: finding.targetPath,
    finding_code: finding.code, digest: "c".repeat(64),
    referenced_target_path: finding.referencedTargetPath,
    reference_source: finding.referenceSource, reference_kind: "import",
    reference_index: finding.referenceIndex, owner_sha256: "d".repeat(64)
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(classifyGithubNativeFinding(finding).lane, "create_file");
  assert.equal(result.skipped, false);
  assert.equal(result.mission.scope.operation, "create_file");
  assert.equal(result.mission.scope.patch_target_path, finding.referencedTargetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.scope.create_file_evidence.reference_kind, "import");
  assert.equal(result.mission.scope.create_file_evidence.reference_tag, "css");
  assert.equal(result.mission.scope.create_file_evidence.reference_attribute, "import");
  assert.equal(result.mission.findings[0].referenceKind, "import");
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
  assert.equal(isBoundedGithubNativeRepairMission({
    ...result.mission,
    findings: result.mission.findings.map(item => ({ ...item, referenceKind: "url" }))
  }), false);
  assert.equal(classifyGithubNativeFinding({
    ...finding, referenceKind: "url", referenceSource: "./image.png",
    referencedTargetPath: "assets/css/image.png"
  }).lane, "manual_review");
});


test("selected repair finding remains in mission evidence when it appears after the first five findings", () => {
  const baseSha = "a".repeat(40);
  const earlier = Array.from({ length: 5 }, (_, index) => ({
    severity: "high", code: "critical_source_syntax_invalid",
    targetPath: "worker.js", detail: "protected target requires manual review " + index
  }));
  const selected = {
    severity: "high", code: "repository_json_invalid",
    targetPath: "scripts/settings.json", detail: "invalid JSON syntax"
  };
  const sourceSha = "b".repeat(64);
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: selected.targetPath,
    finding_code: selected.code, digest: "c".repeat(64),
    targets: [{ target_path: selected.targetPath, finding_code: selected.code, source_sha256: sourceSha }]
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [...earlier, selected], diagnosticVerification: verification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, selected.targetPath);
  assert.equal(result.mission.findings.some(item => item.code === selected.code && item.targetPath === selected.targetPath), true);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
});

test("same-code deterministic findings in a 240-file batch are retained without truncation", () => {
  const baseSha = "e".repeat(40);
  const findings = Array.from({ length: 240 }, (_, index) => ({
    severity: "medium", code: "standalone_debugger_statement",
    targetPath: "scripts/batch-" + String(index).padStart(3, "0") + ".mjs"
  }));
  const result = buildGithubNativeSelfRepairMission({ baseSha, findings });
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_paths.length, 240);
  assert.equal(result.mission.findings.length, 240);
  assert.equal(result.mission.ai_required, false);
  assert.equal(result.mission.d1_required, false);
});



test("critical-severity findings are retained when building verified repair missions", () => {
  const baseSha = "9".repeat(40);
  const finding = {
    severity: "critical", code: "custom_critical_invariant_failed",
    targetPath: "scripts/example.mjs",
    detail: "A critical repository invariant failed."
  };
  const verification = {
    status: "confirmed", base_sha: baseSha,
    target_path: finding.targetPath, finding_code: finding.code,
    verification_method: "same_sha_source_identity",
    digest: "8".repeat(64),
    targets: [{ target_path: finding.targetPath, finding_code: finding.code,
      source_sha256: "7".repeat(64) }]
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification: verification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, finding.targetPath);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.findings[0].severity, "high");
  assert.equal(result.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
});

test("unknown path-scoped findings enter the quota-gated generic repair lane", async () => {
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const finding = {
    severity: "high", code: "custom_runtime_invariant_failed",
    targetPath: "scripts/example.mjs",
    detail: "A repository-specific invariant failed."
  };
  const classification = classifyGithubNativeFinding(finding);
  assert.equal(classification.lane, "generic_ai_assisted");
  assert.equal(classification.automated, true);
  const result = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40), findings: [finding],
    diagnosticVerification: {
      status: "confirmed", base_sha: "a".repeat(40),
      target_path: finding.targetPath, finding_code: finding.code,
      verification_method: "same_sha_source_identity",
      digest: "b".repeat(64),
      targets: [{ target_path: finding.targetPath, finding_code: finding.code,
        source_sha256: "c".repeat(64) }]
    }
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_target_path, finding.targetPath);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.match(result.mission.objective, /custom_runtime_invariant_failed/);
  assert.equal(result.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
  const lowFinding = { ...finding, severity: "low", code: "custom_low_severity_issue" };
  assert.equal(classifyGithubNativeFinding(lowFinding).lane, "generic_ai_assisted");
  const lowMission = buildGithubNativeSelfRepairMission({
    baseSha: "a".repeat(40), findings: [lowFinding],
    diagnosticVerification: {
      status: "confirmed", base_sha: "a".repeat(40),
      target_path: lowFinding.targetPath, finding_code: lowFinding.code,
      verification_method: "same_sha_source_identity", digest: "d".repeat(64),
      targets: [{ target_path: lowFinding.targetPath, finding_code: lowFinding.code, source_sha256: "e".repeat(64) }]
    }
  });
  assert.equal(lowMission.mission.mode, "bounded_app_repair");
  assert.equal(lowMission.mission.ai_required, true);
  assert.equal(isBoundedGithubNativeRepairMission(lowMission.mission), true);
  assert.equal(classifyGithubNativeFinding({
    ...finding, targetPath: "worker.js"
  }).lane, "manual_review");
  assert.equal(classifyGithubNativeFinding({
    ...finding, code: "queue_json_corrupt"
  }).lane, "blocked");
});


test("confirmed same-SHA findings in the exact recovery allowlist become one-file recovery missions", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const finding = {
    severity: "high",
    code: "unknown_control_plane_regression",
    targetPath,
    detail: "A confirmed control-plane regression"
  };
  const diagnosticVerification = {
    status: "confirmed",
    verification_method: "same_sha_source_identity",
    base_sha: baseSha,
    target_path: targetPath,
    finding_code: finding.code,
    digest: "b".repeat(64),
    targets: [{
      target_path: targetPath,
      finding_code: finding.code,
      source_sha256: "c".repeat(64)
    }]
  };
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification
  });
  assert.equal(classifyGithubNativeFinding(finding).lane, "manual_review");
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_lane, "control_plane_recovery");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.scope.patch_target_paths, undefined);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.d1_required, false);
  assert.equal(result.mission.repairability.control_plane_recovery, 1);
});

test("control-plane recovery missions fail closed without exact same-SHA evidence", () => {
  const baseSha = "d".repeat(40);
  const targetPath = "scripts/intelligence-github-native-repair-runner.mjs";
  const finding = {
    severity: "critical", code: "unknown_runner_regression", targetPath,
    detail: "A candidate recovery finding"
  };
  const valid = {
    status: "confirmed", verification_method: "same_sha_source_identity",
    base_sha: baseSha, target_path: targetPath, finding_code: finding.code,
    digest: "e".repeat(64),
    targets: [{ target_path: targetPath, finding_code: finding.code, source_sha256: "f".repeat(64) }]
  };
  for (const diagnosticVerification of [
    null,
    { ...valid, base_sha: "a".repeat(40) },
    { ...valid, target_path: "scripts/intelligence-github-native-queue.mjs" },
    { ...valid, digest: "invalid" },
    { ...valid, targets: [{ ...valid.targets[0], source_sha256: "" }] },
    { ...valid, targets: [valid.targets[0], { ...valid.targets[0], target_path: "scripts/intelligence-github-native-repair-runner.mjs" }] }
  ]) {
    const result = buildGithubNativeSelfRepairMission({
      baseSha, findings: [finding], diagnosticVerification
    });
    assert.equal(result.mission.mode, "read_only_diagnostic");
    assert.equal(result.mission.scope.patch_lane, undefined);
    assert.equal(result.mission.ai_required, false);
  }
});


test("same-SHA verified scanner-limit findings in recovery targets are not blocked by the legacy classifier", () => {
  const baseSha = "b".repeat(40);
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const finding = {
    severity: "high",
    code: "recent_github_native_mission_failure",
    failureCode: "queue_scan_limit_exceeded",
    targetPath,
    detail: "The source scanner stopped before all repair candidates were examined."
  };
  const diagnosticVerification = {
    status: "confirmed",
    verification_method: "same_sha_source_identity",
    base_sha: baseSha,
    target_path: targetPath,
    finding_code: finding.failureCode,
    digest: "c".repeat(64),
    targets: [{ target_path: targetPath, finding_code: finding.failureCode, source_sha256: "d".repeat(64) }]
  };
  const classification = classifyGithubNativeFinding(finding, { baseSha, diagnosticVerification });
  assert.equal(classification.lane, "control_plane_recovery");
  assert.equal(classification.automated, true);
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings: [finding], diagnosticVerification
  });
  assert.equal(result.skipped, false);
  assert.equal(result.mission.mode, "bounded_app_repair");
  assert.equal(result.mission.scope.patch_lane, "control_plane_recovery");
  assert.equal(result.mission.scope.patch_target_path, targetPath);
  assert.equal(result.mission.ai_required, true);
  assert.match(result.mission.objective, /queue_scan_limit_exceeded/);
});


test("enqueues one full repository test mission per immutable SHA and prioritizes it", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repository-test-mission-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const first = enqueueRepositoryTestMission({ baseSha });
    assert.equal(first.created, true);
    assert.equal(first.status, "queued");
    const duplicate = enqueueRepositoryTestMission({ baseSha });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.missionId, first.missionId);
    enqueueGithubNativeMission({
      id: "ordinary-diagnostic", mode: "read_only_diagnostic",
      scope: { allowed_actions: ["inspect_repository"] }
    });
    const claimed = claimNextGithubNativeMission();
    assert.equal(claimed.mission.id, first.missionId);
    assert.deepEqual(claimed.mission.scope.allowed_actions, ["run_repository_tests"]);
    const nextSha = "b".repeat(40);
    assert.equal(enqueueRepositoryTestMission({ baseSha: nextSha }).created, true);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("combines verified same-code generic findings into one multi-file AI repair mission", async () => {
  const { isBoundedGithubNativeRepairMission } = await import("./intelligence-github-native-repair-runner.mjs");
  const { MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE } = await import("./intelligence-github-native-task-queue.mjs");
  const baseSha = "a".repeat(40);
  const code = "custom_runtime_invariant_failed";
  const targetPaths = Array.from({ length: MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE }, (_, index) =>
    "scripts/generic-" + String(index).padStart(3, "0") + ".mjs");
  const findings = targetPaths.map(targetPath => ({
    severity: "high", code, targetPath, detail: "The same custom invariant failed."
  }));
  const targets = targetPaths.map((target_path, index) => ({
    target_path, finding_code: code, source_sha256: String(index + 1).padStart(64, "0")
  }));
  const result = buildGithubNativeSelfRepairMission({
    baseSha, findings,
    diagnosticVerification: {
      status: "confirmed", verification_method: "same_sha_source_identity",
      base_sha: baseSha, target_path: targetPaths[0], finding_code: code,
      digest: "b".repeat(64), targets
    }
  });
  assert.equal(result.skipped, false);
  assert.deepEqual(result.mission.scope.patch_target_paths, targetPaths);
  assert.equal(result.mission.scope.ai_patch_allowed, true);
  assert.equal(result.mission.ai_required, true);
  assert.equal(result.mission.findings.filter(item => item.code === code).length, MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE);
  assert.equal(isBoundedGithubNativeRepairMission(result.mission), true);
});


test("a corrupt mission record is isolated and reported without blocking healthy queued missions", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-corrupt-record-"));
  try {
    process.chdir(root);
    enqueueGithubNativeMission({
      id: "healthy-mission", mode: "read_only_diagnostic",
      scope: { allowed_actions: ["inspect_repository"] }
    });
    writeFileSync(join("intelligence/github-native/queue", "broken.json"), "{not-json");
    const listed = listGithubNativeMissions("queued");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].mission.id, "healthy-mission");
    const integrity = inspectGithubNativeQueueIntegrity();
    assert.equal(integrity.valid, 1);
    assert.equal(integrity.errors.length, 1);
    assert.equal(integrity.errors[0].name, "broken.json");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("operational and provider failures cannot enter the generic AI source repair lane", () => {
  const codes = [
    "ai_model_request_failed", "ai_provider_authentication_failed",
    "ai_provider_daily_quota", "ai_patch_artifact_verification_failed",
    "repair_branch_integrity_conflict", "repair_pull_request_unverified",
    "unclassified_repair_failure", "repository_tests_failed"
  ];
  for (const code of codes) {
    const classification = classifyGithubNativeFinding({
      severity: "high", code, targetPath: "scripts/intelligence-github-native-queue.mjs"
    });
    assert.equal(classification.lane, "manual_review", code);
    assert.equal(classification.automated, false, code);
  }
});


test("root-cause analysis is persisted once in the non-executable review queue", async () => {
  const { persistGithubNativeRootCauseReview, listGithubNativeMissions } =
    await import("./intelligence-github-native-queue.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-review-"));
  const input = {
    baseSha: "a".repeat(40), requestId: "b".repeat(64),
    failureCode: "repository_tests_failed",
    testTargetPath: "scripts/failure.test.ts",
    failureEvidence: { schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1, signatureSha256: "a".repeat(64), frames: [] },
    analysis: {
      classification: "source_defect", confidence: 0.91,
      summary: "A source-level defect explains the reproduced assertion failure.",
      causalChain: ["The test imports the affected module.", "The module returns an invalid result."],
      candidateTargets: [
        {
          path: "scripts/runtime.mjs", sourceSha256: "c".repeat(64),
          rationale: "The failing return value is produced in this function.",
          evidenceLines: [12, 14]
        },
        {
          path: "scripts/secondary-runtime.ts", sourceSha256: "d".repeat(64),
          rationale: "A second independent source path contributes to the same failure.",
          evidenceLines: [27]
        }
      ],
      missingEvidence: ["Independent source-level confirmation is still required."],
      repairDisposition: "separate_source_verification_required"
    }
  };
  try {
    process.chdir(root);
    const first = persistGithubNativeRootCauseReview(input);
    const second = persistGithubNativeRootCauseReview(input);
    assert.equal(first.created, true);
    assert.equal(first.status, "automatic_verification_pending");
    assert.equal(first.verificationTask.status, "queued");
    assert.equal(first.verificationTasks.length, 2);
    assert.deepEqual(first.verificationTasks.map(item => item.candidate_path),
      ["scripts/runtime.mjs", "scripts/secondary-runtime.ts"]);
    assert.notEqual(first.verificationTasks[0].task_id, first.verificationTasks[1].task_id);
    assert.equal(first.verificationTask.requires_ai, false);
    assert.equal(first.verificationTask.requires_d1, false);
    assert.equal(second.created, false);
    assert.equal(second.status, "automatic_verification_pending");
    assert.equal(second.missionId, first.missionId);
    assert.equal(second.verificationTask.id, first.verificationTask.id);
    assert.equal(second.verificationTasks.length, 2);
    assert.deepEqual(second.verificationTasks.map(item => item.task_id),
      first.verificationTasks.map(item => item.task_id));
    const records = listGithubNativeMissions("review_required")
      .filter(entry => entry.mission.id === first.missionId);
    assert.equal(records.length, 1);
    assert.equal(records[0].mission.status, "automatic_verification_pending");
    assert.equal(records[0].mission.verification_task_id, first.verificationTask.id);
    assert.equal(records[0].mission.automatic_candidate_path, "scripts/runtime.mjs");
    const verificationTask = JSON.parse(readFileSync(join(root,
      "intelligence/github-native/tasks/queued", first.verificationTask.id + ".json"), "utf8"));
    assert.equal(verificationTask.action_type, "verify_root_cause_candidate");
    assert.equal(verificationTask.requires_ai, false);
    assert.equal(verificationTask.requires_d1, false);
    assert.equal(verificationTask.payload.candidatePath, "scripts/runtime.mjs");
    const secondVerificationTask = JSON.parse(readFileSync(join(root,
      "intelligence/github-native/tasks/queued", first.verificationTasks[1].task_id + ".json"), "utf8"));
    assert.equal(secondVerificationTask.payload.candidatePath, "scripts/secondary-runtime.ts");
    assert.equal(secondVerificationTask.payload.sourceSha256, "d".repeat(64));
    assert.equal(verificationTask.payload.testTargetPath, input.testTargetPath);
    assert.deepEqual(verificationTask.payload.baselineFailureEvidence, input.failureEvidence);
    assert.equal(records[0].mission.patch_authorized, false);
    assert.deepEqual(records[0].mission.scope.allowed_actions, []);
    assert.equal(records[0].mission.analysis.candidate_targets[0].path, "scripts/runtime.mjs");
    assert.equal(records[0].mission.base_sha, input.baseSha);
    assert.throws(() => persistGithubNativeRootCauseReview({
      ...input, analysis: { ...input.analysis, candidateTargets: [{
        ...input.analysis.candidateTargets[0], path: "../outside.mjs"
      }] }
    }), /invalid_root_cause_review_candidate/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("low-confidence and non-source root-cause analyses remain manual-review only", async () => {
  const { persistGithubNativeRootCauseReview } = await import("./intelligence-github-native-queue.mjs");
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-manual-review-"));
  const base = {
    baseSha: "a".repeat(40), requestId: "e".repeat(64),
    failureCode: "repository_tests_failed",
    testTargetPath: "scripts/failure.test.mjs",
    failureEvidence: { schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
      signatureSha256: "f".repeat(64), frames: [] },
    analysis: {
      classification: "source_defect", confidence: 0.79,
      summary: "The candidate may explain the reproduced assertion failure.",
      causalChain: ["The test reaches the candidate module.", "The candidate may produce the invalid result."],
      candidateTargets: [{ path: "scripts/runtime.mjs", sourceSha256: "c".repeat(64),
        rationale: "The candidate is mentioned by the reproduced stack trace.", evidenceLines: [12] }],
      missingEvidence: ["Independent causal evidence remains incomplete."],
      repairDisposition: "separate_source_verification_required"
    }
  };
  try {
    process.chdir(root);
    const lowConfidence = persistGithubNativeRootCauseReview(base);
    assert.equal(lowConfidence.status, "review_required");
    assert.equal(lowConfidence.verificationTask, undefined);
    const environmental = persistGithubNativeRootCauseReview({
      ...base, requestId: "d".repeat(64),
      analysis: { ...base.analysis, classification: "environmental", confidence: 0.99 }
    });
    assert.equal(environmental.status, "review_required");
    assert.equal(environmental.verificationTask, undefined);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("root-cause review persists original failure signature and stack-frame evidence", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-baseline-"));
  try {
    process.chdir(root);
    const failureEvidence = {
      schemaVersion: 1, failureClass: "assertion", total: 3, failed: 1,
      signatureSha256: "f".repeat(64),
      frames: [{ path: "scripts/runtime.mjs", line: 42, column: 8 }]
    };
    const result = persistGithubNativeRootCauseReview({
      baseSha: "a".repeat(40),
      requestId: "b".repeat(64),
      failureCode: "repository_tests_failed",
      testTargetPath: "scripts/runtime.test.mjs",
      failureEvidence,
      analysis: {
        classification: "source_defect", confidence: 0.9,
        summary: "The candidate implementation triggers the observed failure.",
        causalChain: ["The test invokes the candidate function.", "The candidate function produces the observed assertion failure."],
        candidateTargets: [{
          path: "scripts/runtime.mjs", sourceSha256: "c".repeat(64),
          rationale: "The failing stack frame points into this implementation.",
          evidenceLines: [42]
        }],
        missingEvidence: [],
        repairDisposition: "separate_source_verification_required"
      }
    });
    const record = JSON.parse(readFileSync(result.path, "utf8"));
    assert.deepEqual(record.failure_evidence, failureEvidence);
    assert.equal(record.patch_authorized, false);
    assert.deepEqual(record.scope.allowed_actions, []);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("root-cause review persistence accepts the full expanded analysis schema", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-expanded-review-"));
  const baseSha = "a".repeat(40);
  const candidates = Array.from({ length: 40 }, (_, index) => ({
    path: "scripts/candidate-" + String(index).padStart(2, "0") + (index % 2 ? ".tsx" : ".ts"),
    sourceSha256: String(index.toString(16)).padStart(64, "0"),
    rationale: "The candidate is linked to the reproduced failure at the recorded source lines.",
    evidenceLines: Array.from({ length: 20 }, (_, line) => line + 1)
  }));
  const input = {
    baseSha, requestId: "b".repeat(64), failureCode: "repository_tests_failed",
    testTargetPath: "scripts/failure.test.mjs",
    failureEvidence: { schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1, signatureSha256: "c".repeat(64), frames: [] },
    analysis: {
      classification: "source_defect", confidence: 0.95,
      summary: "The expanded candidate set captures the complete source evidence.",
      causalChain: Array.from({ length: 16 }, (_, index) => "Causal evidence stage " + index + " links the observed failure to source."),
      candidateTargets: candidates,
      missingEvidence: Array.from({ length: 16 }, (_, index) => "Additional evidence item " + index + " remains explicitly recorded."),
      repairDisposition: "separate_source_verification_required"
    }
  };
  try {
    process.chdir(root);
    const saved = persistGithubNativeRootCauseReview(input);
    assert.equal(saved.created, true);
    const record = JSON.parse(readFileSync(saved.path, "utf8"));
    assert.equal(record.analysis.candidate_targets.length, 40);
    assert.equal(record.analysis.causal_chain.length, 16);
    assert.equal(record.analysis.missing_evidence.length, 16);
    assert.equal(record.analysis.candidate_targets[0].evidence_lines.length, 20);
    assert.equal(record.patch_authorized, false);
    assert.deepEqual(record.scope.allowed_actions, []);
    assert.throws(() => persistGithubNativeRootCauseReview({
      ...input, requestId: "d".repeat(64),
      analysis: { ...input.analysis, candidateTargets: [...candidates, {
        ...candidates[0], path: "scripts/candidate-40.ts"
      }] }
    }), /invalid_root_cause_review_analysis/);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
