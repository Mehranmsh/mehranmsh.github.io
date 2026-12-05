import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { shouldRetryStaleSourceAuditCheckpoint } from "./intelligence-result-checkpoint-policy.mjs";

const checks = [
  "report_identity",
  "source_security_audit_schema",
  "source_audit_summary_invalid",
  "source_audit_checks_invalid"
];
const result = JSON.stringify({ mode: "legacy" });
const checkpoint = {
  phase: "result_ready",
  actionType: "source_security_audit",
  status: "completed",
  result,
  resultSha256: "a".repeat(64)
};

test("invalid legacy source-audit result checkpoint is eligible for one safe re-execution", () => {
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({
    actionType: "source_security_audit",
    acceptanceChecks: checks,
    checkpoint,
    result
  }), true);
});

test("stale-checkpoint recovery rejects other actions, mismatched results, and unrelated validation failures", () => {
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({ actionType: "inspect_repository", acceptanceChecks: checks, checkpoint, result }), false);
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({ actionType: "source_security_audit", acceptanceChecks: checks, checkpoint, result: result + " " }), false);
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({ actionType: "source_security_audit", acceptanceChecks: ["report_identity"], checkpoint, result }), false);
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({ actionType: "source_security_audit", acceptanceChecks: checks, checkpoint: { ...checkpoint, phase: "executing" }, result }), false);
  assert.equal(shouldRetryStaleSourceAuditCheckpoint({ actionType: "source_security_audit", acceptanceChecks: checks, checkpoint: { ...checkpoint, resultSha256: "invalid" }, result }), false);
});

test("Worker invalidates only the exact stale checkpoint and schedules a bounded retry", async () => {
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(worker, /shouldRetryStaleSourceAuditCheckpoint\(/);
  assert.match(worker, /checkpoint_json='\{\}'/);
  assert.match(worker, /status='retry_wait'.*last_error_code='stale_result_checkpoint'/);
  assert.match(worker, /stale_source_security_audit_checkpoint/);
  assert.match(worker, /Number\(before\.attempts \|\| 0\) < Number\(before\.max_attempts \|\| 3\)/);
});
