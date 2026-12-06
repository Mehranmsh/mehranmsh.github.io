import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntelligenceFailure, isActiveIntelligenceQuarantine, shouldRetryIntelligenceTaskResult } from "./intelligence-error-quarantine.mjs";

test("transient infrastructure failures remain eligible for bounded retry", () => {
  const result = classifyIntelligenceFailure("fetch failed: upstream unavailable");
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("known validation blockers are blocked without unknown-error quarantine", () => {
  const result = classifyIntelligenceFailure("Task result failed independent schema verification");
  assert.equal(result.kind, "known_permanent");
  assert.equal(result.quarantine, false);
});

test("unclassified failures are quarantined fail-closed", () => {
  const result = classifyIntelligenceFailure("Unexpected executor invariant 0xDEADBEEF");
  assert.equal(result.kind, "unknown");
  assert.equal(result.quarantine, true);
  assert.equal(result.reasonCode, "unknown_execution_error");
});

test("quarantine validation accepts only active unknown-error records", () => {
  assert.equal(isActiveIntelligenceQuarantine({task_id:"t1",status:"active",reason_code:"unknown_execution_error"}), true);
  assert.equal(isActiveIntelligenceQuarantine({task_id:"t1",status:"released",reason_code:"unknown_execution_error"}), false);
  assert.equal(isActiveIntelligenceQuarantine({task_id:"t1",status:"active",reason_code:"known_execution_blocker"}), false);
});


test("HTTP 429 is transient and HTTP 422 remains a permanent validation blocker", () => {
  assert.equal(classifyIntelligenceFailure("HTTP 429").kind, "transient");
  assert.equal(classifyIntelligenceFailure("HTTP 422").kind, "known_permanent");
});

test("structured safe executor codes preserve retry and quarantine policy", () => {
  const classify = failureCode => classifyIntelligenceFailure(JSON.stringify({ failureCode }));
  assert.equal(classify("rate_limited").kind, "transient");
  assert.equal(classify("timeout").kind, "transient");
  assert.equal(classify("http_conflict_retryable").kind, "transient");
  assert.equal(classify("http_conflict_or_stale_claim").kind, "known_permanent");
  assert.equal(classify("module_resolution").kind, "known_permanent");
  assert.equal(classify("executor_precondition_failed").kind, "known_permanent");
  assert.equal(classify("unclassified_executor_error").kind, "unknown");
  assert.equal(classify("unclassified_executor_error").quarantine, true);
});


test("structured patch-generation HTTP 5xx diagnostics remain eligible for bounded retry", () => {
  const result = classifyIntelligenceFailure(JSON.stringify({
    failureCode: "patch_generation_rejected",
    diagnosticCode: "model_request_failed",
    httpStatus: 502
  }));
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("structured network transport failures remain eligible for bounded retry", () => {
  const result = classifyIntelligenceFailure(JSON.stringify({ failureCode: "network_transport" }));
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("HTTP 408 request timeouts remain eligible for bounded retry", () => {
  const result = classifyIntelligenceFailure("Agent API HTTP 408: request timeout");
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("allowlisted transport codes in safe diagnostics remain transient", () => {
  const result = classifyIntelligenceFailure(JSON.stringify({
    failureCode: "unclassified_executor_error",
    transportCode: "ECONNRESET"
  }));
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("executor HTTP failure codes map to the intended retry and permanent-block policies", () => {
  const classify = failureCode => classifyIntelligenceFailure(JSON.stringify({ failureCode }));
  assert.equal(classify("http_5xx_server_error").kind, "transient");
  assert.equal(classify("http_429_rate_limited").kind, "transient");
  for (const code of [
    "http_400_bad_request",
    "http_401_unauthorized",
    "http_403_forbidden",
    "http_404_route_missing",
    "http_409_conflict",
    "http_422_unprocessable"
  ]) {
    assert.equal(classify(code).kind, "known_permanent", code);
  }
});

test("runner retry flag is enabled only for blocked transient failures", () => {
  assert.equal(shouldRetryIntelligenceTaskResult("blocked", JSON.stringify({ failureCode: "http_5xx_server_error" })), true);
  assert.equal(shouldRetryIntelligenceTaskResult("blocked", JSON.stringify({ failureCode: "http_429_rate_limited" })), true);
  assert.equal(shouldRetryIntelligenceTaskResult("blocked", JSON.stringify({ failureCode: "http_403_forbidden" })), false);
  assert.equal(shouldRetryIntelligenceTaskResult("blocked", JSON.stringify({ failureCode: "executor_unknown_error" })), false);
  assert.equal(shouldRetryIntelligenceTaskResult("completed", JSON.stringify({ failureCode: "http_5xx_server_error" })), false);
});


test("retries one corrected context-only generated diff when the safe shape evidence is exact", () => {
  const result = classifyIntelligenceFailure("Bounded runner failed: http_input_rejected. Safe diagnostic: " + JSON.stringify({
    actionType: "propose_code_patch",
    stage: "generated_diff_validation",
    diagnosticCode: "generated_diff_validation_failed",
    validationReason: "contains_non_addition",
    correctiveRetryAttempted: true,
    diffShape: {
      exactPath: true,
      thirdLineLooksLikeHunk: true,
      additions: 0,
      deletions: 0,
      contexts: 1
    }
  }));
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});


test("retries the actual runner diagnostic shape with correctiveRetryAttempted nested under diffShape", () => {
  const result = classifyIntelligenceFailure("Bounded runner failed: http_input_rejected. Safe diagnostic: " + JSON.stringify({
    version: 1,
    actionType: "propose_code_patch",
    phase: "execute",
    stage: "generated_diff_validation",
    failureCode: "http_input_rejected",
    diagnosticCode: "generated_diff_validation_failed",
    validationReason: "contains_non_addition",
    diffShape: {
      lineCount: 10,
      exactPath: true,
      thirdLineLooksLikeHunk: true,
      additions: 0,
      deletions: 0,
      contexts: 7,
      canonicalizerApplied: false,
      correctiveRetryAttempted: true
    },
    httpStatus: 400,
    apiOperation: "agent_api",
    retryable: true
  }));
  assert.equal(result.kind, "transient");
  assert.equal(result.quarantine, false);
});

test("does not retry generated diff failures without exact context-only evidence", () => {
  const base = {
    actionType: "propose_code_patch",
    stage: "generated_diff_validation",
    diagnosticCode: "generated_diff_validation_failed",
    validationReason: "contains_non_addition",
    correctiveRetryAttempted: true,
    diffShape: { exactPath: true, thirdLineLooksLikeHunk: true, additions: 0, deletions: 0, contexts: 1 }
  };
  const cases = [
    { ...base, correctiveRetryAttempted: false },
    { ...base, correctiveRetryAttempted: undefined, diffShape: { ...base.diffShape, correctiveRetryAttempted: false } },
    { ...base, actionType: "inspect_repository" },
    { ...base, diffShape: { ...base.diffShape, exactPath: false } },
    { ...base, diffShape: { ...base.diffShape, additions: 1 } },
    { ...base, validationReason: "path_mismatch" }
  ];
  for (const diagnostic of cases) {
    const result = classifyIntelligenceFailure("Safe diagnostic: " + JSON.stringify(diagnostic));
    assert.equal(result.kind, "known_permanent");
    assert.equal(result.quarantine, false);
  }
});
