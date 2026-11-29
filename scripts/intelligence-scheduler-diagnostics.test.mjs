import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntelligenceSchedulerError } from "./intelligence-scheduler-diagnostics.mjs";

test("scheduler diagnostics expose only bounded error categories", () => {
  const cases = [
    ["D1_ERROR: SQLITE_BUSY: database is locked", "database_busy"],
    ["no such column: task_state", "database_schema"],
    ["UNIQUE constraint failed: jobs.id", "database_constraint"],
    ["permission denied for operation", "permission_denied"],
    ["D1 binding is missing", "missing_binding"],
    ["The operation timed out", "timeout"],
    ["TypeError: fetch failed ECONNRESET", "network_failure"],
    ["Unexpected internal detail with token=secret-value", "unknown"],
    ["", "unknown"]
  ];
  for (const [message, expected] of cases) {
    assert.equal(classifyIntelligenceSchedulerError(message), expected);
  }
  const output = classifyIntelligenceSchedulerError("Unexpected internal detail with token=secret-value");
  assert.equal(output.includes("secret-value"), false);
  assert.ok(["database_busy","database_schema","database_constraint","permission_denied","missing_binding","timeout","network_failure","unknown"].includes(output));
});
