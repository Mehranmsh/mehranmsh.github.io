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

test("stale and future records are excluded while recent unknown failures enter safe triage", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: { id: "old", created_at: "2026-12-07T00:00:00.000Z", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "future", created_at: "2026-12-10T00:00:00.000Z", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "unknown", created_at: "2026-12-09T03:00:00.000Z", outcome: { failed_checks: ["raw-provider-error"] } } }
  ], { nowMs: Date.parse("2026-12-09T04:00:00.000Z") });
  assert.deepEqual(result.findings.map(finding => finding.code), ["recent_github_native_mission_failure"]);
  assert.equal(result.findings[0].failureCode, "unclassified_repair_failure");
  assert.equal(result.recordsInspected, 3);
  assert.equal(result.recordsOutsideWindow, 1);
  assert.equal(result.recordsFutureDated, 1);
  assert.equal(result.recordsInvalidTimestamp, 0);
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.recordsWithRecognizedFailure, 1);
});


test("ages failed missions by failure completion rather than original queue creation", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "queuedold1",
      created_at: "2026-12-01T08:00:00.000Z",
      outcome: {
        success: false,
        error: "isolated_repository_tests_not_verified_pass",
        finished_at: "2026-12-10T11:30:00.000Z"
      }
    } },
    { mission: {
      id: "queuedold2",
      created_at: "2026-12-02T08:00:00.000Z",
      outcome: {
        success: false,
        error: "isolated_repository_tests_not_verified_pass",
        failed_at: "2026-12-10T11:40:00.000Z"
      }
    } }
  ], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

  assert.equal(result.recordsOutsideWindow, 0);
  assert.equal(result.recordsWithRecognizedFailure, 2);
  assert.equal(result.historicalRecordsWithRecognizedFailure, 0);
  assert.deepEqual(result.findings.map(finding => finding.failureCode), [
    "isolated_repair_tests_failed",
    "isolated_repair_tests_failed"
  ]);
});

test("failure inventory explicitly counts records with missing or invalid timestamps", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: { id: "missing1", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "invalid1", created_at: "not-a-date", outcome: { failed_checks: ["wrangler_parse"] } } },
    { mission: { id: "valid001", created_at: "2026-12-10T11:00:00.000Z", outcome: { failed_checks: ["wrangler_parse"] } } }
  ], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });
  assert.equal(result.recordsInspected, 3);
  assert.equal(result.recordsInvalidTimestamp, 2);
  assert.equal(result.recordsOutsideWindow, 0);
  assert.equal(result.recordsFutureDated, 0);
  assert.equal(result.recordsWithRecognizedFailure, 1);
  assert.deepEqual(result.findings.map(finding => finding.code), [
    "recent_github_native_mission_failure",
    "failed_mission_timestamp_unclassifiable"
  ]);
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
  assert.deepEqual(result.failures, [
    { missionId: "repair12", failedChecks: ["isolated_repair_tests_failed"] },
    { missionId: "unknown1", failedChecks: ["unclassified_repair_failure"] }
  ]);
  assert.equal(result.findings.length, 2);
  assert.deepEqual(result.findings.map(finding => finding.code), [
    "recent_github_native_mission_failure",
    "recent_github_native_mission_failure"
  ]);
  assert.equal(result.findings.find(finding => finding.code === "recent_github_native_mission_failure").severity, "medium");
  assert.equal(JSON.stringify(result).includes("private repair objective"), false);
  assert.equal(JSON.stringify(result).includes("raw-token"), false);
});


test("terminal repair branch SHA conflicts remain visible as high-severity manual-review findings", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "branchconflict1",
      created_at: "2026-12-10T11:00:00.000Z",
      outcome: {
        success: false,
        error: "repair_branch_commit_sha_conflict",
        failed_at: "2026-12-10T11:30:00.000Z"
      }
    }
  }], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

  assert.deepEqual(result.failures, [{
    missionId: "branchco",
    failedChecks: ["repair_branch_integrity_conflict"]
  }]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].failureCode, "repair_branch_integrity_conflict");
  assert.equal(result.findings[0].severity, "high");
  assert.equal(JSON.stringify(result).includes("expected_branch_commit_sha"), false);
});

test("failed-mission reader reports unreadable and malformed records without dropping readable failures", () => {
  const errors = [];
  const result = readRecentGithubNativeFailures("failed", {
    nowMs: Date.parse("2026-12-10T12:00:00.000Z"),
    pathExists: () => true,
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

test("failed-mission reader inspects every discovered record without an arbitrary inventory cap", () => {
  const result = readRecentGithubNativeFailures("failed", {
    nowMs: Date.parse("2026-12-10T12:00:00.000Z"),
    pathExists: () => true,
    readDirectory: () => Array.from({ length: 53 }, (_, index) => String(index).padStart(3, "0") + ".json"),
    readSource: () => JSON.stringify({
      id: "mission123", created_at: "2026-12-10T11:00:00.000Z",
      outcome: { failed_checks: ["wrangler_parse"] }
    })
  });
  assert.equal(result.recordsDiscovered, 53);
  assert.equal(result.recordsInspected, 53);
  assert.equal(result.inventoryTruncated, false);
  assert.equal(result.failures.length, 53);
});

test("failed-mission reader reports directory read failures", () => {
  const errors = [];
  const result = readRecentGithubNativeFailures("failed", {
    pathExists: () => true,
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


test("failure inventory preserves bounded test failure names and blocks test-source repair targets", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "oldrepair1",
      created_at: "2026-12-10T01:00:00.000Z",
      scope: { patch_target_path: "scripts/test-intelligence-production-rollout-workflow.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_class: "test_failure_unclassified",
          failed_tests: [
            "does not retry generated diff failures without exact context-only evidence",
            "Worker invalidates only the exact stale checkpoint and schedules a bounded retry",
            "authorization token must not appear"
          ]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-10T02:00:00.000Z") });
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].failureClass, "test_failure_unclassified");
  assert.equal(result.failures[0].repairTargetClass, "test_source");
  assert.equal(Object.hasOwn(result.failures[0], "failedTests"), false);
  assert.equal(Object.hasOwn(result.failures[0], "failedTestsTruncated"), false);
  assert.equal(JSON.stringify(result).includes("does not retry generated diff failures"), false);
  assert.equal(JSON.stringify(result).includes("authorization token"), false);
});


test("historical isolated repair-test failures with safe source and test paths re-enter read-only triage", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "historicrepair1",
      created_at: "2026-12-01T10:00:00.000Z",
      scope: {
        patch_target_path: "scripts/application.mjs",
        test_target_path: "scripts/application.test.mjs"
      },
      outcome: { error: "isolated_repository_tests_not_verified_pass" }
    }
  }], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

  assert.equal(result.recordsOutsideWindow, 1);
  assert.equal(result.historicalRecordsWithRecognizedFailure, 1);
  assert.equal(result.findings.length, 1);
  assert.deepEqual(result.findings[0], {
    severity: "medium",
    code: "recent_github_native_mission_failure",
    failureCode: "isolated_repair_tests_failed",
    targetPath: "scripts/application.mjs",
    targetKind: "source",
    testTargetPath: "scripts/application.test.mjs",
    testTargetKind: "test",
    historical: true,
    detail: "historic: historical isolated repair-test failure requires current-SHA reproduction."
  });
});

test("historical failed missions are classified separately without becoming active repair findings", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "historic1",
      created_at: "2026-12-01T10:00:00.000Z",
      outcome: { failed_checks: ["wrangler_parse", "path_exists:worker.js", "private-raw-check"] }
    } },
    { mission: {
      id: "historic2",
      created_at: "2026-12-02T10:00:00.000Z",
      outcome: { error: "private-provider-payload" }
    } },
    { mission: {
      id: "current01",
      created_at: "2026-12-10T11:30:00.000Z",
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    } }
  ], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

  assert.equal(result.recordsOutsideWindow, 2);
  assert.equal(result.historicalRecordsWithRecognizedFailure, 2);
  assert.equal(result.historicalRecordsWithoutRecognizedFailure, 0);
  assert.deepEqual(result.historicalFailureCountsByCode, {
    critical_path_missing: 1,
    unclassified_repair_failure: 1,
    wrangler_config_parse_failed: 1
  });
  assert.deepEqual(result.historicalFailures, [
    { missionId: "historic", failedChecks: ["critical_path_missing", "wrangler_config_parse_failed"] },
    { missionId: "historic", failedChecks: ["unclassified_repair_failure"] }
  ]);
  assert.deepEqual(result.findings.map(finding => finding.code), [
    "recent_github_native_mission_failure"
  ]);
  assert.equal(JSON.stringify(result).includes("private-raw-check"), false);
  assert.equal(JSON.stringify(result).includes("private-provider-payload"), false);
});


test("failure evidence distinguishes valid non-test paths from invalid or unknown paths", () => {
  const records = [
    { mission: {
      id: "valid001",
      created_at: "2026-12-10T11:00:00.000Z",
      scope: { patch_target_path: "src/application.js" },
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    } },
    { mission: {
      id: "invalid01",
      created_at: "2026-12-10T11:01:00.000Z",
      scope: { patch_target_path: "../outside.js" },
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    } },
    { mission: {
      id: "absolute1",
      created_at: "2026-12-10T11:02:00.000Z",
      scope: { patch_target_path: "/etc/private.js" },
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    } },
    { mission: {
      id: "testpath1",
      created_at: "2026-12-10T11:03:00.000Z",
      scope: { patch_target_path: "scripts/tests/fixture.js" },
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    } }
  ];
  const result = analyzeRecentGithubNativeFailures(records, {
    nowMs: Date.parse("2026-12-10T12:00:00.000Z")
  });
  assert.deepEqual(result.failures.map(item => item.repairTargetClass), [
    "valid_non_test_source",
    "invalid_or_unknown",
    "invalid_or_unknown",
    "test_source"
  ]);
});


test("repair target evidence requires patch permission, not inspection permission alone", () => {
  const paths = [
    ["scripts/application.mjs", "valid_non_test_source"],
    ["wrangler.jsonc", "invalid_or_unknown"],
    ["docs/operations.md", "invalid_or_unknown"],
    ["scripts/tests/fixture.js", "test_source"],
    ["scripts/intelligence-patch-policy.mjs", "invalid_or_unknown"]
  ];
  const result = analyzeRecentGithubNativeFailures(paths.map(([path], index) => ({
    mission: {
      id: "policy" + String(index).padStart(4, "0"),
      created_at: "2026-12-10T11:00:00.000Z",
      scope: { patch_target_path: path },
      outcome: { failed_checks: ["action_dispatch:run_repository_tests"] }
    }
  })), { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });
  assert.deepEqual(result.failures.map(item => item.repairTargetClass), paths.map(([, expected]) => expected));
});


test("recognizes prefixed isolated test-authoring failures without exposing raw details", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "testfail1",
      created_at: "2026-12-14T21:23:44.311Z",
      outcome: {
        success: false,
        error: 'isolated_new_test_not_verified_pass:{"exitCode":1,"failureClass":"test_failure_unclassified","private":"must-not-leak"}'
      }
    }
  }], { nowMs: Date.parse("2026-12-14T21:30:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["isolated_test_authoring_failed"]);
  assert.equal(result.findings[0].detail, "testfail: isolated_test_authoring_failed (test_failure_unclassified)");
  assert.equal(JSON.stringify(result).includes("must-not-leak"), false);
});

test("recognizes prefixed isolated repository test failures", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "repairfail",
      created_at: "2026-12-14T21:23:44.311Z",
      outcome: { success: false, error: 'isolated_repository_tests_not_verified_pass:{"exitCode":1}' }
    }
  }], { nowMs: Date.parse("2026-12-14T21:30:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["isolated_repair_tests_failed"]);
});

test("recognizes isolated test suite failures from the bounded test-authoring executor", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "suitefail01",
      created_at: "2026-12-16T10:00:00.000Z",
      scope: {
        source_target_path: "scripts/application.mjs",
        test_target_path: "scripts/application.test.mjs"
      },
      outcome: {
        success: false,
        error: "isolated_test_suite_not_verified_pass"
      }
    }
  }], { nowMs: Date.parse("2026-12-16T11:00:00.000Z") });
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.deepEqual(result.failures[0].failedChecks, ["isolated_test_authoring_failed"]);
  assert.equal(result.findings[0].targetPath, undefined);
  assert.equal(result.findings[0].testTargetPath, "scripts/application.test.mjs");
});

test("classifies bounded test-authoring validation and AI policy failures", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "additive01",
      created_at: "2026-12-15T10:00:00.000Z",
      outcome: { success: false, error: "new_test_file_must_be_additive_from_line_one" }
    } },
    { mission: {
      id: "policy0001",
      created_at: "2026-12-15T10:01:00.000Z",
      outcome: { success: false, error: "intelligence_ai_operation_not_complex" }
    } }
  ], { nowMs: Date.parse("2026-12-15T11:00:00.000Z") });
  assert.deepEqual(result.failures.map(item => item.failedChecks), [
    ["isolated_test_authoring_failed"],
    ["ai_complexity_policy_blocked"]
  ]);
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
});

test("extracts safe failure classification from embedded isolated-test JSON errors", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "embedded01",
      created_at: "2026-12-15T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: 'isolated_new_test_not_verified_pass:{"exitCode":1,"valid":true,"passed":false,"failureClass":"test_failure_unclassified","summary":{"total":1,"passed":0,"failed":1},"stderrTail":"AssertionError: expected true to equal false","stdoutTail":"private output","private":"must-not-leak"}'
      }
    }
  }], { nowMs: Date.parse("2026-12-15T11:00:00.000Z") });
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.failures[0].failureClass, "assertion");
  assert.deepEqual(result.failures[0].isolatedTestFailure.summary, { total: 1, passed: 0, failed: 1 });
  assert.equal(result.failures[0].isolatedTestFailure.targetPath, "scripts/example.test.mjs");
  assert.equal(JSON.stringify(result).includes("private output"), false);
  assert.equal(JSON.stringify(result).includes("must-not-leak"), false);
});

test("AI proposal failures retain only sanitized provider-attempt diagnostics", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "provider1",
      created_at: "2026-12-14T06:24:08.000Z",
      outcome: {
        success: false,
        error: "model_request_failed",
        provider_diagnostic: {
          stage: "provider_request",
          providerAttempts: [{
            provider: "cloudflare", reason: "quota_or_rate_limit", stage: "provider_request",
            status: 429, errorName: "RateLimitError", errorCode: "rate_limit_exceeded",
            errorMessage: "Bearer secret-token-must-never-appear"
          }],
          raw: "private raw payload"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-14T06:25:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["ai_model_request_failed", "ai_provider_rate_limited"]);
  assert.deepEqual(result.findings.map(finding => finding.failureCode).sort(), [
    "ai_model_request_failed", "ai_provider_rate_limited"
  ]);
  assert.equal(result.failures[0].providerAttempts[0].provider, "cloudflare");
  assert.equal(result.failures[0].providerAttempts[0].status, 429);
  assert.equal(result.failures[0].providerAttempts[0].errorMessage, "Bearer [redacted]");
  assert.equal(JSON.stringify(result).includes("secret-token-must-never-appear"), false);
  assert.equal(JSON.stringify(result).includes("private raw payload"), false);
});


test("consumes structured isolated test failure evidence without exposing raw output or test names", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "evidence123",
      created_at: "2026-12-15T10:00:00.000Z",
      mode: "github_native_ai_test_authoring",
      outcome: {
        error: "isolated_new_test_not_verified_pass:assertion",
        failure_evidence: {
          exitCode: 1, valid: true, passed: false,
          failureClass: "assertion",
          summary: { total: 3, passed: 2, failed: 1 },
          failedTests: ["private assertion detail", "credential token"],
          stderrTail: "private raw stderr github_pat_secret"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-15T11:00:00.000Z") });
  assert.deepEqual(result.failures[0], {
    missionId: "evidence",
    failedChecks: ["isolated_test_authoring_failed"],
    failureClass: "assertion",
    isolatedTestFailure: {
      failureClass: "assertion", failureClasses: ["assertion"], exitCode: 1, valid: true, passed: false,
      summary: { total: 3, passed: 2, failed: 1 }, failedTestCount: 2
    }
  });
  assert.match(result.findings[0].detail, /assertion; 1 failed\/3 total/);
  assert.equal(JSON.stringify(result).includes("private assertion detail"), false);
  assert.equal(JSON.stringify(result).includes("github_pat_secret"), false);
  assert.equal(JSON.stringify(result).includes("private raw stderr"), false);
});


test("classifies common generated-test module export failures from sanitized tails", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "exporterr1",
      created_at: "2026-12-15T10:00:00.000Z",
      outcome: {
        error: "isolated_new_test_not_verified_pass:test_failure_unclassified",
        failure_evidence: {
          exitCode: 1, valid: true, passed: false,
          failureClass: "test_failure_unclassified",
          summary: { total: 1, passed: 0, failed: 1 },
          stderrTail: "The requested module './inspection-path-resolution.mjs' does not provide an export named 'resolveTargetPath'. private-detail"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-15T11:00:00.000Z") });
  assert.equal(result.failures[0].failureClass, "module_export_mismatch");
  assert.equal(result.failures[0].isolatedTestFailure.failureClass, "module_export_mismatch");
  assert.equal(JSON.stringify(result).includes("resolveTargetPath"), false);
  assert.equal(JSON.stringify(result).includes("private-detail"), false);
});


test("classifies ReferenceError from isolated generated-test evidence without exposing raw output", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "reference1",
      created_at: "2026-12-15T00:10:00.000Z",
      outcome: {
        error: "isolated_new_test_not_verified_pass:test_failure_unclassified",
        failure_evidence: {
          failureClass: "test_failure_unclassified",
          exitCode: 1,
          valid: true,
          passed: false,
          summary: { total: 1, passed: 0, failed: 1 },
          stdoutTail: "ReferenceError: describe is not defined"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-15T00:20:00.000Z") });
  assert.equal(result.failures[0].isolatedTestFailure.failureClass, "test_framework_import_missing");
  assert.equal(JSON.stringify(result).includes("describe is not defined"), false);
});


test("classification avoids duplicating overlapping HTTP, clock, filesystem, and database signals", async () => {
  const { classifyIsolatedTestFailureClasses } = await import("./intelligence-test-failure-classifier.mjs");
  const cases = [
    ["HTTP 500 Internal Server Error", ["environment_service"]],
    ["HTTP 503 Service Unavailable", ["environment_http_gateway"]],
    ["certificate is not yet valid", ["environment_tls"]],
    ["system clock skew detected", ["environment_clock"]],
    ["EROFS: read-only file system", ["environment_storage"]],
    ["deadlock detected", ["concurrency_conflict"]],
    ["D1 migration failed", ["migration"]]
  ];
  for (const [stderrTail, expected] of cases) {
    assert.deepEqual(classifyIsolatedTestFailureClasses({ stderrTail }, null), expected, stderrTail);
  }
  assert.deepEqual(classifyIsolatedTestFailureClasses({
    stderrTail: "HTTP 503 Service Unavailable",
    stdoutTail: "routine output ".repeat(1200)
  }, null), ["environment_http_gateway"]);
});

test("classifies infrastructure failures from isolated test output without exposing raw details", () => {
  const cases = [
    ["Error: ECONNRESET private endpoint", "environment_network"],
    ["getaddrinfo ENOTFOUND private-registry", "environment_dns"],
    ["HTTP 429 Too Many Requests private quota", "environment_rate_limit"],
    ["HTTP 502 Bad Gateway private proxy", "environment_http_gateway"],
    ["HTTP 503 Service Unavailable private gateway", "environment_http_gateway"],
    ["HTTP 504 Gateway Timeout private proxy", "environment_http_gateway"],
    ["EACCES: permission denied, private workspace path", "environment_permission"],
    ["FATAL ERROR: JavaScript heap out of memory", "environment_resource"],
    ["Cannot connect to the Docker daemon at private socket", "environment_container"]
  ];
  for (const [stderrTail, expected] of cases) {
    const result = analyzeRecentGithubNativeFailures([{
      mission: {
        id: "infra-classification",
        created_at: "2026-12-28T10:00:00.000Z",
        scope: { test_target_path: "scripts/example.test.mjs" },
        outcome: {
          error: "isolated_repository_tests_not_verified_pass",
          failure_evidence: {
            failureClass: "test_failure_unclassified",
            exitCode: 1, valid: true, passed: false,
            summary: { total: 1, passed: 0, failed: 1 },
            stderrTail
          }
        }
      }
    }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
    assert.equal(result.failures[0].failureClass, expected);
    assert.equal(result.failures[0].isolatedTestFailure.failureClass, expected);
    assert.equal(JSON.stringify(result).includes("private"), false);
  }
});

test("preserves multiple independent failure causes without exposing raw output", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "multicause1",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "test_failure_unclassified",
          summary: { total: 2, passed: 0, failed: 2 },
          stderrTail: "HTTP 503 Service Unavailable; ECONNRESET; AssertionError: expected value; private token"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  assert.equal(result.failures[0].failureClass, "environment_network");
  assert.deepEqual(result.failures[0].isolatedTestFailure.failureClasses, [
    "environment_network", "environment_http_gateway", "assertion", "test_failure_unclassified"
  ]);
  assert.equal(JSON.stringify(result).includes("private token"), false);
});

test("preserves validated stored multi-cause signatures when raw output is absent", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "stored-multicause",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "environment_network",
          failureClasses: [
            "environment_network", "environment_http_gateway", "assertion"
          ],
          summary: { total: 2, passed: 0, failed: 2 },
          stderrTail: "",
          stdoutTail: ""
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });

  assert.equal(result.failures[0].failureClass, "environment_network");
  assert.deepEqual(result.failures[0].isolatedTestFailure.failureClasses, [
    "environment_network", "environment_http_gateway", "assertion"
  ]);
});

test("does not silently discard recognized failures after the thirtieth failed check", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "manychecks1",
      created_at: "2026-12-28T10:00:00.000Z",
      outcome: {
        failed_checks: [...Array(30).fill("unrecognized_private_check"), "action_dispatch:run_repository_tests"]
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["repository_tests_failed"]);
});

test("retains an allowlisted failed test target and non-generic mission id", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "evolution-c1c865d81457a3a3",
      created_at: "2026-12-15T00:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_new_test_not_verified_pass:test_failure_unclassified",
        failure_evidence: {
          failureClass: "test_failure_unclassified",
          stderrTail: "ReferenceError: describe is not defined",
          stdoutTail: "",
          summary: { total: 1, passed: 0, failed: 1 },
          failedTests: ["private test name"]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-15T01:00:00.000Z") });
  assert.equal(result.failures[0].missionId, "c1c865d8");
  assert.equal(result.failures[0].isolatedTestFailure.failureClass, "test_framework_import_missing");
  assert.equal(result.failures[0].isolatedTestFailure.targetPath, "scripts/example.test.mjs");
  assert.match(result.findings[0].detail, /scripts\/example\.test\.mjs/);
  assert.equal(JSON.stringify(result).includes("private test name"), false);
});


test("recent failure findings preserve only allowlisted non-test repair targets", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "repairtarget1",
      created_at: "2026-12-15T12:00:00.000Z",
      scope: { patch_target_path: "scripts/application.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion", exitCode: 1, valid: true, passed: false,
          summary: { total: 2, passed: 1, failed: 1 }
        }
      }
    } },
    { mission: {
      id: "testtarget01",
      created_at: "2026-12-15T12:01:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_new_test_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion", exitCode: 1, valid: true, passed: false,
          summary: { total: 1, passed: 0, failed: 1 }
        }
      }
    } }
  ], { nowMs: Date.parse("2026-12-15T13:00:00.000Z") });

  assert.equal(result.findings[0].targetPath, "scripts/application.mjs");
  assert.match(result.findings[0].detail, /@ scripts\/application\.mjs/);
  assert.equal(Object.hasOwn(result.findings[1], "targetPath"), false);
  assert.equal(JSON.stringify(result).includes("scripts/private-key.js"), false);
});


test("test-authoring validation failures without a test artifact still cannot implicate source", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "validationfail1",
      created_at: "2026-12-16T00:00:00.000Z",
      scope: { source_target_path: "src/application.js" },
      outcome: { error: "new_test_file_must_be_additive_from_line_one" }
    }
  }], { nowMs: Date.parse("2026-12-16T00:30:00.000Z") });
  assert.deepEqual(result.failures[0].failedChecks, ["isolated_test_authoring_failed"]);
  assert.equal(result.findings[0].targetPath, undefined);
  assert.equal(result.findings[0].testTargetPath, undefined);
});
test("failed test-authoring missions do not promote their source target into a repair finding", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "sourcetarget1",
      created_at: "2026-12-16T00:00:00.000Z",
      scope: { source_target_path: "src/application.js", test_target_path: "scripts/application.test.mjs" },
      outcome: { error: "isolated_new_test_not_verified_pass" }
    }
  }], { nowMs: Date.parse("2026-12-16T00:30:00.000Z") });
  assert.equal(result.failures[0].repairTargetClass, "valid_non_test_source");
  assert.equal(result.failures[0].repairTargetPath, undefined);
  assert.equal(result.findings[0].targetPath, undefined);
  assert.equal(result.findings[0].targetKind, undefined);
  assert.equal(result.findings[0].testTargetPath, "scripts/application.test.mjs");
  assert.equal(result.findings[0].testTargetKind, "test");
  assert.equal(result.findings[0].detail.includes("src/application.js"), false);
});


test("extracts bounded failure classification from embedded isolated repair-test JSON", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "repair-evidence-01",
      created_at: "2026-12-20T21:00:00.000Z",
      scope: { patch_target_path: "scripts/intelligence-github-native-tick.mjs" },
      outcome: {
        error: 'isolated_repository_tests_not_verified_pass:{"exitCode":1,"valid":true,"passed":false,"failureClass":"test_failure_unclassified","summary":{"total":420,"passed":419,"failed":1},"failedTests":["private test name"],"stderrTail":"AssertionError: expected true to equal false","stdoutTail":"private output","private":"must-not-leak"}'
      }
    }
  }], { nowMs: Date.parse("2026-12-20T22:00:00.000Z") });

  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.deepEqual(result.failures[0].failedChecks, ["isolated_repair_tests_failed"]);
  assert.equal(result.failures[0].failureClass, "assertion");
  assert.deepEqual(result.failures[0].isolatedTestFailure.summary, { total: 420, passed: 419, failed: 1 });
  assert.equal(result.failures[0].isolatedTestFailure.failedTestCount, 1);
  assert.equal(result.findings[0].targetPath, "scripts/intelligence-github-native-tick.mjs");
  assert.equal(JSON.stringify(result).includes("private test name"), false);
  assert.equal(JSON.stringify(result).includes("private output"), false);
  assert.equal(JSON.stringify(result).includes("must-not-leak"), false);
});


test("preserves multiple allowlisted stack source candidates without falsely selecting the first", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "multisource01",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion",
          summary: { total: 2, passed: 1, failed: 1 },
          failureDetails: [{
            diagnostic: "at fail (scripts/first-source.mjs:12:3)\\n at caller (scripts/second-source.mjs:44:9)\\n at policy (scripts/intelligence-patch-policy.mjs:80:2)"
          }]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.deepEqual(result.failures[0].sourceCandidatePaths, [
    "scripts/first-source.mjs", "scripts/intelligence-patch-policy.mjs", "scripts/second-source.mjs"
  ]);
  assert.equal(result.failures[0].repairTargetPath, undefined);
  assert.equal(result.findings[0].targetPath, undefined);
  assert.deepEqual(result.findings[0].sourceCandidatePaths, [
    "scripts/first-source.mjs", "scripts/intelligence-patch-policy.mjs", "scripts/second-source.mjs"
  ]);
});


test("retains 40 source candidates and explicitly marks overflow beyond that bound", () => {
  const analyze = count => analyzeRecentGithubNativeFailures([{
    mission: {
      id: "multisource-bound-" + count,
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion",
          summary: { total: 2, passed: 1, failed: 1 },
          failureDetails: [{
            diagnostic: Array.from({ length: count }, (_, index) =>
              "at fail" + index + " (scripts/diagnosis-source-" + index + ".mjs:" + (index + 1) + ":2)"
            ).join("\n")
          }]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  const complete = analyze(240).failures[0];
  assert.equal(complete.sourceCandidatePaths.length, 240);
  assert.equal(complete.sourceCandidatePathsTruncated, undefined);
  const overflow = analyze(241).failures[0];
  assert.equal(overflow.sourceCandidatePaths.length, 240);
  assert.equal(overflow.sourceCandidatePathsTruncated, 1);
});

test("extracts TypeScript and non-default source-root paths from stack evidence", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "typescript-stack-source",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion",
          summary: { total: 1, passed: 0, failed: 1 },
          failureDetails: [{
            diagnostic: "at render (lib/adapter.tsx:19:7)"
          }]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });

  assert.deepEqual(result.failures[0].sourceCandidatePaths, ["lib/adapter.tsx"]);
  assert.equal(result.failures[0].repairTargetPath, "lib/adapter.tsx");
  assert.equal(result.findings[0].targetPath, "lib/adapter.tsx");
});

test("protected source candidates remain visible to diagnosis but never become repair targets", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "protected-source-diagnosis",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion",
          summary: { total: 1, passed: 0, failed: 1 },
          failureDetails: [{
            diagnostic: "at policy (scripts/intelligence-patch-policy.mjs:80:2)"
          }]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });

  assert.deepEqual(result.failures[0].sourceCandidatePaths, [
    "scripts/intelligence-patch-policy.mjs"
  ]);
  assert.equal(result.failures[0].repairTargetPath, undefined);
  assert.equal(result.findings[0].targetPath, undefined);
  assert.deepEqual(result.findings[0].sourceCandidatePaths, [
    "scripts/intelligence-patch-policy.mjs"
  ]);
});

test("recognizes allowlisted root-level Worker sources in failure stacks", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "rootlevel01",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { test_target_path: "scripts/example.test.mjs" },
      outcome: {
        error: "isolated_repository_tests_not_verified_pass",
        failure_evidence: {
          failureClass: "assertion",
          summary: { total: 1, passed: 0, failed: 1 },
          failureDetails: [{
            diagnostic: "at worker (worker.js:120:8)\\n at sampler (instrument-sampler.js:33:4)"
          }]
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.deepEqual(result.failures[0].sourceCandidatePaths, [
    "instrument-sampler.js", "worker.js"
  ]);
  assert.equal(result.findings[0].targetPath, undefined);
});
test("extracts only an allowlisted exact test path from repair failure diagnostics", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "repairpath01",
      created_at: "2026-12-20T17:37:56.371Z",
      scope: { patch_target_path: "scripts/intelligence-github-native-tick.mjs" },
      outcome: {
        error: 'isolated_repository_tests_not_verified_pass:{"exitCode":1,"valid":true,"passed":false,"failureClass":"test_failure_unclassified","summary":{"total":1604,"passed":1603,"failed":1},"failedTests":["private title"],"failureDetails":[{"test":"private title","diagnostic":"location: \'/workspace/scripts/intelligence-runner-process-restart-e2e.test.mjs:88:1\' AssertionError"}]}'
      }
    }
  }], { nowMs: Date.parse("2026-12-20T18:00:00.000Z") });
  assert.equal(result.findings[0].testTargetPath, "scripts/intelligence-runner-process-restart-e2e.test.mjs");
  assert.equal(result.findings[0].testTargetKind, "test");
  assert.equal(result.findings[0].targetPath, "scripts/intelligence-github-native-tick.mjs");
  assert.equal(JSON.stringify(result).includes("private title"), false);
});


test("recovers an allowlisted exact test path when the embedded failure JSON is truncated", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "truncatedrepair01",
      created_at: "2026-12-20T17:37:56.371Z",
      scope: { patch_target_path: "scripts/intelligence-github-native-tick.mjs" },
      outcome: {
        error: `isolated_repository_tests_not_verified_pass:{"failureDetails":[{"diagnostic":"location: '/workspace/scripts/intelligence-runner-process-restart-e2e.test.mjs:88:1' AssertionError`
      }
    }
  }], { nowMs: Date.parse("2026-12-20T18:00:00.000Z") });
  assert.equal(result.findings[0].testTargetPath, "scripts/intelligence-runner-process-restart-e2e.test.mjs");
  assert.equal(result.findings[0].testTargetKind, "test");
  assert.equal(result.findings[0].targetPath, "scripts/intelligence-github-native-tick.mjs");
});


test("known test-authoring failure outcomes are classified without promoting legacy retirement", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "generated-contract",
      created_at: "2026-12-21T00:10:00.000Z",
      scope: {
        source_target_path: "scripts/intelligence-css-create-file-validator.mjs",
        test_target_path: "scripts/intelligence-css-create-file-validator.test.mjs"
      },
      outcome: { success: false, error: "generated_test_contract_invalid" }
    } },
    { mission: {
      id: "diff-encoding",
      created_at: "2026-12-21T00:11:00.000Z",
      outcome: { success: false, error: "model_diff_encoding_invalid" }
    } },
    { mission: {
      id: "legacy-retired",
      created_at: "2026-12-21T00:12:00.000Z",
      outcome: { success: false, error: "legacy_test_authoring_lane_retired" }
    } }
  ], { nowMs: Date.parse("2026-12-21T00:20:00.000Z") });

  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.recordsWithRecognizedFailure, 3);
  assert.deepEqual(result.failures.map(item => item.failedChecks), [
    ["isolated_test_authoring_failed"],
    ["ai_model_output_invalid"],
    ["legacy_test_authoring_lane_retired"]
  ]);
  assert.deepEqual(result.findings.map(item => item.failureCode), [
    "isolated_test_authoring_failed",
    "ai_model_output_invalid"
  ]);
  assert.equal(result.findings[0].testTargetPath, "scripts/intelligence-css-create-file-validator.test.mjs");
  assert.equal(JSON.stringify(result).includes("legacy_test_authoring_lane_retired:"), false);
});



test("classifies known Python test-authoring source failures as stale test-lane evidence", () => {
  const currentBaseSha = "b".repeat(40);
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "python-source-mapping",
      created_at: "2026-12-22T12:16:00.000Z",
      base_sha: "a".repeat(40),
      outcome: { success: false, error: "test_authoring_source_mapping_invalid" }
    } },
    { mission: {
      id: "python-source-size",
      created_at: "2026-12-22T13:31:00.000Z",
      base_sha: "a".repeat(40),
      outcome: { success: false, error: "source_target_exceeds_test_authoring_limit" }
    } }
  ], { nowMs: Date.parse("2026-12-22T16:02:00.000Z"), currentBaseSha });

  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.recordsWithRecognizedFailure, 0);
  assert.equal(result.recordsStaleBaseSha, 2);
  assert.deepEqual(result.staleBaseFailureCountsByCode, { isolated_test_authoring_failed: 2 });
  assert.equal(result.findings.some(item => item.code === "failed_mission_outcome_unrecognized"), false);
  assert.equal(result.findings.length, 0, "old test-authoring failures must not become live source-repair findings");
});


test("classifies main-commit recheck failures from the test-authoring lane", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "python-main-recheck",
      mode: "bounded_test_authoring",
      created_at: "2026-12-22T13:28:01.000Z",
      base_sha: "a".repeat(40),
      outcome: { success: false, mode: "github_native_ai_test_authoring", error: "main_commit_recheck_failed" }
    } },
    { mission: {
      id: "python-pr-create",
      mode: "bounded_test_authoring",
      created_at: "2026-12-22T16:09:27.000Z",
      base_sha: "c".repeat(40),
      outcome: {
        success: false,
        mode: "github_native_ai_test_authoring",
        error: "pull request create failed: GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)"
      }
    } }
  ], {
    nowMs: Date.parse("2026-12-22T16:21:00.000Z"),
    currentBaseSha: "b".repeat(40)
  });

  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.recordsStaleBaseSha, 2);
  assert.deepEqual(result.staleBaseFailureCountsByCode, { isolated_test_authoring_failed: 2 });
  assert.equal(result.findings.some(item => item.code === "failed_mission_outcome_unrecognized"), false);
  assert.equal(result.findings.length, 0, "stale test-authoring orchestration failures must not become live source defects");
});


test("unknown failed-mission error shapes enter non-actionable diagnosis without a source target", () => {
  const result = analyzeRecentGithubNativeFailures([
    { mission: {
      id: "unknownshape1",
      status: "failed",
      created_at: "2026-12-10T11:00:00.000Z",
      scope: { patch_target_path: "scripts/application.mjs" },
      outcome: { success: false, error: { name: "UnexpectedRuntimeError", message: "private provider payload" } }
    } },
    { mission: {
      id: "unknowncode01",
      status: "failed",
      created_at: "2026-12-10T11:01:00.000Z",
      scope: { source_target_path: "src/application.js" },
      outcome: { success: false, failed_checks: ["unrecognized_runtime_assertion"] }
    } },
    { mission: {
      id: "unscoped001",
      status: "failed",
      created_at: "2026-12-10T11:02:00.000Z",
      outcome: { success: false, error: "private raw runtime failure" }
    } },
    { mission: {
      id: "testlane001",
      status: "failed",
      mode: "bounded_test_authoring",
      created_at: "2026-12-10T11:03:00.000Z",
      scope: { lane: "test_authoring", patch_target_path: "scripts/application.mjs" },
      outcome: { success: false, error: "unknown test authoring error" }
    } }
  ], { nowMs: Date.parse("2026-12-10T12:00:00.000Z") });

  const genericFindings = result.findings.filter(item => item.code === "recent_github_native_mission_failure");
  assert.deepEqual(genericFindings.map(item => item.failureCode), [
    "unclassified_repair_failure",
    "unclassified_repair_failure",
    "unclassified_repair_failure"
  ]);
  assert.deepEqual(genericFindings.map(item => item.targetPath), [
    "scripts/application.mjs",
    "src/application.js",
    undefined
  ]);
  assert.equal(genericFindings[2].detail.includes("unscoped"), true);
  assert.equal(genericFindings[2].targetPath, undefined);
  assert.equal(result.findings.some(item => item.code === "failed_mission_outcome_unrecognized"), true);
  assert.equal(JSON.stringify(result).includes("private provider payload"), false);
  assert.equal(JSON.stringify(result).includes("private raw runtime failure"), false);
});


test("routes same-SHA repository test failures through exact test and source path evidence", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "repository-test-failure-01",
      status: "failed",
      base_sha: "a".repeat(40),
      created_at: "2026-12-25T14:30:00.000Z",
      outcome: {
        success: false,
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_class: "assertion",
          failure_details: [{
            test: "application behavior regression",
            diagnostic: [
              "location: 'file:///home/runner/work/repo/repo/scripts/application.test.mjs:18:7'",
              "stack: |",
              "  AssertionError: expected result",
              "  at TestContext.<anonymous> (file:///home/runner/work/repo/repo/scripts/application.test.mjs:18:7)",
              "  at runApplication (file:///home/runner/work/repo/repo/src/application.mjs:42:11)"
            ].join("\n")
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-25T15:00:00.000Z") });
  const findings = result.findings.filter(item =>
    item.code === "recent_github_native_mission_failure");
  assert.deepEqual(findings.map(item => item.failureCode).sort(), [
    "isolated_repair_tests_failed", "repository_tests_failed"
  ]);
  assert.equal(findings.every(item => item.targetPath === "src/application.mjs"), true);
  assert.equal(findings.every(item => item.targetKind === "source"), true);
  assert.equal(findings.every(item => item.testTargetPath === "scripts/application.test.mjs"), true);
  assert.equal(findings.every(item => item.testTargetKind === "test"), true);
  assert.equal(JSON.stringify(result).includes("AssertionError: expected result"), false);
});

test("extracts allowlisted Python test and source paths from repository test failures", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "pythonrepo001",
      created_at: "2026-12-25T17:00:00.000Z",
      scope: { patch_target_path: "ai-singer/dataset_audit.py" },
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "test_contract (test_dataset_audit.ContractTests.test_contract)",
            test_file: "ai-singer/test_dataset_audit.py",
            source_file: "ai-singer/dataset_audit.py",
            failureType: "assertion", diagnostic: ""
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-25T18:00:00.000Z") });
  assert.equal(result.recordsWithoutRecognizedFailure, 0);
  assert.equal(result.findings[0].targetPath, "ai-singer/dataset_audit.py");
  assert.equal(result.findings[0].testTargetPath, "ai-singer/test_dataset_audit.py");
  assert.equal(result.findings[0].testTargetKind, "test");
  assert.equal(result.findings[0].targetKind, "source");
});


test("infers an exact allowlisted JavaScript sibling source for repository test failures", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "queue-test-regression",
      created_at: "2026-12-26T16:30:00.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "tick does not enqueue a duplicate repair while a previous repair PR awaits merge",
            diagnostic: "location: '/home/runner/work/repo/repo/scripts/intelligence-github-native-tick.test.mjs:672:12'"
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-26T17:00:00.000Z") });
  const findings = result.findings.filter(item =>
    item.code === "recent_github_native_mission_failure");
  assert.deepEqual(findings.map(item => item.failureCode).sort(), [
    "isolated_repair_tests_failed", "repository_tests_failed"
  ]);
  assert.equal(findings.every(item => item.targetPath === "scripts/intelligence-github-native-tick.mjs"), true);
  assert.equal(findings.every(item => item.targetKind === "source"), true);
  assert.equal(findings.every(item => item.testTargetPath === "scripts/intelligence-github-native-tick.test.mjs"), true);
  assert.equal(findings.every(item => item.testTargetKind === "test"), true);
});

test("infers an exact allowlisted Python sibling source when only test_file is reported", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "python-test-regression",
      created_at: "2026-12-26T16:31:00.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "test_contract (test_dataset_audit.ContractTests.test_contract)",
            test_file: "ai-singer/test_dataset_audit.py",
            failureType: "assertion",
            diagnostic: ""
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-26T17:00:00.000Z") });
  const findings = result.findings.filter(item =>
    item.code === "recent_github_native_mission_failure");
  assert.deepEqual(findings.map(item => item.failureCode).sort(), [
    "isolated_repair_tests_failed", "repository_tests_failed"
  ]);
  assert.equal(findings.every(item => item.targetPath === "ai-singer/dataset_audit.py"), true);
  assert.equal(findings.every(item => item.testTargetPath === "ai-singer/test_dataset_audit.py"), true);
});

test("does not infer a production source when the canonical sibling is missing", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "missing-test-source",
      created_at: "2026-12-26T16:32:00.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "missing module test",
            diagnostic: "location: '/home/runner/work/repo/repo/scripts/nonexistent-module.test.mjs:12:1'"
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-26T17:00:00.000Z") });
  const finding = result.findings.find(item =>
    item.code === "recent_github_native_mission_failure");
  assert.equal(finding.failureCode, "repository_tests_failed");
  assert.equal(finding.targetPath, undefined);
  assert.equal(finding.testTargetPath, "scripts/nonexistent-module.test.mjs");
  assert.equal(result.findings.some(item => item.failureCode === "isolated_repair_tests_failed"), false);
});

test("does not infer a production source from test-authoring failures", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "authoring-not-source-defect",
      mode: "bounded_test_authoring",
      created_at: "2026-12-26T16:33:00.000Z",
      scope: { test_target_path: "scripts/intelligence-github-native-queue.test.mjs" },
      outcome: { success: false, error: "generated_test_contract_invalid" }
    }
  }], { nowMs: Date.parse("2026-12-26T17:00:00.000Z") });
  const finding = result.findings.find(item =>
    item.code === "recent_github_native_mission_failure");
  assert.equal(finding.failureCode, "isolated_test_authoring_failed");
  assert.equal(finding.targetPath, undefined);
  assert.equal(finding.testTargetPath, "scripts/intelligence-github-native-queue.test.mjs");
});


test("does not promote a protected control-plane sibling into a patch target", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "protected-queue-source",
      created_at: "2026-12-26T16:34:00.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "tick does not enqueue a duplicate repair while a previous repair PR awaits merge",
            diagnostic: "location: '/home/runner/work/repo/repo/scripts/intelligence-github-native-queue.test.mjs:672:12'"
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-26T17:00:00.000Z") });
  const finding = result.findings.find(item =>
    item.code === "recent_github_native_mission_failure");
  assert.equal(finding.failureCode, "repository_tests_failed");
  assert.equal(finding.targetPath, undefined);
  assert.equal(finding.testTargetPath, "scripts/intelligence-github-native-queue.test.mjs");
  assert.equal(result.findings.some(item => item.failureCode === "isolated_repair_tests_failed"), false);
});


test("re-intakes stale repository test failures as test-only current-SHA evidence", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "stale-repository-test-01",
      status: "failed",
      base_sha: "a".repeat(40),
      created_at: "2026-12-25T18:33:20.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "tick does not enqueue a duplicate repair while a previous repair PR awaits merge",
            diagnostic: "location: '/home/runner/work/repo/repo/scripts/intelligence-github-native-queue.test.mjs:639:1'"
          }]
        }]
      }
    }
  }], {
    nowMs: Date.parse("2026-12-26T17:00:00.000Z"),
    currentBaseSha: "b".repeat(40)
  });
  assert.equal(result.recordsStaleBaseSha, 1);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].code, "recent_github_native_mission_failure");
  assert.equal(result.findings[0].failureCode, "repository_tests_failed");
  assert.equal(result.findings[0].testTargetPath, "scripts/intelligence-github-native-queue.test.mjs");
  assert.equal(result.findings[0].testTargetKind, "test");
  assert.equal(result.findings[0].targetPath, undefined);
  assert.equal(result.findings[0].historical, true);
});

test("re-intakes aged repository test failures for exact current-SHA replay without source inference", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "aged-repository-test-01",
      status: "failed",
      base_sha: "a".repeat(40),
      created_at: "2026-12-24T17:00:00.000Z",
      outcome: {
        failed_checks: ["action_dispatch:run_repository_tests"],
        checks: [{
          name: "action_dispatch:run_repository_tests",
          passed: false,
          failure_details: [{
            test: "repair runner integration",
            diagnostic: "location: '/home/runner/work/repo/repo/scripts/intelligence-github-native-repair-runner.test.mjs:977:1'"
          }]
        }]
      }
    }
  }], {
    nowMs: Date.parse("2026-12-26T17:00:00.000Z"),
    currentBaseSha: "b".repeat(40)
  });
  assert.equal(result.recordsOutsideWindow, 1);
  assert.equal(result.historicalRecordsWithRecognizedFailure, 1);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].failureCode, "repository_tests_failed");
  assert.equal(result.findings[0].testTargetPath, "scripts/intelligence-github-native-repair-runner.test.mjs");
  assert.equal(result.findings[0].targetPath, undefined);
  assert.equal(result.findings[0].historical, true);
});


test("classifies common repair failure families without exposing raw error messages", () => {
  const cases = [
    [{ name: "Error", code: "ECONNRESET", message: "private endpoint details" }, "network_failure"],
    [{ name: "TimeoutError", message: "private request details" }, "timeout"],
    [{ name: "Error", code: "EACCES", message: "private filesystem path" }, "permission_denied"],
    [{ name: "Error", message: "invalid config: private setting" }, "configuration_invalid"],
    [{ name: "Error", message: "schema validation failed: private payload" }, "validation_failure"],
    [{ name: "Error", message: "concurrent update conflict" }, "concurrency_conflict"],
    [{ name: "Error", message: "out of memory" }, "resource_exhausted"],
    [{ name: "Error", code: "d1_internal_error", message: "stage=recover_expired_max_attempts operation=task_claim" }, "d1_internal_error"],
    [{ name: "Error", message: "no such function: json_each" }, "d1_json1_unsupported"],
    [{ name: "Error", message: "D1 daily read quota exceeded" }, "d1_quota_exceeded"],
    [{ name: "Error", message: "D1 binding missing: env.DB" }, "d1_binding_missing"],
    [{ name: "TimeoutError", message: "D1 query timed out" }, "d1_query_timeout"],
    [{ name: "Error", message: "D1 schema mismatch: no such table" }, "d1_schema_mismatch"],
    [{ name: "Error", message: "migration failed while applying version 12" }, "migration_failure"],
    [{ name: "Error", message: "D1 database is locked during transaction" }, "d1_transaction_conflict"],
    [{ name: "Error", code: "d1_internal_error", message: "stage=recover_expired_max_attempts " + "diagnostic filler ".repeat(900) + " operation=task_claim" }, "d1_internal_error"]
  ];
  const result = analyzeRecentGithubNativeFailures(cases.map(([error], index) => ({
    mission: {
      id: "taxonomy" + String(index).padStart(3, "0"),
      created_at: "2026-12-26T10:00:00.000Z",
      scope: { patch_target_path: "scripts/application.mjs" },
      outcome: { success: false, error }
    }
  })), { nowMs: Date.parse("2026-12-26T11:00:00.000Z") });
  assert.deepEqual(result.failures.map(item => item.repairFailureClass), cases.map(([, expected]) => expected));
  assert.deepEqual(result.failures[7].repairFailureContext, { stage: "recover_expired_max_attempts", operation: "task_claim" });
  assert.ok(result.failures[7].repairFailureClasses.includes("d1_internal_error"));
  assert.deepEqual(result.failures[15].repairFailureContext, { stage: "recover_expired_max_attempts", operation: "task_claim" });
  assert.equal(JSON.stringify(result).includes("private"), false);
});


test("repair failure diagnosis preserves every co-occurring cause instead of selecting only the first", () => {
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "multicause001",
      created_at: "2026-12-28T10:00:00.000Z",
      scope: { patch_target_path: "scripts/application.mjs" },
      outcome: {
        success: false,
        error: {
          name: "Error",
          code: "ECONNRESET",
          message: "HTTP 503 service unavailable; SQLITE_BUSY database is locked; ENOSPC no space left on device"
        }
      }
    }
  }], { nowMs: Date.parse("2026-12-28T11:00:00.000Z") });
  assert.deepEqual(result.failures[0].repairFailureClasses, [
    "network_failure", "service_failure", "storage_failure", "database_failure"
  ]);
  assert.equal(result.failures[0].repairFailureClass, "network_failure");
  assert.equal(JSON.stringify(result).includes("database is locked"), false);
});

test("attaches the failure completion timestamp to exact repository-test findings", () => {
  const finishedAt = "2026-12-27T02:00:00.000Z";
  const result = analyzeRecentGithubNativeFailures([{
    name: "repository-tests.json",
    mission: {
      id: "repository-tests-current",
      base_sha: "a".repeat(40),
      created_at: "2026-12-27T01:59:00.000Z",
      outcome: {
        finished_at: finishedAt,
        checks: [{
          name: "action_dispatch:run_repository_tests", passed: false,
          failure_details: [{
            diagnostic: "location: '/workspace/scripts/current.test.mjs:18:4'"
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-27T02:01:00.000Z"), currentBaseSha: "a".repeat(40) });
  const finding = result.findings.find(item => item.failureCode === "repository_tests_failed");
  assert.equal(finding?.testTargetPath, "scripts/current.test.mjs");
  assert.equal(finding?.failureObservedAt, finishedAt);
});

test("routes unknown failed-check codes with exact test evidence into read-only test triage", () => {
  const testTargetPath = "scripts/unclassified-runtime.test.mjs";
  const result = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "unclassified-test-failure-01",
      status: "failed",
      base_sha: "b".repeat(40),
      created_at: "2026-12-27T15:00:00.000Z",
      scope: { test_target_path: testTargetPath, source_target_path: "scripts/unclassified_runtime_source.py" },
      outcome: {
        success: false,
        checks: [{
          name: "new_unmapped_test_runner_check",
          passed: false,
          failure_class: "assertion",
          failure_details: [{
            diagnostic: "location: '/workspace/scripts/unclassified-runtime.test.mjs:12:4'"
          }]
        }]
      }
    }
  }], { nowMs: Date.parse("2026-12-27T16:00:00.000Z"), currentBaseSha: "b".repeat(40) });
  const finding = result.findings.find(item =>
    item.failureCode === "unclassified_test_failure");
  assert.equal(finding?.testTargetPath, testTargetPath);
  assert.equal(finding?.testTargetKind, "test");
  assert.equal(finding?.targetPath, "scripts/unclassified_runtime_source.py");
  assert.equal(finding?.targetKind, "source");
  assert.equal(result.failures[0].failedChecks.includes("unclassified_test_failure"), true);
  assert.equal(JSON.stringify(result).includes("new_unmapped_test_runner_check"), false);
});


test("retains safe D1 failure class and recovery stage on read-only mission findings", () => {
  const mission = {
    id: "d1-recovery-stage",
    status: "failed",
    base_sha: "a".repeat(40),
    created_at: "2026-12-27T10:00:00.000Z",
    scope: { patch_target_path: "scripts/intelligence-github-native-task-queue.mjs" },
    outcome: {
      success: false,
      error: {
        code: "d1_internal_error",
        message: "stage=recover_expired_max_attempts operation=task_claim private-detail"
      }
    }
  };
  const result = readRecentGithubNativeFailures("failed", {
    nowMs: Date.parse("2026-12-27T11:00:00.000Z"),
    currentBaseSha: "a".repeat(40),
    pathExists: () => true,
    readDirectory: () => ["d1-recovery-stage.json"],
    readSource: () => JSON.stringify(mission)
  });
  const finding = result.findings.find(item => item.failureCode === "unclassified_repair_failure");
  assert.equal(finding?.repairFailureClass, "d1_internal_error");
  assert.deepEqual(finding?.repairFailureClasses, ["d1_internal_error"]);
  assert.deepEqual(finding?.repairFailureContext, {
    stage: "recover_expired_max_attempts", operation: "task_claim"
  });
  assert.equal(finding?.failureCode, "unclassified_repair_failure");
  assert.equal(JSON.stringify(result).includes("private-detail"), false);
});


test("extracts TypeScript test targets from structured and truncated failure diagnostics", () => {
  const structured = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "typescript-structured-failure",
      created_at: "2026-12-29T20:00:00.000Z",
      scope: { patch_target_path: "scripts/intelligence-github-native-tick.mjs" },
      outcome: {
        error: 'isolated_repository_tests_not_verified_pass:{"failureDetails":[{"diagnostic":"location: \'/workspace/scripts/typed-runtime.test.ts:18:2\' AssertionError"}]}'
      }
    }
  }], { nowMs: Date.parse("2026-12-29T20:30:00.000Z") });
  assert.equal(structured.findings[0].testTargetPath, "scripts/typed-runtime.test.ts");
  assert.equal(structured.findings[0].testTargetKind, "test");

  const truncated = analyzeRecentGithubNativeFailures([{
    mission: {
      id: "typescript-truncated-failure",
      created_at: "2026-12-29T20:00:00.000Z",
      scope: { patch_target_path: "scripts/intelligence-github-native-tick.mjs" },
      outcome: {
        error: 'isolated_repository_tests_not_verified_pass:{"failureDetails":[{"diagnostic":"location: \'/workspace/scripts/truncated-runtime.test.ts:21:4\' AssertionError'
      }
    }
  }], { nowMs: Date.parse("2026-12-29T20:30:00.000Z") });
  assert.equal(truncated.findings[0].testTargetPath, "scripts/truncated-runtime.test.ts");
  assert.equal(truncated.findings[0].testTargetKind, "test");
});
