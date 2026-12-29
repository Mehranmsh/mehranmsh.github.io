import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createGithubNativeTask, enqueueGithubNativeTask, githubNativeTaskQueueSummary } from "./intelligence-github-native-task-queue.mjs";
import { executeGithubNativeTask, runOneGithubNativeTask } from "./intelligence-github-native-task-executor.mjs";
import { extractInlineHtmlScripts, resolveConfirmedGithubNativeDiagnostic } from "./intelligence-github-native-tick.mjs";
import { buildGithubNativeSelfRepairMission } from "./intelligence-github-native-queue.mjs";
import { isBoundedGithubNativeRepairMission } from "./intelligence-github-native-repair-runner.mjs";
import { buildRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";
import { classifyIsolatedTestFailureClasses } from "./intelligence-test-failure-classifier.mjs";

const sha = "a".repeat(40);
const pythonRuntimeAvailable = spawnSync("python3", ["--version"], { encoding: "utf8" }).status === 0;
function isolated(run) {
  const cwd = process.cwd();
  const oldSha = process.env.GITHUB_SHA;
  const root = mkdtempSync(join(tmpdir(), "mehran-task-executor-"));
  try {
    process.chdir(root);
    process.env.GITHUB_SHA = sha;
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/sample.mjs", "export const ok = true;\n");
    return run();
  } finally {
    process.chdir(cwd);
    if (oldSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = oldSha;
    rmSync(root, { recursive: true, force: true });
  }
}
function makeTask(overrides = {}) {
  return createGithubNativeTask({
    id: "exec-task-1", idempotency_key: "exec-idem-1", title: "Inspect safe source",
    objective: "Inspect allowlisted source and save verified evidence.",
    action_type: "inspect_repository", payload: { paths: ["scripts/sample.mjs"] },
    base_sha: sha, ...overrides
  });
}


test("failure classifier covers common HTTP, DNS, timeout, container, module, and framework failures", () => {
  const cases = [
    ["HTTP 500 Internal Server Error", "environment_service"],
    ["HTTP 403 Forbidden", "environment_permission"],
    ["statusCode=503", "environment_http_gateway"],
    ["ETIMEDOUT while fetching package", "environment_network"],
    ["ERR_NAME_NOT_RESOLVED", "environment_dns"],
    ["OCI runtime create failed", "environment_container"],
    ["ERR_PACKAGE_PATH_NOT_EXPORTED", "module_export_mismatch"],
    ["ERR_PACKAGE_IMPORT_NOT_DEFINED", "module_export_mismatch"],
    ["Cannot find package example", "module_resolution"],
    ["NameError: name pytest is not defined", "test_framework_import_missing"],
    ["deadline exceeded while running test", "timeout"],
    ["Unexpected end of input", "syntax"]
  ];
  for (const [evidence, expectedClass] of cases) {
    assert.ok(
      classifyIsolatedTestFailureClasses({ stderrTail: evidence }).includes(expectedClass),
      evidence
    );
  }
});

test("executor inspects only allowlisted source and returns SHA-bound evidence", () => isolated(() => {
  const result = executeGithubNativeTask(makeTask());
  assert.equal(result.success, true);
  assert.equal(result.evidence.verified, true);
  assert.equal(result.evidence.baseSha, sha);
  assert.equal(result.evidence.total_files, 1);
  assert.equal(result.evidence.files[0].path, "scripts/sample.mjs");
}));

test("source security audit scans beyond the former 240-file discovery cap", () => isolated(() => {
  mkdirSync("src", { recursive: true });
  mkdirSync("tests", { recursive: true });
  for (let index = 0; index < 245; index += 1) {
    writeFileSync("scripts/audit-" + String(index).padStart(3, "0") + ".mjs", "export const value = " + index + ";\n");
  }
  const task = makeTask({ action_type: "source_security_audit", payload: {} });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.files_scanned, 246);
  assert.equal(result.evidence.findings.length, 0);
}));

test("executor rejects a task pinned to a different checked-out SHA", () => isolated(() => {
  assert.throws(() => executeGithubNativeTask(makeTask({ base_sha: "b".repeat(40), payload: { paths: ["scripts/sample.mjs"] } })), /task_base_sha_mismatch/);
}));

test("executor rejects arbitrary actions and quota-enabled tasks", () => isolated(() => {
  assert.throws(() => executeGithubNativeTask({ ...makeTask(), action_type: "arbitrary_shell" }), /task_quota_policy_violation|action_not_allowlisted/);
  assert.throws(() => executeGithubNativeTask({ ...makeTask(), requires_ai: true }), /task_quota_policy_violation/);
}));

test("one queued task is claimed, executed, and persisted as completed", () => isolated(() => {
  enqueueGithubNativeTask(makeTask());
  const result = runOneGithubNativeTask();
  assert.equal(result.executed, true);
  assert.equal(result.status, "completed");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 1, failed: 0 });
}));

test("executor runs the requested diagnostic task instead of an older queued task", () => isolated(() => {
  enqueueGithubNativeTask(makeTask({ id: "older-task", idempotency_key: "older-idem" }));
  enqueueGithubNativeTask(makeTask({ id: "current-task", idempotency_key: "current-idem" }));
  const result = runOneGithubNativeTask({ taskId: "current-task" });
  assert.equal(result.taskId, "current-task");
  assert.equal(result.status, "completed");
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/queued"), ["older-task.json"]);
}));

test("empty queue exits without attempting execution", () => isolated(() => {
  const result = runOneGithubNativeTask();
  assert.equal(result.executed, false);
  assert.equal(result.reason, "queue_empty");
}));

test("diagnostic inspection hashes source and verifies a reported JavaScript syntax error", () => isolated(() => {
  writeFileSync("scripts/broken.mjs", "export const = ;\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/broken.mjs"], diagnostic: {
      rootCauseKey: "source_syntax", findingCodes: ["critical_source_syntax_invalid"],
      severity: "high", targetPath: "scripts/broken.mjs", digest: "d".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.match(result.evidence.files[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].passed, false);
}));

test("deterministic diagnostic inspection confirms one exact debugger repair without applying it", () => isolated(() => {
  const source = "export function example() {\n  debugger;\n  return true;\n}\n";
  writeFileSync("scripts/sample.mjs", source);
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/sample.mjs"], diagnostic: {
      rootCauseKey: "standalone_debugger_statement",
      findingCodes: ["standalone_debugger_statement"],
      severity: "medium", targetPath: "scripts/sample.mjs", digest: "b".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.deepEqual(result.evidence.verification.checks, [{
    path: "scripts/sample.mjs", ruleId: "remove-standalone-debugger-v1",
    matchedCount: 1, sourceSha256: result.evidence.files[0].sha256, passed: true
  }]);
  assert.equal(result.evidence.diagnostic.targetPath, "scripts/sample.mjs");
  assert.equal(result.evidence.files[0].sha256.length, 64);
  assert.equal(readFileSync("scripts/sample.mjs", "utf8"), source);
}));

test("inline HTML syntax inspection emits the virtual path required by same-SHA repair confirmation", () => isolated(() => {
  mkdirSync("pages", { recursive: true });
  const targetPath = "pages/home.html";
  const page = '<!doctype html><html><body><script type="module">const = ;</script></body></html>\n';
  writeFileSync(targetPath, page);
  const inlineScript = extractInlineHtmlScripts([targetPath], () => page)[0];
  const rootCauseKey = "finding:embedded_html_script_syntax_invalid";
  const findingCodes = ["embedded_html_script_syntax_invalid"];
  const inlineScriptIndex = inlineScript.scriptIndex;
  const inlineScriptSha256 = inlineScript.sourceSha256;
  const scriptModule = inlineScript.module;
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
    inlineScriptIndex, inlineScriptSha256, scriptModule
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [targetPath], diagnostic: {
      rootCauseKey, findingCodes, severity: "high", targetPath,
      inlineScriptIndex, inlineScriptSha256, scriptModule, digest
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(
    result.evidence.verification.checks[0].path,
    targetPath + "#inline-script-" + inlineScriptIndex
  );
  const findings = [{
    severity: "high", code: findingCodes[0], targetPath,
    inlineScriptIndex, inlineScriptSha256, scriptModule
  }];
  const confirmed = resolveConfirmedGithubNativeDiagnostic({
    executed: true, status: "completed",
    result: { success: true, evidence: result.evidence }
  }, { baseSha: sha, findings });
  assert.equal(confirmed?.status, "confirmed");
  assert.equal(confirmed?.finding_code, findingCodes[0]);
  assert.equal(confirmed?.targets?.[0]?.source_sha256, result.evidence.files[0].sha256);
  const planned = buildGithubNativeSelfRepairMission({
    baseSha: sha, findings, diagnosticVerification: confirmed
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.mode, "bounded_app_repair");
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);
}));

test("syntax verifier refuses a missing exact target instead of scanning other JavaScript files", () => isolated(() => {
  const base = makeTask();
  const forged = { ...base, action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/sample.mjs"], diagnostic: {
      rootCauseKey: "source_syntax", findingCodes: ["critical_source_syntax_invalid"],
      severity: "high", digest: "a".repeat(64)
    }}
  };
  const result = executeGithubNativeTask(forged);
  assert.equal(result.evidence.verification.status, "inconclusive");
  assert.equal(result.evidence.verification.reason, "exact_syntax_target_missing_or_uninspected");
  assert.equal(result.success, false);
  assert.deepEqual(result.evidence.verification.checks, []);
}));

test("inconclusive diagnostic tasks are failed rather than completed in the durable queue", () => isolated(() => {
  enqueueGithubNativeTask(makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/sample.mjs"], diagnostic: {
      rootCauseKey: "unsupported_finding", findingCodes: ["unsupported_finding_code"],
      severity: "high", digest: "f".repeat(64)
    }}
  }));
  const result = runOneGithubNativeTask();
  assert.equal(result.executed, true);
  assert.equal(result.status, "failed");
  assert.equal(result.result.evidence.verification.status, "inconclusive");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 0, failed: 1 });
}));

test("diagnostic inspection rejects symlinked files even when their target is readable", () => isolated(() => {
  writeFileSync("outside.mjs", "export const secret = true;\n");
  symlinkSync("../outside.mjs", "scripts/escape.mjs");
  assert.throws(() => executeGithubNativeTask(makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/escape.mjs"], diagnostic: {
      rootCauseKey: "source_syntax", findingCodes: ["critical_source_syntax_invalid"],
      severity: "high", targetPath: "scripts/escape.mjs", digest: "e".repeat(64)
    }}
  })), /file_not_regular_or_too_large/);
}));

test("deterministic diagnostic inspection verifies every file in an exact bounded batch", () => isolated(() => {
  const sourceA = "export function a() {\n  debugger;\n  return true;\n}\n";
  const sourceB = "export function b() {\n  debugger;\n  return false;\n}\n";
  writeFileSync("scripts/a.mjs", sourceA);
  writeFileSync("scripts/b.mjs", sourceB);
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/a.mjs", "scripts/b.mjs"], diagnostic: {
      rootCauseKey: "standalone_debugger_statement",
      findingCodes: ["standalone_debugger_statement"], severity: "medium",
      targetPaths: ["scripts/a.mjs", "scripts/b.mjs"], digest: "c".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.deepEqual(result.evidence.verification.checks.map(check => check.path),
    ["scripts/a.mjs", "scripts/b.mjs"]);
  assert.ok(result.evidence.verification.checks.every(check => check.passed && check.matchedCount === 1));
  assert.equal(readFileSync("scripts/a.mjs", "utf8"), sourceA);
  assert.equal(readFileSync("scripts/b.mjs", "utf8"), sourceB);
}));

test("deterministic batch preflight fails closed when any target is missing", () => isolated(() => {
  writeFileSync("scripts/a.mjs", "export function a() { debugger; }\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/a.mjs", "scripts/missing.mjs"], diagnostic: {
      rootCauseKey: "standalone_debugger_statement",
      findingCodes: ["standalone_debugger_statement"], severity: "medium",
      targetPaths: ["scripts/a.mjs", "scripts/missing.mjs"], digest: "d".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, false);
  assert.equal(result.evidence.verification.status, "inconclusive");
  assert.equal(result.evidence.verification.reason, "batch_targets_missing_unsafe_or_uninspected");
}));

test("legacy source-only test-authoring evidence is inconclusive, never confirmed", () => isolated(() => {
  writeFileSync("scripts/sample.mjs", "export function readBoundedResponse() { return true; }");
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/sample.mjs"], diagnostic: {
      rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["isolated_test_authoring_failed"], severity: "medium",
      sourceTargetPath: "scripts/sample.mjs", testTargetPath: "scripts/sample.test.mjs",
      digest: "e".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, false);
  assert.equal(result.evidence.verified, false);
  assert.equal(result.evidence.verification.status, "inconclusive");
  assert.equal(result.evidence.verification.reason, "exact_test_target_missing_or_not_allowlisted");
  assert.deepEqual(result.evidence.verification.checks, []);
}));

test("isolated test-authoring diagnostic reproduces the exact test failure without confirming a source defect", () => isolated(() => {
  writeFileSync("scripts/sample.test.mjs", "import test from 'node:test'; import assert from 'node:assert/strict'; test('fails', () => assert.equal(1, 2));\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: ["scripts/sample.test.mjs"], diagnostic: {
    rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_test_authoring_failed"], severity: "medium", testTargetPath: "scripts/sample.test.mjs", digest: "c".repeat(64)
  }}});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verified, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks[0].path, "scripts/sample.test.mjs");
  assert.equal(result.evidence.verification.checks[0].failureClass, "assertion");
  assert.equal(Object.hasOwn(result.evidence.verification.checks[0], "stdout"), false);
}));

test("isolated test-authoring diagnostic reports passing test as not reproduced", () => isolated(() => {
  writeFileSync("scripts/sample.test.mjs", "import test from 'node:test'; import assert from 'node:assert/strict'; test('passes', () => assert.equal(1, 1));\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: ["scripts/sample.test.mjs"], diagnostic: {
    rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_test_authoring_failed"], severity: "medium", testTargetPath: "scripts/sample.test.mjs", digest: "d".repeat(64)
  }}});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "not_reproduced");
}));

test("inconclusive isolated-test verification fails rather than completing", () => isolated(() => {
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: ["scripts/missing.test.mjs"], diagnostic: {
    rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_test_authoring_failed"], severity: "medium", testTargetPath: "scripts/missing.test.mjs", digest: "e".repeat(64)
  }}});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, false);
  assert.equal(result.evidence.verified, false);
  assert.equal(result.evidence.verification.status, "inconclusive");
}));

test("isolated test-authoring verifier rejects symlinked test targets as inconclusive", () => isolated(() => {
  writeFileSync("scripts/real.test.mjs", "import test from 'node:test'; test('safe', () => {});\n");
  symlinkSync("real.test.mjs", "scripts/linked.test.mjs");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: ["scripts/linked.test.mjs"], diagnostic: {
    rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_test_authoring_failed"], severity: "medium",
    testTargetPath: "scripts/linked.test.mjs", digest: "b".repeat(64)
  }}});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, false);
  assert.equal(result.evidence.verified, false);
  assert.equal(result.evidence.verification.status, "inconclusive");
}));

test("isolated test-authoring verifier rejects non-test paths", () => isolated(() => {
  assert.throws(() => executeGithubNativeTask(makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: ["scripts/sample.mjs"], diagnostic: {
    rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_test_authoring_failed"], severity: "medium", testTargetPath: "scripts/sample.mjs", digest: "f".repeat(64)
  }}})), /invalid_exact_test_target_path/);
}));


test("diagnostic inspection confirms an exact malformed JSON target with source provenance", () => isolated(() => {
  writeFileSync("scripts/broken.json", "{ invalid json }");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/broken.json"], diagnostic: {
      rootCauseKey: "repository_json_invalid", findingCodes: ["repository_json_invalid"],
      targetPath: "scripts/broken.json", severity: "high", digest: "f".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].invalid, true);
  assert.equal(result.evidence.verification.checks[0].path, "scripts/broken.json");
}));

test("diagnostic inspection confirms an exact missing JavaScript relative import", () => isolated(() => {
  writeFileSync("scripts/sample.mjs", "import missing from './missing.mjs';\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/sample.mjs"], diagnostic: {
      rootCauseKey: "relative_import_target_missing", findingCodes: ["relative_import_target_missing"],
      targetPath: "scripts/sample.mjs", missingSpecifier: "./missing.mjs",
      severity: "high", digest: "e".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].missing, true);
  assert.equal(result.evidence.verification.checks[0].missingSpecifier, "./missing.mjs");
}));

test("diagnostic inspection confirms an exact missing Python relative import", () => isolated(() => {
  writeFileSync("scripts/sample.py", "from .missing import item\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/sample.py"], diagnostic: {
      rootCauseKey: "python_relative_import_target_missing",
      findingCodes: ["python_relative_import_target_missing"],
      targetPath: "scripts/sample.py", missingSpecifier: ".missing",
      severity: "high", digest: "d".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].missing, true);
  assert.equal(result.evidence.verification.checks[0].missingSpecifier, ".missing");
}));


test("diagnostic inspection confirms an exact Python syntax error with source hash", {
  skip: spawnSync("python3", ["--version"], { encoding: "utf8" }).status !== 0
}, () => isolated(() => {
  writeFileSync("scripts/broken.py", "def broken(:\n    pass\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/broken.py"], diagnostic: {
      rootCauseKey: "critical_source_syntax_invalid",
      findingCodes: ["critical_source_syntax_invalid"],
      targetPath: "scripts/broken.py", severity: "high", digest: "c".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.match(result.evidence.verification.checks[0].stderr, /SyntaxError/);
  assert.match(result.evidence.verification.checks[0].sourceSha256, /^[a-f0-9]{64}$/);
}));


test("diagnostic inspection confirms one exact unnamed HTML control at the checked-out SHA", () => isolated(() => {
  mkdirSync("pages", { recursive: true });
  const tag = '<input id="email">';
  writeFileSync("pages/form.html", "<form>" + tag + "</form>\n");
  const controlSourceSha256 = createHash("sha256").update(tag).digest("hex");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["pages/form.html"], diagnostic: {
      rootCauseKey: "finding:html_control_accessible_name_missing",
      findingCodes: ["html_control_accessible_name_missing"],
      severity: "medium", targetPath: "pages/form.html",
      controlIndex: 1, controlTag: "input", controlId: "email",
      controlSourceSha256, digest: "f".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].unnamed, true);
  assert.equal(result.evidence.verification.checks[0].controlIndex, 1);
  assert.equal(result.evidence.verification.checks[0].controlSourceSha256, controlSourceSha256);
}));



test("CSS missing-asset inspection confirms only the exact local @import kind and source", () => isolated(() => {
  mkdirSync("assets/css", { recursive: true });
  const ownerPath = "assets/css/main.css";
  const source = '@import "./theme.css";\n.page { color: inherit; }\n';
  writeFileSync(ownerPath, source);
  const diagnostic = {
    rootCauseKey: "css_asset_target_missing",
    findingCodes: ["css_asset_target_missing"],
    severity: "high",
    targetPath: ownerPath,
    referencedTargetPath: "assets/css/theme.css",
    referenceSource: "./theme.css",
    referenceKind: "import",
    referenceIndex: 1,
    digest: "a".repeat(64)
  };
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [ownerPath], diagnostic }
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.deepEqual(result.evidence.verification.checks[0], {
    path: ownerPath,
    findingCode: "css_asset_target_missing",
    referencedTargetPath: "assets/css/theme.css",
    referenceSource: "./theme.css",
    referenceKind: "import",
    referenceIndex: 1,
    sourceSha256: createHash("sha256").update(source).digest("hex"),
    missing: true,
    passed: true
  });

  const forged = executeGithubNativeTask(makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [ownerPath], diagnostic: { ...diagnostic, referenceKind: "url" } }
  }));
  assert.equal(forged.success, false);
  assert.equal(forged.evidence.verification.status, "inconclusive");
  assert.equal(forged.evidence.verification.reason, "css_reference_evidence_mismatch_or_outside_repository");
}));
test("HTML missing-script inspection requires and returns exact script src evidence", () => isolated(() => {
  writeFileSync("index.html", '<script src="./assets/js/missing-entry.js"></script>\n');
  const diagnostic = {
    rootCauseKey: "html_script_target_missing",
    findingCodes: ["html_script_target_missing"],
    severity: "high",
    targetPath: "index.html",
    referencedTargetPath: "assets/js/missing-entry.js",
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 1,
    digest: "d".repeat(64)
  };
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["index.html"], diagnostic }
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.deepEqual(result.evidence.verification.checks[0], {
    path: "index.html",
    findingCode: "html_script_target_missing",
    referencedTargetPath: "assets/js/missing-entry.js",
    referenceSource: "./assets/js/missing-entry.js",
    referenceIndex: 1,
    referenceTag: "script",
    referenceAttribute: "src",
    sourceSha256: result.evidence.files[0].sha256,
    missing: true,
    passed: true
  });

  const forged = executeGithubNativeTask(makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["index.html"], diagnostic: { ...diagnostic, referenceTag: "link" } }
  }));
  assert.equal(forged.evidence.verification.status, "inconclusive");
  assert.equal(forged.evidence.verification.reason, "exact_html_reference_target_missing_or_unsafe");
}));

test("legacy operational risk inspection reads only fixed files and returns hash-bound evidence", () => isolated(() => {
  writeFileSync("wrangler.jsonc", JSON.stringify({
    vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" },
    d1_databases: [{ binding: "DB", database_name: "legacy" }]
  }));
  const task = makeTask({
    action_type: "inspect_legacy_operational_risk",
    payload: { riskCode: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verified, true);
  assert.equal(result.evidence.inspectionOnly, true);
  assert.equal(result.evidence.automaticAiEnabled, true);
  assert.equal(result.evidence.d1BindingConfigured, true);
  assert.match(result.evidence.sourceSha256, /^[a-f0-9]{64}$/);
  assert.throws(() => executeGithubNativeTask(makeTask({
    action_type: "inspect_legacy_operational_risk",
    payload: { riskCode: "legacy_worker_d1_binding_configured", path: "scripts/sample.mjs" }
  })), /invalid_legacy_operational_risk_scope/);
}));

test("deterministic diagnostic inspection verifies all 240 targets and rejects 241", () => isolated(() => {
  const targetPaths = Array.from({ length: 240 }, (_, index) =>
    "scripts/batch-" + String(index).padStart(3, "0") + ".mjs");
  for (const path of targetPaths) writeFileSync(path, "export function value() {\n  debugger;\n  return true;\n}\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: targetPaths, diagnostic: {
      rootCauseKey: "standalone_debugger_statement",
      findingCodes: ["standalone_debugger_statement"], severity: "medium",
      targetPaths, digest: "c".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true, JSON.stringify(result.evidence?.verification || result));
  assert.equal(result.evidence.verification.checks.length, 240);
  assert.ok(result.evidence.verification.checks.every(check => check.passed && check.matchedCount === 1));
  assert.throws(() => makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: [...targetPaths, "scripts/batch-240.mjs"], diagnostic: {
      rootCauseKey: "standalone_debugger_statement",
      findingCodes: ["standalone_debugger_statement"], severity: "medium",
      targetPaths: [...targetPaths, "scripts/batch-240.mjs"], digest: "d".repeat(64)
    }}
  }), /invalid_diagnostic_finding_payload/);
}));


test("generic diagnostic inspection binds an unknown finding to the exact source snapshot and repair mission", () => isolated(() => {
  const code = "custom_runtime_invariant_failed";
  const targetPath = "scripts/sample.mjs";
  const sourceSha256 = createHash("sha256").update(readFileSync(targetPath)).digest("hex");
  const rootCauseKey = "custom_runtime_invariant";
  const findingCodes = [code];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [targetPath], diagnostic: {
      rootCauseKey, findingCodes, severity: "high", targetPath, digest
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].verifier, "same_sha_source_identity");
  assert.equal(result.evidence.verification.checks[0].sourceSha256, sourceSha256);
  const findings = [{ code, targetPath, severity: "high", detail: "Custom invariant failed." }];
  const confirmed = resolveConfirmedGithubNativeDiagnostic({
    executed: true, status: "completed", result
  }, { baseSha: sha, findings });
  assert.equal(confirmed?.status, "confirmed");
  const mission = buildGithubNativeSelfRepairMission({
    baseSha: sha, findings, diagnosticVerification: confirmed
  });
  assert.equal(mission.skipped, false);
  assert.equal(mission.mission.ai_required, true);
  assert.equal(mission.mission.scope.ai_patch_allowed, true);
  assert.equal(isBoundedGithubNativeRepairMission(mission.mission), true);
}));

test("repository test reproduction scans and executes every allowlisted test beyond 40 files", () => isolated(() => {
  for (let index = 0; index < 41; index += 1) {
    writeFileSync("scripts/repro-" + String(index).padStart(3, "0") + ".test.mjs",
      'import test from "node:test"; test("reproduction ' + index + '", () => {});\n');
  }
  const task = makeTask({ action_type: "run_repository_tests", payload: { baseSha: sha } });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.test_file_count, 41);
  assert.equal(result.evidence.test_files.length, 41);
  assert.equal(result.evidence.test_batches.length, 2);
  assert.deepEqual(result.evidence.test_batches.map(batch => batch.test_file_count), [40, 1]);
  assert.equal(result.evidence.test_batches.every(batch => batch.passed), true);
}));


test("repair-test triage runs only the exact test target and reports a fixed failure as not reproduced", () => isolated(() => {
  writeFileSync("scripts/example.test.mjs", 'import test from "node:test";\ntest("passes", () => {});\n');
  const task = makeTask({
    id: "repair-test-triage",
    idempotency_key: "repair-test-triage",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/example.test.mjs"], diagnostic: {
      rootCauseKey: "repair_test_verification",
      failureCodes: ["isolated_repair_tests_failed"],
      findingCodes: ["recent_github_native_mission_failure"],
      severity: "medium",
      digest: createHash("sha256").update(JSON.stringify({
        baseSha: sha, rootCauseKey: "repair_test_verification",
        testTargetPath: "scripts/example.test.mjs",
        failureCodes: ["isolated_repair_tests_failed"]
      })).digest("hex"),
      testTargetPath: "scripts/example.test.mjs"
    } }
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "not_reproduced");
  assert.equal(result.evidence.verification.checks[0].path, "scripts/example.test.mjs");
}));


test("diagnostic inspection verifies protected recovery-target syntax failures with exact source identity", () => isolated(() => {
  writeFileSync("scripts/protected-broken.mjs", "export const = ;\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/protected-broken.mjs"], diagnostic: {
      rootCauseKey: "source_syntax", findingCodes: ["protected_source_syntax_invalid"],
      severity: "high", targetPath: "scripts/protected-broken.mjs", digest: "a".repeat(64)
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].passed, false);
  assert.match(result.evidence.verification.checks[0].stderr, /SyntaxError/);
  assert.match(result.evidence.verification.checks[0].sourceSha256, /^[a-f0-9]{64}$/);
}));

test("diagnostic inspection verifies protected recovery-target missing relative imports exactly", () => isolated(() => {
  writeFileSync("scripts/protected-import.mjs", "import missing from './missing-recovery.mjs';\n");
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/protected-import.mjs"], diagnostic: {
      rootCauseKey: "module_resolution",
      findingCodes: ["protected_relative_import_target_missing"],
      targetPath: "scripts/protected-import.mjs",
      missingSpecifier: "./missing-recovery.mjs",
      severity: "high", digest: "b".repeat(64)
    }
  }});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks[0].missing, true);
  assert.equal(result.evidence.verification.checks[0].missingSpecifier, "./missing-recovery.mjs");
  assert.equal(result.evidence.verification.checks[0].findingCode, "protected_relative_import_target_missing");
}));

test("repository test mission includes first-party Python contract suites with exact failure paths", { skip: !pythonRuntimeAvailable }, () => isolated(() => {
  mkdirSync("ai-singer", { recursive: true });
  mkdirSync("engine", { recursive: true });
  writeFileSync("scripts/sample.test.mjs",
    'import test from "node:test"; test("node smoke", () => {});\n');
  writeFileSync("ai-singer/test_contract.py",
    "import unittest\nclass ContractTests(unittest.TestCase):\n    def test_contract(self): self.assertTrue(True)\n");
  writeFileSync("engine/test_engine.py",
    "import unittest\nclass EngineTests(unittest.TestCase):\n    def test_engine(self): self.assertEqual(2 + 2, 4)\n");
  writeFileSync("scripts/test_script.py",
    "import unittest\nclass ScriptTests(unittest.TestCase):\n    def test_script(self): self.assertTrue(True)\n");
  const task = makeTask({ action_type: "run_repository_tests", payload: { baseSha: sha } });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true, JSON.stringify(result.evidence));
  assert.equal(result.evidence.python_test_file_count, 3);
  assert.deepEqual(result.evidence.python_test_roots_checked, ["ai-singer", "engine", "scripts"]);
  assert.equal(result.evidence.python_test_suites.length, 3);
  assert.equal(result.evidence.python_test_suites.every(suite => suite.passed), true);
  assert.equal(result.evidence.python_tests_failed, 0);
}));

test("repository test mission marks Python failures as failed and reports the exact test file", { skip: !pythonRuntimeAvailable }, () => isolated(() => {
  mkdirSync("engine", { recursive: true });
  writeFileSync("scripts/sample.test.mjs",
    'import test from "node:test"; test("node smoke", () => {});\n');
  writeFileSync("engine/test_broken.py",
    "import unittest\nclass BrokenTests(unittest.TestCase):\n    def test_failure(self): self.assertEqual(1, 2)\n");
  const task = makeTask({ action_type: "run_repository_tests", payload: { baseSha: sha } });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, false);
  const suite = result.evidence.python_test_suites.find(item => item.root === "engine");
  assert.equal(suite.passed, false);
  assert.equal(suite.failure_class, "assertion");
  assert.ok(suite.failed_tests.some(item => item.test_file === "engine/test_broken.py"));
  assert.equal(result.evidence.python_tests_failed, 1);
}));


test("generic same-code inspection verifies a multi-file batch and builds one bounded AI repair mission", () => isolated(() => {
  const code = "custom_runtime_invariant_failed";
  const targetPaths = ["scripts/sample.mjs", "scripts/second.mjs"];
  writeFileSync(targetPaths[1], "export const second = true;\n");
  const sourceHashes = targetPaths.map(path =>
    createHash("sha256").update(readFileSync(path)).digest("hex"));
  const rootCauseKey = "custom_runtime_invariant";
  const findingCodes = [code];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, findingCodes, paths: targetPaths,
    targetPath: targetPaths[0], targetPaths
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: targetPaths, diagnostic: {
      rootCauseKey, findingCodes, severity: "high",
      targetPath: targetPaths[0], targetPaths, digest
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.deepEqual(result.evidence.verification.checks.map(item => item.path), targetPaths);
  assert.deepEqual(result.evidence.verification.checks.map(item => item.sourceSha256), sourceHashes);
  const findings = targetPaths.map(targetPath => ({
    code, targetPath, severity: "high", detail: "Custom invariant failed."
  }));
  const confirmed = resolveConfirmedGithubNativeDiagnostic({
    executed: true, status: "completed", result
  }, { baseSha: sha, findings });
  assert.equal(confirmed?.status, "confirmed");
  assert.equal(confirmed.targets.length, 2);
  const planned = buildGithubNativeSelfRepairMission({
    baseSha: sha, findings, diagnosticVerification: confirmed
  });
  assert.equal(planned.skipped, false);
  assert.deepEqual(planned.mission.scope.patch_target_paths, targetPaths);
  assert.equal(planned.mission.ai_required, true);
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);
}));


test("repository test failures use exact-test reproduction without source authorization", () => isolated(() => {
  const testTargetPath = "scripts/repository-failure.test.mjs";
  writeFileSync(testTargetPath, 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("reproduces", () => assert.equal(1, 2));\n');
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["repository_tests_failed"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey, findingCodes: ["recent_github_native_mission_failure"],
      failureCodes, severity: "medium", digest, testTargetPath
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks.length, 1);
  assert.equal(result.evidence.verification.checks[0].path, testTargetPath);
  assert.match(result.evidence.verification.checks[0].outputExcerpt, /not ok|AssertionError|ERR_ASSERTION/);
  assert.ok(result.evidence.verification.checks[0].failureDetails.length > 0);
  assert.equal(result.evidence.diagnostic.sourceTargetPath, undefined);
}));



test("marks exact-test failure output as truncated when it exceeds the root-cause evidence bound", () => isolated(() => {
  const testTargetPath = "scripts/truncated-output.test.mjs";
  writeFileSync(testTargetPath, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("emits oversized failure output", () => {',
    '  console.error("X".repeat(5000));',
    '  assert.equal(1, 2);',
    '});'
  ].join("\n"));
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["repository_tests_failed"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey, findingCodes: ["recent_github_native_mission_failure"],
      failureCodes, severity: "medium", digest, testTargetPath
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks[0].outputTruncated, true);
  assert.ok(result.evidence.verification.checks[0].outputExcerpt.length <= 3500);
}));
test("verifies all 40 ambiguous source candidates after reproducing an isolated repair test failure", () => isolated(() => {
  const testTargetPath = "scripts/ambiguous-source.test.mjs";
  writeFileSync(testTargetPath, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("fails", () => assert.equal(1, 2));'
  ].join("\n"));
  const sourceCandidatePaths = Array.from({ length: 40 }, (_, index) =>
    "scripts/candidate-" + String(index).padStart(2, "0") + ".mjs");
  for (let index = 0; index < sourceCandidatePaths.length; index += 1) {
    writeFileSync(sourceCandidatePaths[index], "export const candidate" + index + " = true;\n");
  }
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["isolated_repair_tests_failed"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey, findingCodes: ["recent_github_native_mission_failure"],
      failureCodes, severity: "medium", digest, testTargetPath, sourceCandidatePaths
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks.length, 41);
  assert.deepEqual(result.evidence.verification.checks.slice(1).map(check => check.path), sourceCandidatePaths);
  assert.equal(result.evidence.verification.checks.slice(1).every(check =>
    check.verifier === "same_sha_source_identity" && check.passed === true &&
    /^[a-f0-9]{64}$/.test(check.sourceSha256)), true);
}));

test("live exact-test reproduction preserves simultaneous infrastructure and source failure classes", () => isolated(() => {
  const testTargetPath = "scripts/mixed-cause-failure.test.mjs";
  writeFileSync(testTargetPath, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("reproduces mixed failure signals", () => {',
    '  console.error("ECONNRESET HTTP 503 Service Unavailable");',
    '  assert.equal(1, 2);',
    '});'
  ].join("\n"));
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["repository_tests_failed"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, testTargetPath, failureCodes
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey, findingCodes: ["recent_github_native_mission_failure"],
      failureCodes, severity: "medium", digest, testTargetPath
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks[0].failureClass, "environment_network");
  assert.deepEqual(result.evidence.verification.checks[0].failureClasses, [
    "environment_network", "environment_http_gateway", "assertion"
  ]);
}));

test("diagnostic inspection confirms malformed JSONC but accepts valid JSONC syntax", () => isolated(() => {
  writeFileSync("scripts/settings.jsonc", '{ // allowed comment\n "enabled": true, }');
  const validTask = makeTask({ action_type: "diagnostic_finding_inspection", payload: {
    paths: ["scripts/settings.jsonc"], diagnostic: {
      rootCauseKey: "repository_json_invalid", findingCodes: ["repository_json_invalid"],
      targetPath: "scripts/settings.jsonc", severity: "high", digest: "a".repeat(64)
    }
  }});
  const validResult = executeGithubNativeTask(validTask);
  assert.equal(validResult.evidence.verification.status, "not_reproduced");
  writeFileSync("scripts/settings.jsonc", '{ // allowed comment\n "enabled": }');
  const invalidResult = executeGithubNativeTask(validTask);
  assert.equal(invalidResult.evidence.verification.status, "confirmed");
  assert.equal(invalidResult.evidence.verification.checks[0].invalid, true);
}));

test("root-cause candidate executor supports causality only when the same failure replays through cited source lines", () => isolated(() => {
  const testTargetPath = "scripts/runtime.test.mjs";
  const candidatePath = "scripts/runtime.mjs";
  writeFileSync(candidatePath, [
    "export function fail() {",
    '  throw new TypeError("candidate runtime failure");',
    "}",
    ""
  ].join("\n"));
  writeFileSync(testTargetPath, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { fail } from "./runtime.mjs";',
    'test("runtime fails", () => { assert.equal(fail(), true); });',
    ""
  ].join("\n"));
  const baselineRun = spawnSync(process.execPath, ["--test", join(process.cwd(), testTargetPath)], {
    cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test" }
  });
  const baselineOutput = String(baselineRun.stdout || "") + "\n" + String(baselineRun.stderr || "");
  const summaryNumber = label => {
    const match = baselineOutput.match(new RegExp("^(?:#|ℹ) " + label + " (\\d+)$", "m"));
    return match ? Number(match[1]) : 0;
  };
  const total = summaryNumber("tests");
  const failed = summaryNumber("fail");
  const baselineFailureEvidence = buildRootCauseFailureEvidence({
    output: baselineOutput, failureClass: "type_error", total, failed
  });
  assert.ok(baselineFailureEvidence);
  assert.ok(baselineFailureEvidence.frames.some(frame => frame.path === candidatePath && frame.line === 2));

  const rootCauseId = "root-cause-" + "f".repeat(40);
  const task = makeTask({
    id: "verify-causality-task",
    idempotency_key: "verify-causality-task",
    action_type: "verify_root_cause_candidate",
    payload: {
      rootCauseId, candidatePath,
      sourceSha256: createHash("sha256").update(readFileSync(candidatePath)).digest("hex"),
      evidenceLines: [2], testTargetPath,
      failureCode: "repository_tests_failed", baselineFailureEvidence
    }
  });
  mkdirSync("intelligence/github-native/review_required", { recursive: true });
  writeFileSync(join("intelligence/github-native/review_required", rootCauseId + ".json"), JSON.stringify({
    id: rootCauseId, source: "github_native_root_cause_analysis",
    status: "source_defect_confirmed", base_sha: sha,
    reviewed_candidate_path: candidatePath,
    verification_task_id: task.id, failure_code: "repository_tests_failed",
    test_target_path: testTargetPath, failure_evidence: baselineFailureEvidence,
    analysis: { candidate_targets: [{
      path: candidatePath,
      source_sha256: task.payload.sourceSha256,
      evidence_lines: [2]
    }] },
    patch_authorized: false, scope: { allowed_actions: [] }
  }));
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true, JSON.stringify(result.evidence));
  assert.equal(result.evidence.testVerification.status, "test_failure_reproduced");
  assert.equal(result.evidence.causalVerification.status, "causal_link_supported");
  assert.equal(result.evidence.causalVerification.semanticDefectConfirmed, false);
  assert.equal(result.evidence.causalVerification.patchAuthorized, false);
  const saved = JSON.parse(readFileSync(join("intelligence/github-native/review_required", rootCauseId + ".json"), "utf8"));
  assert.equal(saved.candidate_causal_verification.status, "causal_link_supported");
  assert.equal(saved.semantic_defect_confirmed, false);
  assert.equal(saved.patch_authorized, false);
}));

test("unclassified test failures bind an exact source snapshot before repair planning", () => isolated(() => {
  const testTargetPath = "scripts/unclassified-failure.test.mjs";
  const sourceTargetPath = "scripts/unclassified_runtime_source.py";
  writeFileSync(sourceTargetPath, "def unclassified_runtime_source(): return 1;\\n");
  writeFileSync(testTargetPath, 'import test from "node:test";\\nimport assert from "node:assert/strict";\\ntest("reproduces", () => assert.equal(2, 3));\\n');
  const rootCauseKey = "repair_test_verification";
  const failureCodes = ["unclassified_test_failure"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha: sha, rootCauseKey, testTargetPath, sourceTargetPath, failureCodes
  })).digest("hex");
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey, findingCodes: ["recent_github_native_mission_failure"],
      failureCodes, severity: "medium", digest, testTargetPath, sourceTargetPath
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks.length, 2);
  assert.equal(result.evidence.verification.checks[0].path, testTargetPath);
  assert.equal(result.evidence.verification.checks[1].path, sourceTargetPath);
  assert.equal(result.evidence.verification.checks[1].findingCode, "unclassified_test_failure");
  assert.equal(result.evidence.verification.checks[1].verifier, "same_sha_source_identity");
  assert.equal(result.evidence.diagnostic.sourceTargetPath, sourceTargetPath);
}));

test("verifies all targets in a generic diagnostic batch at the shared 40-file cap", () => isolated(() => {
  const targetPaths = Array.from({ length: 40 }, (_, index) =>
    "scripts/generic-batch-" + String(index).padStart(3, "0") + ".mjs");
  targetPaths.forEach((path, index) => writeFileSync(path, "export const value = " + index + ";\\n"));
  const task = makeTask({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: targetPaths, diagnostic: {
      rootCauseKey: "generic_runtime_invariant",
      findingCodes: ["custom_runtime_invariant_failed"],
      severity: "high", digest: "f".repeat(64),
      targetPath: targetPaths[0], targetPaths
    }}
  });
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "confirmed");
  assert.equal(result.evidence.verification.checks.length, 40);
  assert.deepEqual(result.evidence.verification.checks.map(check => check.path), targetPaths);
}));


test("exact-SHA repair-test triage executes TypeScript tests with type stripping", () => isolated(() => {
  const testTargetPath = "scripts/runtime-failure.test.ts";
  writeFileSync(testTargetPath, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'const expected: number = 1;',
    'test("reproduces typed assertion failure", () => assert.equal(expected, 2));',
    ''
  ].join("\n"));
  const task = makeTask({ action_type: "diagnostic_finding_inspection", payload: { paths: [testTargetPath], diagnostic: {
    rootCauseKey: "repair_test_verification", findingCodes: ["recent_github_native_mission_failure"],
    failureCodes: ["isolated_repair_tests_failed"], severity: "medium", testTargetPath, digest: "a".repeat(64)
  }}});
  const result = executeGithubNativeTask(task);
  assert.equal(result.success, true);
  assert.equal(result.evidence.verification.status, "test_failure_reproduced");
  assert.equal(result.evidence.verification.checks[0].path, testTargetPath);
  assert.equal(result.evidence.verification.checks[0].failureClass, "assertion");
}));
