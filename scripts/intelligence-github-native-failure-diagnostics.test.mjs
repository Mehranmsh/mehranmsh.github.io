import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRecentGithubNativeFailures, readRecentGithubNativeFailures } from "./intelligence-github-native-failure-diagnostics.mjs";

test("recent failed missions produce bounded allowlisted findings only", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "12345678-secret-suffix",
      created_at: "2026-12-09T03:00:00.000Z",
      objective: "private objective must not escape",
      outcome: {
        failed_checks: ["wrangler_parse", "path_exists:worker.js", "unknown-private-check"],
        error: "secret token must not escape"
      }
    }
  }], { nowMs: Date.parse("2026-12-09T04:00:00.000Z") });
  assert.deepEqual(result.failures, [{
    missionId: "12345678",
    failedChecks: ["critical_path_missing", "wrangler_config_parse_failed"]
  }]);
  assert.equal(result.findings[0].severity, "high");
  assert.equal(JSON.stringify(result).includes("private objective"), false);
  assert.equal(JSON.stringify(result).includes("secret token"), false);
  assert.equal(JSON.stringify(result).includes("unknown-private-check"), false);
});

test("stale records, future records, and unrecognized checks do not create findings", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: { id: "old", created_at: "2026-12-07T00:00:00.000Z", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "future", created_at: "2026-12-10T00:00:00.000Z", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "unknown", created_at: "2026-12-09T03:00:00.000Z", outcome: { failed_checks: ["raw-provider-error"] } } }
  ], { nowMs: Date.parse("2026-12-09T04:00:00.000Z") });
  assert.deepEqual(result.findings, []);
  assert.equal(result.recordsInspected, 3);
});

test("check names are mapped only through explicit safe allowlists", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "abcdefgh",
      created_at: "2026-12-09T03:30:00.000Z",
      outcome: { checks: [
        { name: "path_exists:worker.js", passed: false },
        { name: "path_exists:../../secrets", passed: false },
        { name: "bounded_repair_executor", passed: false },
        { name: "no_minute_level_cron", passed: false }
      ] }
    }
  }], { nowMs: Date.parse("2026-12-09T04:00:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, [
    "bounded_repair_executor_unavailable",
    "critical_path_missing",
    "worker_minute_cron_detected"
  ]);
});


test("bounded repair runner error codes create safe recent-failure findings", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "repair123-secret",
      created_at: "2026-12-09T21:05:19.154Z",
      objective: "private repair objective",
      outcome: { success: false, error: "isolated_repository_tests_not_verified_pass" }
    } },
    { mission: {
      id: "unknown12",
      created_at: "2026-12-09T21:16:40.715Z",
      outcome: { success: false, error: "raw-token-or-private-provider-detail" }
    } }
  ], { nowMs: Date.parse("2026-12-09T23:14:57.000Z") });
  assert.deepEqual(result.failures, [{
    missionId: "repair12",
    failedChecks: ["isolated_repair_tests_failed"]
  }]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].code, "recent_github_native_mission_failure");
  assert.equal(JSON.stringify(result).includes("private repair objective"), false);
  assert.equal(JSON.stringify(result).includes("raw-token"), false);
});


test("failed-mission reader reports unreadable and malformed records without dropping readable failures", () => {
  const errors = [];
  const result = readRecentGithubNativeFailures("failed", {
    nowMs: Date.parse("2026-12-10T12:00:00.000Z"),
    pathExists: path => path === "failed",
    readDirectory: () => ["a.json", "b.json", "c.txt"],
    readSource: path => {
      if (path.endsWith("a.json")) return JSON.stringify({
        id: "readable1", created_at: "2026-12-10T11:00:00.000Z",
        outcome: { failed_checks: ["wrangler_parse"] }
      });
      if (path.endsWith("b.json")) throw new Error("EACCES private-path");
      throw new Error("unexpected path");
    },
    onReadError: item => errors.push(item)
  });
  assert.equal(result.recordsDiscovered, 2);
  assert.equal(result.inventoryTruncated, false);
  assert.equal(result.failures.length, 1);
  assert.equal(result.readErrors.length, 1);
  assert.equal(result.readErrors[0].operation, "read_or_parse_failed_mission_record");
  assert.equal(errors.length, 1);
  assert.equal(JSON.stringify(result).includes("private-path"), false);
});

test("failed-mission reader reports inventory truncation instead of silently hiding older records", () => {
  const result = readRecentGithubNativeFailures("failed", {
    nowMs: Date.parse("2026-12-10T12:00:00.000Z"),
    pathExists: path => path === "failed",
    readDirectory: () => Array.from({ length: 53 }, (_, index) => String(index).padStart(3, "0") + ".json"),
    readSource: () => JSON.stringify({
      id: "mission123", created_at: "2026-12-10T11:00:00.000Z",
      outcome: { failed_checks: ["wrangler_parse"] }
    })
  });
  assert.equal(result.recordsDiscovered, 53);
  assert.equal(result.recordsInspected, 50);
  assert.equal(result.inventoryTruncated, true);
});

test("failed-mission reader reports directory read failures", () => {
  const errors = [];
  const result = readRecentGithubNativeFailures("failed", {
    pathExists: path => path === "failed",
    readDirectory: () => { throw new Error("EACCES"); },
    onReadError: item => errors.push(item)
  });
  assert.equal(result.recordsDiscovered, null);
  assert.equal(result.readErrors[0].operation, "read_failed_mission_inventory");
  assert.equal(errors.length, 1);
});


test("historical mission checks classify failed repository tests without exposing test output", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "testlane1",
      created_at: "2026-12-09T02:00:00.000Z",
      outcome: {
        checks: [
          { name: "action_dispatch:inspect_repository", passed: true },
          { name: "action_dispatch:run_repository_tests", passed: false, failed_tests: ["private test detail"] }
        ]
      }
    }
  }], { nowMs: Date.parse("2026-12-09T03:00:00.000Z") });
  assert.deepEqual(result.failures, [{
    missionId: "testlane",
    failedChecks: ["repository_tests_failed"]
  }]);
  assert.equal(JSON.stringify(result).includes("private test detail"), false);
});

test("legacy automatic-AI flag check is distinguished from current budget-gated AI policy", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "legacyai1",
      created_at: "2026-12-09T02:00:00.000Z",
      outcome: { failed_checks: ["automatic_ai_disabled"] }
    }
  }], { nowMs: Date.parse("2026-12-09T03:00:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["legacy_automatic_ai_flag_policy_mismatch"]);
});


test("later successful full-suite evidence on a descendant commit supersedes historical repository test failures", () => {
  const failedSha = "a".repeat(40);
  const passedSha = "b".repeat(40);
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "failedtest1",
      created_at: "2026-12-09T02:08:51.000Z",
      base_sha: failedSha,
      outcome: {
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          tests_passed: 1003,
          tests_failed: 2,
          tests_total: 1005
        }]
      }
    }
  }], {
    nowMs: Date.parse("2026-12-10T00:00:00.000Z"),
    completedRecords: [{
      mission: {
        id: "passedtest1",
        created_at: "2026-12-09T02:36:05.000Z",
        base_sha: passedSha,
        outcome: {
          success: true,
          checks: [{
            name: "action_dispatch:run_repository_tests",
            passed: true,
            tests_passed: 1005,
            tests_failed: 0,
            tests_total: 1005
          }]
        }
      }
    }],
    isAncestor: (older, newer) => older === failedSha && newer === passedSha
  });
  assert.equal(result.supersededFailures, 1);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
});

test("failed repository test evidence is retained without a later descendant full-suite pass", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "failedtest2",
      created_at: "2026-12-09T02:08:51.000Z",
      base_sha: "a".repeat(40),
      outcome: {
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          tests_passed: 1003,
          tests_failed: 2,
          tests_total: 1005
        }]
      }
    }
  }], {
    nowMs: Date.parse("2026-12-10T00:00:00.000Z"),
    completedRecords: [{
      mission: {
        created_at: "2026-12-09T02:36:05.000Z",
        base_sha: "b".repeat(40),
        outcome: {
          success: true,
          checks: [{
            name: "action_dispatch:run_repository_tests",
            passed: true,
            tests_passed: 1005,
            tests_failed: 0,
            tests_total: 1005
          }]
        }
      }
    }],
    isAncestor: () => false
  });
  assert.equal(result.failures.length, 1);
  assert.equal(result.findings.length, 1);
});

test("failed repair against a test-only target is superseded by the current test-target policy", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "oldtestrepair1",
      created_at: "2026-12-09T21:04:57.000Z",
      scope: { patch_target_path: "scripts/test-intelligence-production-rollout-workflow.mjs" },
      outcome: { success: false, error: "isolated_repository_tests_not_verified_pass" }
    }
  }], { nowMs: Date.parse("2026-12-10T00:00:00.000Z") });
  assert.equal(result.obsoleteTestTargetFailures, 1);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
});

test("failed-mission reader loads completed test evidence to reconcile superseded failures", () => {
  const failedSha = "c".repeat(40);
  const passedSha = "d".repeat(40);
  const files = {
    "failed/failed.json": JSON.stringify({
      id: "oldfailed1",
      created_at: "2026-12-09T02:08:51.000Z",
      base_sha: failedSha,
      outcome: { checks: [{
        name: "action_dispatch:run_repository_tests",
        passed: false,
        tests_passed: 1003,
        tests_failed: 2,
        tests_total: 1005
      }] }
    }),
    "completed/passed.json": JSON.stringify({
      id: "newpassed1",
      created_at: "2026-12-09T02:36:05.000Z",
      base_sha: passedSha,
      outcome: { success: true, checks: [{
        name: "action_dispatch:run_repository_tests",
        passed: true,
        tests_passed: 1005,
        tests_failed: 0,
        tests_total: 1005
      }] }
    })
  };
  const result = readRecentGithubNativeFailures("failed", {
    completedRoot: "completed",
    nowMs: Date.parse("2026-12-10T00:00:00.000Z"),
    pathExists: path => path === "failed" || path === "completed",
    readDirectory: path => path === "failed" ? ["failed.json"] : ["passed.json"],
    readSource: path => files[path],
    isAncestor: (older, newer) => older === failedSha && newer === passedSha
  });
  assert.equal(result.completedRecordsDiscovered, 1);
  assert.equal(result.supersededFailures, 1);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
  assert.equal(result.readErrors.length, 0);
});
