import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGithubNativeMission } from "./intelligence-github-native-queue.mjs";
import { observeGithubNativeFindings } from "./intelligence-github-native-tick.mjs";

test("GitHub-native routine checks stay independent when AI is enabled for complex analysis", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-github-native-policy-"));
  try {
    process.chdir(root);
    for (const path of [
      "worker.js",
      "wrangler.jsonc",
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      ".github/workflows/intelligence-github-native.yml",
      ".github/workflows/mehran-intelligence-runner.yml",
      "scripts/intelligence-self-improvement.mjs",
      "scripts/intelligence-routine-planner.mjs",
      "scripts/intelligence-ai-policy.mjs"
    ]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), path === "wrangler.jsonc"
        ? JSON.stringify({ vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" }, triggers: { crons: ["17 * * * *"] } })
        : "// fixture\n");
    }

    const observed = observeGithubNativeFindings();
    assert.deepEqual(observed.findings, []);
    assert.equal(observed.independence.automaticAiEnabledInConfig, true);
    assert.equal(observed.independence.aiRequiredForThisTick, false);
    assert.equal(observed.independence.d1RequiredForThisTick, false);

    const mission = {
      id: "native-policy-test",
      objective: "Verify deterministic routine checks",
      base_sha: "a".repeat(40)
    };
    const outcome = executeGithubNativeMission({
      name: "native-policy-test.json",
      path: join(root, "queue", "native-policy-test.json"),
      mission
    }, { baseSha: "a".repeat(40) });
    assert.equal(outcome.success, true);
    assert.equal(outcome.d1_required, false);
    assert.equal(outcome.ai_required, false);
    assert.equal(outcome.failed_checks.length, 0);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
