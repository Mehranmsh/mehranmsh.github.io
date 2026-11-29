import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntelligenceSchedulerError, classifyIntelligenceSchedulerStage } from "./intelligence-scheduler-diagnostics.mjs";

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


test("scheduler diagnostics expose only allowlisted failure stages", () => {
  assert.equal(classifyIntelligenceSchedulerStage("stage=record_claim_event; ReferenceError: private detail"), "record_claim_event");
  assert.equal(classifyIntelligenceSchedulerStage("stage=not_a_real_stage; token=secret"), "unknown");
  assert.equal(classifyIntelligenceSchedulerStage("unstructured error token=secret"), "unknown");
  assert.equal(classifyIntelligenceSchedulerStage("stage=execute_report; token=secret"), "execute_report");
});
