import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntelligenceFailure, isActiveIntelligenceQuarantine } from "./intelligence-error-quarantine.mjs";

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
