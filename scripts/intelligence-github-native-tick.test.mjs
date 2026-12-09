import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGithubNativeIntelligenceTick } from "./intelligence-github-native-tick.mjs";

test("diagnostics-only tick observes findings but never creates, claims, or executes missions", () => {
  let observations = 0;
  const observed = { findings: [{ severity: "low", code: "fixture_finding", detail: "fixture" }], independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false } };
  const result = runGithubNativeIntelligenceTick({ baseSha: "a".repeat(40), diagnosticsOnly: true, observeFindings: () => { observations++; return structuredClone(observed); } });
  assert.equal(observations, 1); assert.equal(result.success, true); assert.equal(result.mode, "diagnostics_only");
  assert.equal(result.executionDisabled, true); assert.equal(result.reason, "repair_engine_not_certified");
  assert.deepEqual(result.selfRepair, { skipped: true, reason: "diagnostics_only" }); assert.equal(result.execution, null); assert.equal(result.queue, null);
  assert.equal(result.findings[0].code, "fixture_finding");
});


test("does not enqueue duplicate repair missions while a repair PR awaits merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-pending-repair-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    writeFileSync("intelligence/github-native/awaiting_merge/pending.json", JSON.stringify({
      id: "pending-repair-pr", status: "awaiting_merge",
      outcome: { pr_number: 42, repair_status: "awaiting_merge" }
    }));
    const result = runGithubNativeIntelligenceTick({
      baseSha: "b".repeat(40),
      observeFindings: () => ({
        findings: [{
          severity: "medium", code: "single_standalone_console_log",
          targetPath: "scripts/app.js", detail: "one confirmed console statement"
        }],
        operationalRisks: [],
        independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false }
      })
    });
    assert.equal(result.selfRepair.reason, "repair_pull_request_pending");
    assert.equal(result.selfRepair.awaiting_merge, 1);
    assert.equal(result.queue.queued, 0);
    assert.equal(result.queue.awaiting_merge, 1);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
