import test from "node:test";
import assert from "node:assert/strict";
import { buildIntelligenceRemediationPlan } from "./intelligence-remediation-planner.mjs";

test("remediation planner prioritizes unknown failures without pretending to know their root cause", () => {
  const plan = buildIntelligenceRemediationPlan({
    nonRetryableFailureDiagnostics: { categories: [
      { actionType: "inspect_repository", category: "other_non_retryable", taskCount: 67 },
      { actionType: "propose_code_patch", category: "other_non_retryable", taskCount: 21 },
      { actionType: "run_repository_tests", category: "schema_verification_failed", taskCount: 5 }
    ] },
    blockedTaskCauses: [{ cause: "dependency_terminal", taskCount: 19 }],
    taskEligibility: [{ eligibility: "dependency_pending", taskCount: 2 }]
  });
  assert.equal(plan.mode, "deterministic_read_only_plan");
  assert.equal(plan.status, "actionable_plan_available");
  assert.equal(plan.items[0].id, "collect_safe_failure_fingerprints");
  assert.equal(plan.items[0].count, 88);
  assert.match(plan.items[0].plan, /Root cause is not yet evidenced/);
  assert.ok(plan.items.some(item => item.id === "inspect_dependency_chain" && item.count === 19));
  assert.ok(plan.items.some(item => item.id === "inspect_pending_dependencies" && item.count === 2));
  assert.equal(plan.items.every(item => item.automaticExecution === false && item.requiresReview === true), true);
});

test("remediation plan is deterministic, bounded, and rejects unrecognized category labels", () => {
  const input = {
    nonRetryableFailureDiagnostics: { categories: [
      { category: "invented_instruction", taskCount: 4 },
      { category: "http_client_error", taskCount: 2 },
      { category: "invalid_input", taskCount: -8 },
      { category: "invalid_input", taskCount: 1 }
    ] },
    blockedTaskCauses: [{ cause: "dependency_terminal", taskCount: 3 }],
    taskEligibility: [{ eligibility: "dependency_pending", taskCount: 1 }]
  };
  const first = buildIntelligenceRemediationPlan(input);
  const second = buildIntelligenceRemediationPlan(input);
  assert.deepEqual(first, second);
  assert.ok(first.items.length <= 20);
  assert.equal(first.items.find(item => item.id === "collect_safe_failure_fingerprints").count, 4);
  assert.equal(first.safety.readOnly, true);
  assert.equal(first.safety.taskMutation, false);
  assert.equal(first.safety.automaticRetry, false);
  assert.equal(first.safety.sourceWrite, false);
  assert.equal(first.safety.aiInference, false);
  assert.equal(first.safety.secretAccess, false);
  assert.equal(first.safety.userDataAccess, false);
  assert.equal(first.safety.walletAccess, false);
  assert.equal(first.safety.transactionExecution, false);
});

test("empty diagnostics produce an explicit no-action plan", () => {
  const plan = buildIntelligenceRemediationPlan({});
  assert.equal(plan.status, "no_actionable_blockers");
  assert.deepEqual(plan.items, []);
});
