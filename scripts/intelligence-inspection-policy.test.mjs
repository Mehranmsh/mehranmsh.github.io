import test from "node:test";
import assert from "node:assert/strict";
import {
  getIntelligenceInspectionCheckpointPaths,
  isAllowedIntelligenceInspectionCheckpointPath
} from "./intelligence-inspection-policy.mjs";

test("inspection checkpoint allowlist includes the self-repair planning and proposal modules", () => {
  for (const path of [
    "worker.js",
    "scripts/intelligence-remediation-planner.mjs",
    "scripts/intelligence-remediation-planner.test.mjs",
    "scripts/intelligence-routine-planner.mjs",
    "scripts/intelligence-routine-planner.test.mjs",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-self-improvement.test.mjs",
    "scripts/intelligence-patch-generation-service.mjs",
    "scripts/intelligence-private-patch-store.mjs",
    "scripts/intelligence-proposal-pr-runner.mjs",
    ".github/workflows/mehran-intelligence-runner.yml"
  ]) {
    assert.equal(isAllowedIntelligenceInspectionCheckpointPath(path), true, path);
  }
});

test("inspection checkpoint allowlist remains exact and rejects sensitive or unreviewed paths", () => {
  for (const path of [
    ".env",
    ".github/workflows/deploy.yml",
    "scripts/auth-secrets.mjs",
    "scripts/wallet.mjs",
    "private/user-data.json",
    "scripts/unknown-module.mjs",
    "../worker.js",
    ""
  ]) {
    assert.equal(isAllowedIntelligenceInspectionCheckpointPath(path), false, path);
  }
  assert.ok(getIntelligenceInspectionCheckpointPaths().length >= 11);
});
