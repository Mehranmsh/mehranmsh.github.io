import test from "node:test";
import assert from "node:assert/strict";
import { areRequiredIntelligenceTasksComplete } from "./intelligence-package-completion.mjs";

test("optional queued and retry-wait tasks are deferred without blocking required completion", () => {
  assert.equal(areRequiredIntelligenceTasksComplete({ total: 4, completed: 3, optionalPendingCount: 1 }), true);
});

test("optional work already completed does not need deferred accounting", () => {
  assert.equal(areRequiredIntelligenceTasksComplete({ total: 4, completed: 4, optionalPendingCount: 0 }), true);
});

test("in-progress optional work is not treated as pending-deferred work", () => {
  assert.equal(areRequiredIntelligenceTasksComplete({ total: 4, completed: 3, optionalPendingCount: 0 }), false);
});

test("empty or malformed package counts fail closed", () => {
  for (const input of [
    { total: 0, completed: 0, optionalPendingCount: 0 },
    { total: 2, completed: 1, optionalPendingCount: -1 },
    { total: 2, completed: 1, optionalPendingCount: 0.5 },
    { total: 2, completed: Number.MAX_SAFE_INTEGER, optionalPendingCount: 1 },
    null
  ]) assert.equal(areRequiredIntelligenceTasksComplete(input), false);
});
