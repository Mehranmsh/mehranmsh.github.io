import test from "node:test";
import assert from "node:assert/strict";
import { buildDeterministicRoutinePlan } from "./intelligence-routine-planner.mjs";

const BASE_SHA = "6bd795e94432000852118af6cc73f07147270a10";
const ROUTINE = "service health check, repository quality check, source security audit, and repository inventory inspection";

test("routine mission seeds the fixed isolated repository test task for an immutable runner SHA", () => {
  const plan = buildDeterministicRoutinePlan(ROUTINE, { baseSha: BASE_SHA });
  assert.ok(plan);
  const task = plan.tasks.find(item => item.actionType === "run_repository_tests");
  assert.ok(task);
  assert.equal(task.baseSha, BASE_SHA);
  assert.equal(task.taskId, "repository-tests");
  const criterion = plan.acceptanceCriteria.find(item => item.id === "isolated-tests-passed");
  assert.ok(criterion);
  assert.deepEqual(criterion.evidence.map(item => [item.path, item.operator, item.expected]), [
    ["tests.total", "gte", 1],
    ["tests.failed", "equals", 0],
    ["passed", "equals", true]
  ]);
  assert.ok(plan.tasks.length <= 5);
  assert.ok(plan.acceptanceCriteria.length <= 8);
});

test("routine mission does not seed tests without an exact immutable SHA", () => {
  const plan = buildDeterministicRoutinePlan(ROUTINE, { baseSha: "not-a-sha" });
  assert.ok(plan);
  assert.equal(plan.tasks.some(item => item.actionType === "run_repository_tests"), false);
});

test("change requests are never downgraded into deterministic read-only test missions", () => {
  assert.equal(buildDeterministicRoutinePlan("fix service health and run repository tests", { baseSha: BASE_SHA }), null);
});
