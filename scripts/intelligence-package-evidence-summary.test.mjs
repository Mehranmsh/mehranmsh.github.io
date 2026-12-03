import test from "node:test";
import assert from "node:assert/strict";
import { summarizeIntelligenceWorkPackage } from "./intelligence-package-evidence-summary.mjs";

test("summarizes retry-waiting package tasks without exposing IDs, payloads, or result content", () => {
  const summary = summarizeIntelligenceWorkPackage({
    workPackage: {
      status: "waiting_retry",
      counts: { total: 3, completed: 2, retryWaiting: 1 },
      objectiveVerification: { verified: false, passed: 1, total: 2, reason: "acceptance_criteria_unproven" }
    },
    tasks: [
      { id: "secret-task-id", action_type: "inspect_repository", status: "completed", attempts: 1, max_attempts: 3, result_text: "{private report}", action_payload: "{private payload}" },
      { id: "another-id", action_type: "source_security_audit", status: "completed", attempts: 1, max_attempts: 3, result_text: "{}" },
      { id: "third-id", action_type: "run_repository_tests", status: "retry_wait", attempts: 2, max_attempts: 3, next_attempt_at: "1970-01-01T00:00:02.000Z", last_error_code: "http_503", result_text: "" }
    ],
    reportStorage: { stored: false, reason: "internal_store_error" }
  }, 1000);

  assert.equal(summary.packageStatus, "waiting_retry");
  assert.equal(summary.counts.total, 3);
  assert.equal(summary.objectiveVerification.reason, "acceptance_criteria_unproven");
  assert.equal(summary.tasks[2].retryDue, false);
  assert.equal(summary.tasks[2].retryAt, "1970-01-01T00:00:02.000Z");
  assert.equal(summary.tasks[2].lastErrorCode, "http_503");
  assert.equal(summary.tasks[0].hasResult, true);
  assert.equal(summary.reportStored, false);
  const serialized = JSON.stringify(summary);
  assert.doesNotMatch(serialized, /secret-task-id|another-id|third-id|private report|private payload|action_payload|result_text/);
});

test("bounds task rows and normalizes untrusted diagnostic values", () => {
  const summary = summarizeIntelligenceWorkPackage({
    workPackage: { status: "unknown-status", counts: { total: -1 }, objectiveVerification: { reason: "arbitrary free text" } },
    tasks: Array.from({ length: 25 }, () => ({
      action_type: "untrusted-action", status: "unknown-status", attempts: 9999999,
      last_error_code: "raw error text with secrets"
    }))
  });
  assert.equal(summary.packageStatus, "unknown");
  assert.equal(summary.counts.total, null);
  assert.equal(summary.objectiveVerification.reason, "unknown");
  assert.equal(summary.tasks.length, 20);
  assert.equal(summary.tasks[0].actionType, "other");
  assert.equal(summary.tasks[0].status, "unknown");
  assert.equal(summary.tasks[0].attempts, 1000);
  assert.equal(summary.tasks[0].lastErrorCode, null);
});
