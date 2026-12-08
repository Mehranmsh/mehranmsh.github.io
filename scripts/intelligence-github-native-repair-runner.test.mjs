import test from "node:test";
import assert from "node:assert/strict";
import { isBoundedGithubNativeRepairMission } from "./intelligence-github-native-repair-runner.mjs";

test("recognizes only bounded repair missions explicitly permitting patch proposals", () => {
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "bounded_app_repair", scope: { allowed_actions: ["inspect_repository", "propose_code_patch"] } }), true);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "auto_classify", scope: { allowed_actions: ["propose_code_patch"] } }), true);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "read_only_diagnostic", scope: { allowed_actions: ["propose_code_patch"] } }), false);
  assert.equal(isBoundedGithubNativeRepairMission({ mode: "bounded_app_repair", scope: { allowed_actions: ["inspect_repository"] } }), false);
  assert.equal(isBoundedGithubNativeRepairMission(null), false);
});
