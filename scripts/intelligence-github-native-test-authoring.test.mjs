import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { MAX_TEST_AUTHORING_SOURCE_BYTES } from "./intelligence-patch-generation-service.mjs";
import { join } from "node:path";
import {
  applyValidatedNewTestFilePatch, validateNewTestTarget, isBoundedTestAuthoringMission, buildDeterministicPythonStaticContractTest, buildDeterministicJavaScriptStaticSourceContractTest, buildIsolatedPythonTestCommand,
  validatePythonTestContent, generateTestAuthoringArtifact,
  buildSafeIsolatedTestFailureEvidence, extractSafeIsolatedTestFailureEvidence, attachSafeIsolatedTestOutput, normalizeNodeTestImports,
  executeNextGithubNativeTestAuthoring, canAttemptSyntaxCorrection, buildSyntaxCorrectionObjective, buildAssertionCorrectionObjective, shouldAttemptTestAuthoringCorrection, canAttemptBoundedTestCorrection
} from "./intelligence-github-native-test-authoring.mjs";

const sha = "a".repeat(40);
const target = "scripts/example.test.mjs";
const summary = "Add focused tests for the example module.";
const diff = [
  "--- a/scripts/example.test.mjs", "+++ b/scripts/example.test.mjs", "@@ -0,0 +1,3 @@",
  "+import test from \"node:test\";", "+import assert from \"node:assert/strict\";",
  "+test(\"example contract\", () => assert.equal(1, 1));", ""
].join("\n");


test("test-authoring source ceiling covers the largest first-party Python source", () => {
  assert.equal(MAX_TEST_AUTHORING_SOURCE_BYTES, 512 * 1024);
  assert.ok(MAX_TEST_AUTHORING_SOURCE_BYTES > 264916);
});

test("builds deterministic Python AST source-contract tests without Workers AI", () => {
  const sourcePath = "ai-singer/dataset_audit.py";
  const targetPath = "ai-singer/test_dataset_audit.py";
  const sourceContent = [
    "class DatasetAuditError(ValueError):",
    "    pass",
    "",
    "def audit_dataset(path):",
    "    return {}",
    "",
    "def main():",
    "    return 0",
    "",
    "def _private_helper():",
    "    return None"
  ].join("\n");
  const generated = buildDeterministicPythonStaticContractTest({ sourceContent, sourcePath, targetPath });
  assert.equal(generated.ok, true);
  assert.deepEqual(generated.publicDeclarations, ["DatasetAuditError", "audit_dataset", "main"]);
  assert.match(generated.content, /ast\.parse/);
  assert.match(generated.content, /EXPECTED_PUBLIC_DECLARATIONS/);
  assert.match(generated.content, /dataset_audit\.py/);
  assert.doesNotMatch(generated.content, /import dataset_audit|from dataset_audit/);
  const applied = applyValidatedNewTestFilePatch({
    baseSha: sha, expectedBaseSha: sha, targetPath,
    summary: generated.summary, diff: generated.diff
  });
  assert.equal(applied.ok, true);
  assert.match(applied.content, /test_public_top_level_api_is_stable/);
});


test("builds and executes deterministic JavaScript static-source contract tests without importing the source", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-javascript-static-contract-"));
  try {
    const directory = join(root, "scripts");
    mkdirSync(directory, { recursive: true });
    const sourcePath = "scripts/static_worker.mjs";
    const targetPath = "scripts/static_worker.test.mjs";
    const sourceContent = "globalThis.__source_module_must_not_execute = true;\nfunction internalHelper() { return 7; }\n";
    writeFileSync(join(root, sourcePath), sourceContent, "utf8");
    const generated = buildDeterministicJavaScriptStaticSourceContractTest({ sourceContent, sourcePath, targetPath });
    assert.equal(generated.ok, true);
    assert.match(generated.content, /node:child_process/);
    assert.match(generated.content, /--check/);
    assert.ok(generated.content.includes("hasExports"));
    assert.ok(generated.content.includes("source remains a non-empty, non-exporting JavaScript module"));
    assert.ok(generated.content.includes("source passes Node syntax validation without executing module code"));
    assert.doesNotMatch(generated.content, /import .*static_worker/);
    const applied = applyValidatedNewTestFilePatch({
      baseSha: sha, expectedBaseSha: sha, targetPath,
      summary: generated.summary, diff: generated.diff
    });
    assert.equal(applied.ok, true);
    writeFileSync(join(root, targetPath), applied.content, "utf8");
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", targetPath], {
      cwd: root, encoding: "utf8", timeout: 15000
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, String(result.stdout || "") + String(result.stderr || ""));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("deterministic JavaScript static-source generator rejects exports, wrong targets, and empty sources", () => {
  assert.equal(buildDeterministicJavaScriptStaticSourceContractTest({
    sourceContent: "export function run() {}\n",
    sourcePath: "scripts/exported.mjs", targetPath: "scripts/exported.test.mjs"
  }).code, "deterministic_javascript_contract_exports_not_supported");
  assert.equal(buildDeterministicJavaScriptStaticSourceContractTest({
    sourceContent: "function run() {}\n",
    sourcePath: "scripts/run.mjs", targetPath: "scripts/other.test.mjs"
  }).ok, false);
  assert.equal(buildDeterministicJavaScriptStaticSourceContractTest({
    sourceContent: "  \n",
    sourcePath: "scripts/run.mjs", targetPath: "scripts/run.test.mjs"
  }).code, "deterministic_javascript_contract_source_empty");
});

test("executes a generated Python static-contract test through the isolated loader", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-loader-integration-"));
  try {
    const directory = join(root, "ai-singer");
    mkdirSync(directory, { recursive: true });
    const sourcePath = "ai-singer/speaker_encoder.py";
    const targetPath = "ai-singer/test_speaker_encoder.py";
    const sourceContent = "def build_speaker_encoder():\n    return None\n";
    writeFileSync(join(root, sourcePath), sourceContent, "utf8");
    const generated = buildDeterministicPythonStaticContractTest({ sourceContent, sourcePath, targetPath });
    assert.equal(generated.ok, true);
    const applied = applyValidatedNewTestFilePatch({
      baseSha: sha, expectedBaseSha: sha, targetPath,
      summary: generated.summary, diff: generated.diff
    });
    assert.equal(applied.ok, true);
    writeFileSync(join(root, targetPath), applied.content, "utf8");
    const command = buildIsolatedPythonTestCommand(targetPath);
    const result = spawnSync("sh", ["-c", command], { cwd: root, encoding: "utf8", timeout: 15000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, String(result.stdout || "") + String(result.stderr || ""));
    assert.match(result.stdout, /Ran 2 tests?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loads nested Python test modules explicitly without unittest discovery path ambiguity", () => {
  for (const targetPath of [
    "ai-singer/test_speaker_encoder.py",
    "engine/test_model_policy.py",
    "scripts/test_import_additional_instruments.py"
  ]) {
    const command = buildIsolatedPythonTestCommand(targetPath);
    assert.equal(typeof command, "string");
    assert.match(command, /spec_from_file_location/);
    assert.match(command, /loadTestsFromModule/);
    assert.match(command, /sys\.path\.insert/);
    assert.match(command, /no_python_tests_discovered/);
    assert.match(command, /sys\.dont_write_bytecode = True/);
    assert.match(command, /PYTHON_TEST_DISCOVERED_CASES/);
    assert.doesNotMatch(command, /unittest discover/);
  }
  assert.equal(buildIsolatedPythonTestCommand("src/test_unapproved.py"), null);
  assert.equal(buildIsolatedPythonTestCommand("ai-singer/test_not_python.mjs"), null);
});

test("uses deterministic Python AST tests before Workers AI for simple modules", async () => {
  const sourcePath = "ai-singer/speaker_encoder.py";
  const targetPath = "ai-singer/test_speaker_encoder.py";
  const sourceContent = [
    "def build_speaker_encoder(mel_bins=100):",
    "    if mel_bins < 1:",
    "        raise ValueError('mel_bins must be positive')",
    "    return None"
  ].join("\n");
  let aiCalls = 0;
  const outcome = await generateTestAuthoringArtifact({
    baseSha: sha, objective: "Add source contract tests", sourcePath, targetPath, sourceContent,
    generateAIProposal: async () => { aiCalls++; throw new Error("AI should not be called"); }
  });
  assert.equal(aiCalls, 0);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.aiRequired, false);
  assert.equal(outcome.generated.executionMode, "deterministic_no_ai");
  assert.match(outcome.applied.content, /import ast/);
  assert.equal(validatePythonTestContent(outcome.applied.content), true);
  assert.equal(validatePythonTestContent("import test from 'node:test';"), false);
});



test("routes explicitly deterministic Python test missions without Workers AI", async () => {
  let aiCalls = 0;
  const outcome = await generateTestAuthoringArtifact({
    baseSha: sha,
    objective: "Add deterministic Python source contracts",
    sourcePath: "ai-singer/phoneme_timing.py",
    targetPath: "ai-singer/test_phoneme_timing.py",
    sourceContent: "def calculate_timing():\n    return []\n",
    authoringMode: "deterministic_no_ai_static_contract",
    requiresAI: false,
    generateAIProposal: async () => { aiCalls++; throw new Error("AI must not be called"); }
  });
  assert.equal(aiCalls, 0);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.aiRequired, false);
  assert.equal(outcome.generated.executionMode, "deterministic_no_ai");
  assert.equal(outcome.generated.authoringMode, "deterministic_no_ai_static_contract");
  assert.ok(outcome.applied.content.includes("ast.parse"));
  await assert.rejects(() => generateTestAuthoringArtifact({
    baseSha: sha, sourcePath: "ai-singer/phoneme_timing.py",
    targetPath: "ai-singer/test_phoneme_timing.py",
    sourceContent: "def calculate_timing():\n    return []\n",
    authoringMode: "deterministic_no_ai_static_contract", requiresAI: true
  }), /deterministic_python_contract_requires_ai_disabled/);
});

test("routes explicitly deterministic JavaScript test missions without Workers AI", async () => {
  let aiCalls = 0;
  const outcome = await generateTestAuthoringArtifact({
    baseSha: sha,
    objective: "Add a safe static source contract",
    sourcePath: "scripts/static_worker.mjs",
    targetPath: "scripts/static_worker.test.mjs",
    sourceContent: "function internalHelper() { return 7; }\n",
    authoringMode: "deterministic_no_ai_static_source_contract",
    requiresAI: false,
    generateAIProposal: async () => { aiCalls++; throw new Error("AI must not be called"); }
  });
  assert.equal(aiCalls, 0);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.aiRequired, false);
  assert.equal(outcome.generated.executionMode, "deterministic_no_ai");
  assert.equal(outcome.generated.authoringMode, "deterministic_no_ai_static_source_contract");
  assert.match(outcome.applied.content, /source passes Node syntax validation/);
  await assert.rejects(() => generateTestAuthoringArtifact({
    baseSha: sha, sourcePath: "scripts/static_worker.mjs",
    targetPath: "scripts/static_worker.test.mjs",
    sourceContent: "function internalHelper() { return 7; }\n",
    authoringMode: "deterministic_no_ai_static_source_contract", requiresAI: true
  }), /deterministic_javascript_contract_requires_ai_disabled/);
});

test("rejects JavaScript test content returned for a Python target", async () => {
  const targetPath = "ai-singer/test_encoder.py";
  const sourcePath = "ai-singer/encoder.py";
  const diff = [
    "--- a/" + targetPath, "+++ b/" + targetPath, "@@ -0,0 +1,2 @@",
    "+import test from 'node:test';",
    "+test('wrong language', () => {});", ""
  ].join("\n");
  await assert.rejects(() => generateTestAuthoringArtifact({
    baseSha: sha, objective: "Generate a Python test", sourcePath, targetPath,
    sourceContent: "x = 1\n",
    generateAIProposal: async () => ({ ok: true, artifact: { summary: "Add Python unit tests for the encoder module", diff } })
  }), /generated_python_test_contract_invalid/);
});

test("deterministic Python static-contract fallback rejects ambiguous or unsafe inputs", () => {
  assert.equal(buildDeterministicPythonStaticContractTest({
    sourceContent: "x = 1\n", sourcePath: "ai-singer/no_api.py", targetPath: "ai-singer/test_no_api.py"
  }).ok, false);
  assert.equal(buildDeterministicPythonStaticContractTest({
    sourceContent: "def run(): pass\n", sourcePath: "scripts/other.py", targetPath: "ai-singer/test_no_api.py"
  }).ok, false);
  assert.equal(buildDeterministicPythonStaticContractTest({
    sourceContent: "def run(): pass\n", sourcePath: "ai-singer/run.py", targetPath: "scripts/test_run.py"
  }).ok, false);
});

test("preserves bounded failure evidence while redacting credentials", () => {
  const evidence = buildSafeIsolatedTestFailureEvidence({
    status: 1,
    stderr: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz1234567890"
  }, {
    valid: true,
    passed: false,
    summary: { total: 1, passed: 0, failed: 1 },
    failureClass: "assertion",
    failedTests: ["public contract rejects invalid input", "token=do-not-show"]
  });
  assert.equal(evidence.failureClass, "assertion");
  assert.deepEqual(evidence.failedTests, ["public contract rejects invalid input"]);
  assert.match(evidence.stderrTail, /\[redacted\]/);
  assert.doesNotMatch(evidence.stderrTail, /abcdefghijklmnopqrstuvwxyz1234567890/);
  assert.equal(evidence.exitCode, 1);
  assert.equal(evidence.summary.failed, 1);
});

test("preserves useful failure tails beyond the former 700-character limit", () => {
  const longOutput = "x".repeat(2200) + "ROOT_CAUSE_ASSERTION_DETAILS";
  const evidence = buildSafeIsolatedTestFailureEvidence({ status: 1, stderr: longOutput }, {
    valid: false, passed: false, failureClass: "assertion"
  });
  assert.equal(evidence.stderrTail.length, 2000);
  assert.match(evidence.stderrTail, /ROOT_CAUSE_ASSERTION_DETAILS$/);
});

test("redacts credentials before applying the bounded tail", () => {
  const credential = "github_pat_" + "a".repeat(40);
  const evidence = buildSafeIsolatedTestFailureEvidence({ status: 1, stderr: "x".repeat(2100) + credential }, {});
  assert.doesNotMatch(evidence.stderrTail, /github_pat_/);
  assert.match(evidence.stderrTail, /\[redacted\]/);
  assert.ok(evidence.stderrTail.length <= 2000);
});

test("keeps structured isolated failure evidence out of the truncated error string", () => {
  const evidence = buildSafeIsolatedTestFailureEvidence({ status: 1, stderr: "x".repeat(1200) + "actual-root-cause" }, {
    valid: false, passed: false, failureClass: "assertion",
    summary: { total: 1, passed: 0, failed: 1 }
  });
  const recovered = extractSafeIsolatedTestFailureEvidence({
    message: "isolated_new_test_not_verified_pass:" + JSON.stringify(evidence)
  });
  assert.equal(recovered.failureClass, "assertion");
  assert.match(recovered.stderrTail, /actual-root-cause$/);
  assert.equal(extractSafeIsolatedTestFailureEvidence(new Error("unrelated_failure")), null);
});

test("accepts only a pure new-file addition bound to the exact base SHA", () => {
  const result = applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff });
  assert.equal(result.ok, true);
  assert.match(result.content, /node:test/);
  assert.equal(result.additions, 3);
  assert.equal(result.deletions, 0);
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: "b".repeat(40), expectedBaseSha: sha, targetPath: target, summary, diff }).code, "stale_base_sha");
});

test("rejects context lines, deletions, wrong paths, and non-test files", () => {
  const context = diff.replace("+import test", " import test");
  const deletion = diff.replace("+import test", "-import test");
  assert.notEqual(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: context }).ok, true);
  assert.notEqual(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: deletion }).ok, true);
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: "scripts/example.mjs", summary, diff }).ok, false);
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: "scripts/../escape.test.mjs", summary, diff }).ok, false);
});

test("validates absent target and rejects overwrite or symlinked parents", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-new-test-target-"));
  try {
    mkdirSync(join(root, "scripts"));
    assert.equal(validateNewTestTarget(root, target).ok, true);
    writeFileSync(join(root, target), "existing");
    assert.equal(validateNewTestTarget(root, target).code, "test_target_already_exists");
    rmSync(join(root, target));
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(root, "scripts", "linked"));
    assert.equal(validateNewTestTarget(root, "scripts/linked/escape.test.mjs").ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("accepts only explicitly scoped test-authoring missions", () => {
  const mission = {
    mode: "bounded_test_authoring", status: "queued", ai_required: true,
    scope: { lane: "test_authoring", test_target_path: target, source_target_path: "scripts/example.mjs", allowed_actions: ["propose_code_patch"] }
  };
  assert.equal(isBoundedTestAuthoringMission(mission), true);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, scope: { ...mission.scope, test_target_path: "worker.js" } }), false);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, ai_required: false }), false);
  const deterministicPythonMission = {
    ...mission, ai_required: false, authoring_mode: "deterministic_no_ai_static_contract",
    scope: {
      ...mission.scope, source_target_path: "scripts/import-additional-instruments.py",
      test_target_path: "scripts/test_import_additional_instruments.py",
      deterministic_python_static_contract: true
    }
  };
  assert.equal(isBoundedTestAuthoringMission(deterministicPythonMission), true);
  assert.equal(isBoundedTestAuthoringMission({
    ...deterministicPythonMission,
    scope: { ...deterministicPythonMission.scope, deterministic_python_static_contract: false }
  }), false);
  const deterministicJavaScriptMission = {
    ...mission, ai_required: false,
    authoring_mode: "deterministic_no_ai_static_source_contract",
    scope: {
      ...mission.scope, source_target_path: "scripts/intelligence-agent.mjs",
      test_target_path: "scripts/intelligence-agent.test.mjs",
      deterministic_static_source_contract: true, source_has_exports: false
    }
  };
  assert.equal(isBoundedTestAuthoringMission(deterministicJavaScriptMission), true);
  assert.equal(isBoundedTestAuthoringMission({
    ...deterministicJavaScriptMission,
    scope: { ...deterministicJavaScriptMission.scope, deterministic_static_source_contract: false }
  }), false);
  assert.equal(isBoundedTestAuthoringMission({
    ...deterministicJavaScriptMission,
    scope: { ...deterministicJavaScriptMission.scope, source_target_path: "scripts/other.mjs" }
  }), false);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, status: "awaiting_merge" }), false);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, scope: { ...mission.scope, source_target_path: "scripts/other.mjs" } }), false);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, scope: { ...mission.scope, source_target_path: "scripts/intelligence-agent.mjs", test_target_path: "scripts/intelligence-agent.test.mjs" } }), true);
  const pythonMission = {
    ...mission,
    scope: {
      ...mission.scope,
      test_target_path: "scripts/test_import_additional_instruments.py",
      source_target_path: "scripts/import-additional-instruments.py"
    }
  };
  assert.equal(isBoundedTestAuthoringMission(pythonMission), true);
  assert.equal(isBoundedTestAuthoringMission({
    ...pythonMission,
    scope: { ...pythonMission.scope, source_target_path: "scripts/import-recorded-instruments.py" }
  }), false);
  const aiSingerMission = {
    ...mission,
    scope: {
      ...mission.scope,
      test_target_path: "ai-singer/test_dataset_audit.py",
      source_target_path: "ai-singer/dataset_audit.py"
    }
  };
  assert.equal(isBoundedTestAuthoringMission(aiSingerMission), true);
  const engineMission = {
    ...mission,
    scope: {
      ...mission.scope,
      test_target_path: "engine/test_model_policy.py",
      source_target_path: "engine/model_policy.py"
    }
  };
  assert.equal(isBoundedTestAuthoringMission(engineMission), true);
  assert.equal(isBoundedTestAuthoringMission({
    ...aiSingerMission,
    scope: { ...aiSingerMission.scope, source_target_path: "ai-singer/other_dataset.py" }
  }), false);
});


test("normalizes missing node:test imports for generated describe and it suites", () => {
  const result = normalizeNodeTestImports(
    'import assert from "node:assert/strict";\n' +
    'describe("contract", () => { it("works", () => assert.equal(1, 1)); });\n'
  );
  assert.equal(result.changed, true);
  assert.deepEqual(result.addedImports, ['import { describe, it } from "node:test";']);
  assert.match(result.content, /import \{ describe, it \} from "node:test";/);
  assert.match(result.content, /describe\("contract"/);
});

test("normalizes test() imports and repairs a non-callable named assert import", () => {
  const result = normalizeNodeTestImports(
    'import { assert } from "node:assert/strict";\n' +
    'test("contract", () => assert(true));\n'
  );
  assert.equal(result.correctedAssertImport, true);
  assert.deepEqual(result.addedImports, ['import { test } from "node:test";']);
  assert.match(result.content, /import assert from "node:assert\/strict";/);
  assert.match(result.content, /import \{ test \} from "node:test";/);
});

test("does not duplicate already imported Node test APIs and is idempotent", () => {
  const source = 'import { test } from "node:test";\n' +
    'import assert from "node:assert/strict";\n' +
    'test("contract", () => assert.equal(1, 1));\n';
  const first = normalizeNodeTestImports(source);
  const second = normalizeNodeTestImports(first.content);
  assert.equal(first.changed, false);
  assert.equal(second.changed, false);
  assert.deepEqual(second.addedImports, []);
});


test("does not claim or fail stale queued test-authoring missions", async () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-stale-test-authoring-"));
  try {
    process.chdir(root);
    mkdirSync("intelligence/github-native/queue", { recursive: true });
    const staleMission = {
      id: "evolution-stale", mode: "bounded_test_authoring", status: "queued",
      ai_required: true, base_sha: "a".repeat(40),
      scope: {
        lane: "test_authoring", test_target_path: "scripts/example.test.mjs",
        source_target_path: "scripts/example.mjs", allowed_actions: ["propose_code_patch"]
      }
    };
    writeFileSync("intelligence/github-native/queue/stale.json", JSON.stringify(staleMission));
    const result = await executeNextGithubNativeTestAuthoring({ baseSha: "b".repeat(40) });
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "no_current_base_test_authoring_mission");
    assert.equal(result.stale_queued_missions, 1);
    const stillQueued = JSON.parse((await import("node:fs")).readFileSync("intelligence/github-native/queue/stale.json", "utf8"));
    assert.equal(stillQueued.status, "queued", "stale mission history is preserved");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});
test("reattaches redacted Docker output after the metadata-only test summary", () => {
  const tap = [
    "# Subtest: response rejects oversized body",
    "not ok 1 - response rejects oversized body",
    "  failureType: 'testCodeFailure'",
    "  error: 'Response exceeded the configured byte limit.'",
    "1..1", "# tests 1", "# pass 0", "# fail 1", "# cancelled 0", "# skipped 0",
    "# todo 0", "# duration_ms 8"
  ].join("\n");
  const evidence = attachSafeIsolatedTestOutput({
    valid: true, passed: false, failureClass: "assertion",
    failedTests: ["response rejects oversized body"],
    summary: { total: 1, passed: 0, failed: 1 }
  }, {
    status: 1, stdout: tap,
    stderr: "Authorization: Bearer github_pat_" + "a".repeat(40)
  });
  assert.match(evidence.stdoutTail, /Response exceeded the configured byte limit/);
  assert.match(evidence.stderrTail, /\[redacted\]/);
  assert.doesNotMatch(evidence.stderrTail, /github_pat_/);
  assert.equal(evidence.summary.failed, 1);
});

test("passes concrete TAP assertion failures into the bounded correction objective", () => {
  const tap = [
    "# Subtest: exact_css_import_not_found",
    "not ok 1 - exact_css_import_not_found",
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected an error'",
    "# Subtest: created_css_content_invalid",
    "not ok 2 - created_css_content_invalid",
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected an error'",
    "1..2", "# tests 2", "# pass 0", "# fail 2", "# cancelled 0", "# skipped 0",
    "# todo 0", "# duration_ms 12"
  ].join("\n");
  const objective = buildAssertionCorrectionObjective("Cover the CSS validator CLI contract", {
    failedTests: ["exact_css_import_not_found", "created_css_content_invalid"],
    stdoutTail: tap,
    sourceContent: 'function fail(code) { process.stderr.write(code + "\n"); process.exitCode = 1; }'
  });
  assert.ok(objective.length <= 780);
  assert.match(objective, /inspect the source and exact failures/i);
  assert.match(objective, /edit only the new test file/i);
  assert.match(objective, /never source/);
  assert.match(objective, /process\.exitCode/);
  assert.match(objective, /child process/i);
  assert.match(objective, /exit status and stderr/i);
  assert.ok(objective.includes("assert.rejects"));
  assert.match(objective, /never weaken, delete, skip/);
  assert.doesNotMatch(objective, /readBoundedResponse/);
  assert.doesNotMatch(objective, /Content-Length <= maxBytes/);

  const longObjective = buildAssertionCorrectionObjective("x".repeat(800), {});
  assert.ok(longObjective.length <= 780);
  assert.match(longObjective, /derive expected behavior from the supplied source/i);
  assert.match(longObjective, /never source/);
  assert.match(longObjective, /never weaken, delete, skip/);
});



test("adds a strict Node assert API contract to AI-authored JavaScript test requests", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const sourceContent = "export function example(value) { return Boolean(value); }\n";
  const diff = [
    "--- a/" + targetPath, "+++ b/" + targetPath, "@@ -0,0 +1,3 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+test("example contract", () => assert.ok(true));', ""
  ].join("\n");
  let request;
  const outcome = await generateTestAuthoringArtifact({
    baseSha: sha, objective: "Add focused tests for the example module. ".repeat(50),
    sourcePath, targetPath, sourceContent,
    generateAIProposal: async value => {
      request = value;
      return { ok: true, artifact: { summary: "Add focused example tests", diff } };
    }
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.aiRequired, true);
  assert.ok(request.objective.length <= 800);
  assert.match(request.objective, /built-in node:test and node:assert\/strict APIs/);
  assert.match(request.objective, /Do not use Chai, Jest, Mocha, expect, or assert\.notOk/);
  assert.match(request.objective, /assert\.ok\(!condition\)/);
});



test("allows one bounded correction for the exact unsupported Node assert.notOk runtime error", () => {
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "type_error",
    stdoutTail: "TypeError: assert.notOk is not a function"
  }), true);
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "type_error",
    stdoutTail: "TypeError: unrelated runtime failure"
  }), false);
  const objective = buildAssertionCorrectionObjective("Add focused Node.js tests", {
    stdoutTail: "not ok 1 - negative contract\n  error: 'assert.notOk is not a function'",
    sourceContent: "export function isEnabled(value) { return Boolean(value); }"
  });
  assert.match(objective, /node:assert\/strict/);
  assert.match(objective, /assert\.notOk/);
  assert.match(objective, /assert\.ok\(!condition\)/);
});

test("allows one correction for the known bounded-response test fixture failure only", () => {
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "assertion",
    stderrTail: "AssertionError"
  }), true);
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "test_failure_unclassified",
    stdoutTail: "Error: Response exceeded the configured byte limit."
  }), true);
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "test_failure_unclassified",
    stdoutTail: "ReferenceError: unexpected runtime failure"
  }), false);
  assert.equal(shouldAttemptTestAuthoringCorrection({
    failureClass: "syntax",
    stderrTail: "SyntaxError"
  }), false);
});

test("allows one syntax correction after a cross-SHA generation retry", () => {
  const syntaxEvidence = { failureClass: "syntax" };
  assert.equal(canAttemptSyntaxCorrection({
    evidence: syntaxEvidence,
    correctionUsed: false
  }), true, "a prior ai_request_attempt does not consume the separate syntax-correction budget");
  assert.equal(canAttemptSyntaxCorrection({
    evidence: syntaxEvidence,
    correctionUsed: true
  }), false, "the correction remains one-shot");
  assert.equal(canAttemptSyntaxCorrection({
    evidence: { failureClass: "assertion" },
    correctionUsed: false
  }), false, "assertion failures use their separate evidence-based correction policy");
});

test("builds a bounded syntax-only correction objective without exposing arbitrary output", () => {
  const objective = buildSyntaxCorrectionObjective("Add focused regression tests.", {
    stderrTail: [
      "/workspace/scripts/example.test.mjs:6",
      "  const bad = /unterminated;",
      "SyntaxError: Invalid regular expression: missing /"
    ].join("\n")
  });
  assert.match(objective, /one bounded syntax-correction attempt/i);
  assert.match(objective, /generated test line 6/);
  assert.ok(objective.includes("Invalid regular expression: missing /"));
  assert.match(objective, /Do not copy source statements into regular-expression literals/);
  assert.ok(objective.length <= 780);
});
 
test("keeps mandatory syntax-correction safety rules with an oversized mission objective", () => {
  const objective = buildSyntaxCorrectionObjective("MISSION_CONTEXT ".repeat(200), {
    stderrTail: "x".repeat(500) + "SyntaxError: Invalid regular expression: missing /"
  });
  assert.ok(objective.length <= 780);
  assert.match(objective, /One bounded syntax-correction attempt only/);
  assert.match(objective, /Do not copy source statements into regular-expression literals/);
  assert.match(objective, /Preserve the original test objective and all test-authoring restrictions/);
  assert.match(objective, /never modify source files/);
  assert.match(objective, /weaken, remove, or skip meaningful assertions/);
});


test("allows one bounded correction after a cross-SHA retry and persists its independent budget", () => {
  const evidence = {
    failureClass: "test_failure_unclassified",
    stderrTail: "Response exceeded the configured byte limit."
  };
  assert.equal(shouldAttemptTestAuthoringCorrection(evidence), true);
  assert.equal(canAttemptBoundedTestCorrection({
    mission: { ai_request_attempt: 1, ai_correction_used: false }, evidence
  }), true, "a prior cross-SHA retry must not consume the correction budget");
  assert.equal(canAttemptBoundedTestCorrection({
    mission: { ai_request_attempt: 1, ai_correction_used: true, ai_correction_version: "failure-evidence-v4" }, evidence
  }), false, "a persisted correction under the current policy must not replay after interruption");
  assert.equal(canAttemptBoundedTestCorrection({
    mission: { ai_request_attempt: 1, ai_correction_used: true, ai_correction_version: "legacy-v1" }, evidence
  }), true, "a correction consumed under an older evidence policy must not block the new policy budget");
  assert.equal(canAttemptBoundedTestCorrection({
    mission: { ai_request_attempt: 0 }, evidence, correctionUsed: true
  }), false, "an active assertion correction cannot be replayed");
  assert.equal(canAttemptBoundedTestCorrection({
    mission: {
      ai_request_attempt: 1,
      ai_correction_used: true,
      ai_correction_version: "failure-evidence-v4",
      ai_syntax_correction_used: true,
      ai_assertion_correction_used: false
    }, evidence
  }), true, "a syntax correction must not consume the separate assertion-correction budget");
  assert.equal(canAttemptBoundedTestCorrection({
    mission: {
      ai_request_attempt: 2,
      ai_correction_used: true,
      ai_correction_version: "failure-evidence-v4",
      ai_syntax_correction_used: true,
      ai_assertion_correction_used: true
    }, evidence
  }), false, "the assertion-correction budget remains one-shot");
});

test("repairs exactly one omitted addition marker without relaxing add-only validation", () => {
  const malformed = diff.replace("+test(", "test(");
  const result = applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: malformed });
  assert.equal(result.ok, true);
  assert.equal(result.canonicalizedLines, 1);
  assert.match(result.content, /test\("example contract"/);
  assert.equal(result.additions, 3);
  const noTerminalNewline = malformed.replace(/\n$/, "");
  const noTerminalNewlineResult = applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: noTerminalNewline });
  assert.equal(noTerminalNewlineResult.ok, true, "a missing terminal newline is normalized only after exact single-line add-only validation");
  assert.equal(noTerminalNewlineResult.canonicalizedLines, 1);
  const twoMissing = malformed.replace("+import assert", "import assert");
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: twoMissing }).ok, false);
  const context = malformed.replace("test(\"example contract", " test(\"example contract");
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: context }).ok, false);
  const deletion = malformed.replace("test(\"example contract", "-test(\"example contract");
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: deletion }).ok, false);
  const wrongCount = malformed.replace("@@ -0,0 +1,3 @@", "@@ -0,0 +1,4 @@");
  assert.equal(applyValidatedNewTestFilePatch({ baseSha: sha, expectedBaseSha: sha, targetPath: target, summary, diff: wrongCount }).ok, false);
});


test("does not append the Node assertion contract twice to a bounded correction objective", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const sourceContent = "export function example(value) { return Boolean(value); }\n";
  const diff = [
    "--- a/" + targetPath, "+++ b/" + targetPath, "@@ -0,0 +1,3 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+test("example contract", () => assert.ok(true));', ""
  ].join("\n");
  const correctionObjective = buildAssertionCorrectionObjective("Add focused tests for the example module.", {
    stdoutTail: "not ok 1 - negative contract\n  error: 'assert.notOk is not a function'",
    sourceContent
  });
  let request;
  const outcome = await generateTestAuthoringArtifact({
    baseSha: sha, objective: correctionObjective,
    sourcePath, targetPath, sourceContent,
    generateAIProposal: async value => {
      request = value;
      return { ok: true, artifact: { summary: "Correct the Node assertion API", diff } };
    }
  });
  assert.equal(outcome.ok, true);
  assert.equal(request.objective, correctionObjective.trim());
  assert.ok(request.objective.length <= 800);
  assert.equal((request.objective.match(/Node's node:assert\/strict API/g) || []).length, 1);
});
