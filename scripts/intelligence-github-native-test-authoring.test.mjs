import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyValidatedNewTestFilePatch, validateNewTestTarget, isBoundedTestAuthoringMission,
  buildSafeIsolatedTestFailureEvidence
} from "./intelligence-github-native-test-authoring.mjs";

const sha = "a".repeat(40);
const target = "scripts/example.test.mjs";
const summary = "Add focused tests for the example module.";
const diff = [
  "--- a/scripts/example.test.mjs", "+++ b/scripts/example.test.mjs", "@@ -0,0 +1,3 @@",
  "+import test from \"node:test\";", "+import assert from \"node:assert/strict\";",
  "+test(\"example contract\", () => assert.equal(1, 1));", ""
].join("\n");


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
  assert.match(evidence.stderrTail, /\\[redacted\\]/);
  assert.doesNotMatch(evidence.stderrTail, /abcdefghijklmnopqrstuvwxyz1234567890/);
  assert.equal(evidence.exitCode, 1);
  assert.equal(evidence.summary.failed, 1);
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
  assert.equal(isBoundedTestAuthoringMission({ ...mission, status: "awaiting_merge" }), false);
  assert.equal(isBoundedTestAuthoringMission({ ...mission, scope: { ...mission.scope, source_target_path: "scripts/other.mjs" } }), false);
});
