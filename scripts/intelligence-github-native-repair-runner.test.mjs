import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBoundedGithubNativeRepairMission,
  executeNextGithubNativeRepair,
  fetchGithubNativeAiPatchProposal
} from "./intelligence-github-native-repair-runner.mjs";
import { createPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";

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


test("AI patch client authenticates to the fixed Worker origin and verifies immutable artifact identity", async () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/example.mjs";
  const diff = [
    "--- a/scripts/example.mjs",
    "+++ b/scripts/example.mjs",
    "@@ -1,1 +1,1 @@",
    "-export const value = 1;",
    "+export const value = 2;",
    ""
  ].join("\n");
  const created = await createPatchArtifactRecord({
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-09T00:00:00.000Z",
    baseSha, targetPath, targetPaths: [targetPath], summary: "Correct the bounded example regression", diff
  });
  assert.equal(created.ok, true);
  let requested;
  const mission = {
    id: "ai-repair-mission-1",
    objective: "Repair the diagnosed JavaScript syntax error in scripts/example.mjs.",
    ai_required: true,
    scope: { ai_patch_allowed: true, patch_target_path: targetPath }
  };
  const result = await fetchGithubNativeAiPatchProposal({
    agentUrl: "https://mehran-msh-auth.mehran79mehran.workers.dev",
    ownerToken: "o".repeat(48), baseSha, mission,
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return new Response(JSON.stringify({
        success: true, artifact: created.artifact, artifactSha256: created.artifactSha256
      }), { status: 200 });
    }
  });
  assert.equal(result.artifactSha256, created.artifactSha256);
  assert.equal(result.artifact.baseSha, baseSha);
  assert.equal(requested.url, "https://mehran-msh-auth.mehran79mehran.workers.dev/agent/v1/github-native/patch-proposals/generate");
  assert.equal(requested.options.method, "POST");
  assert.equal(requested.options.headers.Authorization, "Bearer " + "o".repeat(48));
  assert.equal(JSON.parse(requested.options.body).targetPath, targetPath);
  assert.equal(JSON.parse(requested.options.body).requestId.length, 64);
});

test("AI patch client rejects arbitrary origins and Worker control-plane targets", async () => {
  const mission = {
    id: "ai-repair-mission-2", objective: "Repair source syntax",
    ai_required: true, scope: { ai_patch_allowed: true, patch_target_path: "worker.js" }
  };
  await assert.rejects(() => fetchGithubNativeAiPatchProposal({
    agentUrl: "https://attacker.example", ownerToken: "o".repeat(48),
    baseSha: "a".repeat(40), mission, fetchImpl: async () => { throw new Error("must not fetch"); }
  }), /ai_patch_request_not_authorized_or_bounded/);
});
