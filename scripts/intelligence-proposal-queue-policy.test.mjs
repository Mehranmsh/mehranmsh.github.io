import test from "node:test";
import assert from "node:assert/strict";
import { validateQueuedPatchProposal } from "./intelligence-proposal-queue-policy.mjs";

const validRow = () => {
  const proposalId = "123e4567-e89b-42d3-a456-426614174000";
  const createdAt = "2026-12-02T10:20:30.000Z";
  return {
    proposal_id: proposalId,
    base_sha: "a".repeat(40),
    target_path: "scripts/app-module.mjs",
    summary: "Improve deterministic application module handling",
    artifact_path: "patch-proposals/2026/12/" + proposalId + ".json",
    artifact_sha256: "b".repeat(64),
    diff_sha256: "c".repeat(64),
    created_at: createdAt,
    attempt_count: 2
  };
};

test("valid stored proposal metadata is normalized for the bounded runner queue", () => {
  const result = validateQueuedPatchProposal(validRow());
  assert.equal(result.ok, true);
  assert.deepEqual(result.proposal, {
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    baseSha: "a".repeat(40),
    targetPath: "scripts/app-module.mjs",
    summary: "Improve deterministic application module handling",
    path: "patch-proposals/2026/12/123e4567-e89b-42d3-a456-426614174000.json",
    artifactSha256: "b".repeat(64),
    diffSha256: "c".repeat(64),
    createdAt: "2026-12-02T10:20:30.000Z",
    attemptCount: 2
  });
});

test("malformed oldest proposal records fail closed with precise safe reason codes", () => {
  const cases = [
    ["invalid_proposal_id", row => { row.proposal_id = "not-a-uuid"; }],
    ["invalid_base_sha", row => { row.base_sha = "main"; }],
    ["target_path_not_allowed", row => { row.target_path = "worker.js"; }],
    ["invalid_summary", row => { row.summary = "bad"; }],
    ["invalid_created_at", row => { row.created_at = "yesterday"; }],
    ["artifact_path_mismatch", row => { row.artifact_path = "patch-proposals/other.json"; }],
    ["invalid_artifact_digest", row => { row.artifact_sha256 = "not-a-digest"; }],
    ["invalid_diff_digest", row => { row.diff_sha256 = "not-a-digest"; }]
  ];
  for (const [code, mutate] of cases) {
    const row = validRow();
    mutate(row);
    const result = validateQueuedPatchProposal(row);
    assert.deepEqual(result, { ok: false, code }, code);
  }
  assert.deepEqual(validateQueuedPatchProposal(null), { ok: false, code: "invalid_record" });
});
