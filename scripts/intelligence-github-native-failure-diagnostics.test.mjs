import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRecentGithubNativeFailures } from "./intelligence-github-native-failure-diagnostics.mjs";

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
