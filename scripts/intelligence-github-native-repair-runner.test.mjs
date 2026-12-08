import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBoundedGithubNativeRepairMission,
  executeNextGithubNativeRepair
} from "./intelligence-github-native-repair-runner.mjs";

test("recognizes only bounded repair missions explicitly permitting patch proposals", () => {
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "bounded_app_repair", scope: { allowed_actions: ["inspect_repository", "propose_code_patch"] } }), true);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "auto_classify", scope: { allowed_actions: ["propose_code_patch"] } }), true);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "read_only_diagnostic", scope: { allowed_actions: ["propose_code_patch"] } }), false);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "bounded_app_repair", scope: { allowed_actions: ["inspect_repository"] } }), false);
  assert.equal(isBoundedGithubNativeRepairMission(null), false);
});

test("rejects stale repair bases without invoking AI or creating a proposal", async () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-stale-repair-"));
  try {
    process.chdir(root);
    mkdirSync("intelligence/github-native/queue", { recursive: true });
    mkdirSync("intelligence/github-native/completed", { recursive: true });
    mkdirSync("intelligence/github-native/failed", { recursive: true });
    const mission = {
      id: "native-stale-repair-test",
      mode: "bounded_app_repair",
      base_sha: "b".repeat(40),
      objective: "Remove the standalone debugger statement",
      scope: { mode: "bounded_app_repair", patch_target_path: "scripts/example.js", allowed_actions: ["propose_code_patch"] }
    };
    writeFileSync("intelligence/github-native/queue/mission.json", JSON.stringify(mission));
    const result = await executeNextGithubNativeRepair({ baseSha: "a".repeat(40) });
    assert.equal(result.success, false);
    assert.equal(result.ai_required, false);
    assert.match(result.error, /stale_mission_base_sha/);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/failed"), ["mission.json"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
