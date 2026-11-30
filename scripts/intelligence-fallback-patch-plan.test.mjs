import test from "node:test";
import assert from "node:assert/strict";
import { buildFallbackPatchProposalTask } from "./intelligence-fallback-patch-plan.mjs";

const baseSha = "a".repeat(40);

test("automatic self-repair fallback creates one bounded proposal task", () => {
  const task = buildFallbackPatchProposalTask({
    mission: "Autonomous MEHRAN INTELLIGENCE self-repair cycle. Diagnose failures.",
    baseSha,
    automatic: true
  });
  assert.equal(task.actionType, "propose_code_patch");
  assert.equal(task.baseSha, baseSha);
  assert.equal(task.targetPath, "scripts/intelligence-remediation-planner.mjs");
  assert.deepEqual(task.dependsOn, []);
  assert.match(task.objective, /insufficient_evidence/);
});

test("fallback does not create patch tasks for manual missions or missing/stale identity", () => {
  assert.equal(buildFallbackPatchProposalTask({ mission: "self-repair", baseSha, automatic: false }), null);
  assert.equal(buildFallbackPatchProposalTask({ mission: "general request", baseSha, automatic: true }), null);
  assert.equal(buildFallbackPatchProposalTask({ mission: "self-repair", baseSha: "unknown", automatic: true }), null);
});
