import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRecentGithubNativeFailures } from "./intelligence-github-native-failure-diagnostics.mjs";

const CURRENT_SHA = "a".repeat(40);
const OLD_SHA = "b".repeat(40);
const NOW = Date.parse("2026-12-21T00:30:00.000Z");

function failedMission(id, baseSha) {
  return {
    id,
    ...(baseSha === undefined ? {} : { base_sha: baseSha }),
    created_at: "2026-12-21T00:00:00.000Z",
    outcome: { error: "isolated_repository_tests_not_verified_pass" }
  };
}

test("recent failures from a different known base SHA remain inventoried but do not poison current health", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: failedMission("old-revision-failure", OLD_SHA) },
    { mission: failedMission("current-revision-failure", CURRENT_SHA) }
  ], { nowMs: NOW, currentBaseSha: CURRENT_SHA });

  assert.equal(result.recordsInspected, 2);
  assert.equal(result.recordsStaleBaseSha, 1);
  assert.deepEqual(result.staleBaseFailureCountsByCode, { isolated_repair_tests_failed: 1 });
  assert.deepEqual(result.staleBaseFailures, [{
    missionId: "old-revis",
    failedChecks: ["isolated_repair_tests_failed"]
  }]);
  assert.equal(result.recordsWithRecognizedFailure, 1);
  assert.deepEqual(result.failures.map(item => item.missionId), ["current-"]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].failureCode, "isolated_repair_tests_failed");
});

test("missing or malformed mission base SHA stays conservatively active", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: failedMission("missing-sha", undefined) },
    { mission: failedMission("malformed-sha", "not-a-commit") }
  ], { nowMs: NOW, currentBaseSha: CURRENT_SHA });

  assert.equal(result.recordsStaleBaseSha, 0);
  assert.equal(result.recordsWithRecognizedFailure, 2);
  assert.equal(result.findings.length, 2);
});

test("without a verified current base SHA, no recent failure is suppressed", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: failedMission("old-revision-failure", OLD_SHA) }
  ], { nowMs: NOW });

  assert.equal(result.recordsStaleBaseSha, 0);
  assert.equal(result.recordsWithRecognizedFailure, 1);
  assert.equal(result.findings.length, 1);
});
