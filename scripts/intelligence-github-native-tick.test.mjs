import test from "node:test";
import assert from "node:assert/strict";
import { runGithubNativeIntelligenceTick } from "./intelligence-github-native-tick.mjs";

test("diagnostics-only tick observes findings but never creates, claims, or executes missions", () => {
  let observations = 0;
  const observed = { findings: [{ severity: "low", code: "fixture_finding", detail: "fixture" }], independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false } };
  const result = runGithubNativeIntelligenceTick({ baseSha: "a".repeat(40), diagnosticsOnly: true, observeFindings: () => { observations++; return structuredClone(observed); } });
  assert.equal(observations, 1); assert.equal(result.success, true); assert.equal(result.mode, "diagnostics_only");
  assert.equal(result.executionDisabled, true); assert.equal(result.reason, "repair_execution_disabled_by_policy");
  assert.deepEqual(result.selfRepair, { skipped: true, reason: "diagnostics_only" }); assert.equal(result.execution, null); assert.equal(result.queue, null);
  assert.equal(result.findings[0].code, "fixture_finding");
});


test("Python syntax and allowlisted JSON parse failures are emitted as structured repair findings", async () => {
  const { isAllowedDiagnosticSourcePath, inspectRepositoryJsonFiles } = await import("./intelligence-github-native-tick.mjs");
  assert.equal(isAllowedDiagnosticSourcePath("scripts/tool.py"), true);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/quality-check.py"), false);
  const checks = inspectRepositoryJsonFiles(
    ["scripts/settings.json", ".github/workflows/secret.json"],
    path => path === "scripts/settings.json" ? "{ invalid" : "{ invalid"
  );
  assert.equal(checks[0].reason, "invalid_json");
  assert.equal(checks[1].reason, "invalid_json");
});
