import test from "node:test";
import assert from "node:assert/strict";
import { planBlockedTransientTaskRecovery } from "./intelligence-blocked-task-recovery.mjs";

function row(overrides = {}) {
  return {
    id: "legacy-task-1",
    status: "blocked",
    assigned_to: "mehran_intelligence",
    requires_approval: 0,
    action_type: "inspect_repository",
    attempts: 1,
    max_attempts: 3,
    last_error_code: "non_retryable_agent_error",
    result_text: JSON.stringify({
      failureCode: "http_5xx_server_error",
      stage: "agent_api_request",
      actionType: "inspect_repository",
      diagnostic: "Executor failure classified by an allowlisted signature."
    }),
    ...overrides
  };
}

test("recovers a legacy blocked HTTP 5xx task with bounded backoff", () => {
  const plan = planBlockedTransientTaskRecovery(row(), 1000);
  assert.deepEqual(plan, {
    nextStatus: "retry_wait",
    nextAttemptAt: new Date(31000).toISOString(),
    delaySeconds: 30,
    failureCode: "http_5xx_server_error"
  });
});

test("does not recover permanent HTTP failures or unknown diagnostics", () => {
  for (const failureCode of ["http_403_forbidden", "http_422_unprocessable", "executor_unknown_error"]) {
    const item = row({ result_text: JSON.stringify({
      failureCode, stage: "agent_api_request", actionType: "inspect_repository",
      diagnostic: "Executor failure classified by an allowlisted signature."
    }) });
    assert.equal(planBlockedTransientTaskRecovery(item, 1000), null, failureCode);
  }
});

test("does not exceed the configured retry budget", () => {
  assert.equal(planBlockedTransientTaskRecovery(row({ attempts: 3 }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ attempts: 2 }), 1000).delaySeconds, 60);
});

test("does not recover tasks requiring approval, quarantined tasks, or unsupported actions", () => {
  assert.equal(planBlockedTransientTaskRecovery(row({ requires_approval: 1 }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ quarantined: true }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ action_type: "wallet_transfer" }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ action_type: "propose_code_patch" }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ assigned_to: "customer" }), 1000), null);
});

test("rejects malformed, oversized, mismatched, or non-canonical diagnostic payloads", () => {
  assert.equal(planBlockedTransientTaskRecovery(row({ result_text: "HTTP 503 raw body" }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ result_text: "x".repeat(3001) }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ result_text: JSON.stringify({
    failureCode: "http_5xx_server_error", stage: "agent_api_request",
    actionType: "run_repository_tests", diagnostic: "Executor failure classified by an allowlisted signature."
  }) }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ result_text: JSON.stringify({
    failureCode: "http_5xx_server_error", stage: "agent_api_request",
    actionType: "inspect_repository", diagnostic: "Executor failure classified by an allowlisted signature.",
    rawMessage: "must not be inspected"
  }) }), 1000), null);
});

test("rejects non-canonical task state and invalid timestamps", () => {
  assert.equal(planBlockedTransientTaskRecovery(row({ status: "queued" }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row({ last_error_code: "retryable_agent_error" }), 1000), null);
  assert.equal(planBlockedTransientTaskRecovery(row(), Number.NaN), null);
});
