import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueGithubNativeMission, claimNextGithubNativeMission } from "./intelligence-github-native-queue.mjs";

test("diagnostic queue claimant skips bounded repair missions", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-isolation-"));
  try {
    process.chdir(root);
    const bounded = {
      id: "bounded-repair-001", mode: "bounded_app_repair",
      scope: { allowed_actions: ["propose_code_patch"] }
    };
    const diagnostic = { id: "diagnostic-001", mode: "read_only_diagnostic", scope: { allowed_actions: ["inspect_repository"] } };
    enqueueGithubNativeMission(bounded);
    enqueueGithubNativeMission(diagnostic);
    const claimed = claimNextGithubNativeMission();
    assert.equal(claimed.mission.id, diagnostic.id);
    assert.equal(claimNextGithubNativeMission().mission.id, diagnostic.id);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("diagnostic claimant leaves a repair-only queue untouched", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-queue-repair-only-"));
  try {
    process.chdir(root);
    enqueueGithubNativeMission({
      id: "bounded-repair-only", mode: "auto_classify",
      scope: { allowed_actions: ["inspect_repository", "propose_code_patch"] }
    });
    assert.equal(claimNextGithubNativeMission(), null);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
