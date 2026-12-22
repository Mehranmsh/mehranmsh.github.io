import assert from "node:assert/strict";
import test from "node:test";
import { createPatchArtifactRecord, verifyPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";

const targetPath = "scripts/intelligence-capabilities.test.mjs";
const validInput = {
  proposalId: "123e4567-e89b-42d3-a456-426614174000",
  createdAt: "2026-11-26T00:00:00.000Z",
  baseSha: "a".repeat(40),
  targetPath,
  targetPaths: [targetPath],
  summary: "Add a focused regression test",
  diff: `--- a/${targetPath}
+++ b/${targetPath}
@@ -10,0 +11,1 @@
+test("artifact regression", () => {});
`
};

test("creates and verifies a canonical patch artifact", async () => {
  const created = await createPatchArtifactRecord(validInput);
  assert.equal(created.ok, true);
  const verified = await verifyPatchArtifactRecord(created.artifact, created.artifactSha256);
  assert.equal(verified.ok, true);
  assert.equal(verified.mode, "verify_only");
});

test("rejects malformed UUIDs instead of accepting arbitrary hyphen placement", async () => {
  for (const proposalId of [
    "------------------------------------",
    "12345678-1234-1234-1234-123456789abc",
    "123e4567e89b42d3a45642661417400000"
  ]) {
    const result = await createPatchArtifactRecord({ ...validInput, proposalId });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid_proposal_id");
  }
});

test("verifier rejects malformed identifiers and non-canonical timestamps", async () => {
  const created = await createPatchArtifactRecord(validInput);
  assert.equal(created.ok, true);
  const malformedId = { ...created.artifact, proposalId: "------------------------------------" };
  assert.equal((await verifyPatchArtifactRecord(malformedId, created.artifactSha256)).code, "invalid_artifact_metadata");
  const malformedDate = { ...created.artifact, createdAt: "2026-11-26" };
  assert.equal((await verifyPatchArtifactRecord(malformedDate, created.artifactSha256)).code, "invalid_artifact_metadata");
  const nonStringDate = { ...created.artifact, createdAt: { toString: () => "2026-11-26T00:00:00.000Z" } };
  assert.equal((await verifyPatchArtifactRecord(nonStringDate, created.artifactSha256)).code, "invalid_artifact_metadata");
});

test("verifier rejects unexpected artifact fields and tampered digests", async () => {
  const created = await createPatchArtifactRecord(validInput);
  assert.equal(created.ok, true);
  assert.equal((await verifyPatchArtifactRecord({ ...created.artifact, trusted: true }, created.artifactSha256)).code, "artifact_schema_mismatch");
  const tamperedDiff = created.artifact.diff.replace('+test("artifact regression", () => {});', '+test("artifact tampered", () => {});');
  assert.equal((await verifyPatchArtifactRecord({ ...created.artifact, diff: tamperedDiff }, created.artifactSha256)).code, "diff_digest_mismatch");
});

const secondTargetPath = "scripts/intelligence-routine-planner.test.mjs";
const multiFileInput = {
  ...validInput,
  files: [
    { targetPath, diff: validInput.diff },
    { targetPath: secondTargetPath, diff: `--- a/${secondTargetPath}
+++ b/${secondTargetPath}
@@ -10,0 +11,1 @@
+test("second artifact regression", () => {});
` }
  ]
};

test("creates and verifies a canonical version-two multi-file artifact", async () => {
  const created = await createPatchArtifactRecord(multiFileInput);
  assert.equal(created.ok, true);
  assert.equal(created.artifact.schemaVersion, 2);
  assert.deepEqual(created.artifact.targetPaths, [targetPath, secondTargetPath]);
  assert.equal(created.artifact.files.length, 2);
  const verified = await verifyPatchArtifactRecord(created.artifact, created.artifactSha256);
  assert.equal(verified.ok, true);
  assert.equal(verified.targetPaths.length, 2);
});

test("rejects duplicate paths, mismatched paths, tampering, and aggregate limits in version two", async () => {
  const duplicate = await createPatchArtifactRecord({
    ...validInput,
    files: [multiFileInput.files[0], { ...multiFileInput.files[1], targetPath }]
  });
  assert.equal(duplicate.code, "invalid_or_duplicate_path");
  const created = await createPatchArtifactRecord(multiFileInput);
  assert.equal(created.ok, true);
  const tampered = {
    ...created.artifact,
    files: created.artifact.files.map((file, index) => index ? file : { ...file, diff: file.diff + "+tampered\\n" })
  };
  assert.equal((await verifyPatchArtifactRecord(tampered, created.artifactSha256)).code, "diff_digest_mismatch");
  const tooMany = await createPatchArtifactRecord({
    ...validInput,
    files: Array.from({ length: 241 }, (_, index) => ({
      targetPath: `scripts/extra-${index}.mjs`,
      diff: `--- a/scripts/extra-${index}.mjs
+++ b/scripts/extra-${index}.mjs
@@ -1,0 +2,1 @@
+test("bounded", () => {});
`
    }))
  });
  assert.equal(tooMany.code, "invalid_file_count");
});


test("creates and verifies a strict create-file artifact with exact HTML reference evidence", async () => {
  const created = await createPatchArtifactRecord({
    operation: "create_file",
    proposalId: "223e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-18T00:00:00.000Z",
    baseSha: "c".repeat(40),
    targetPath: "assets/js/missing-entry.js",
    ownerPath: "index.html",
    ownerSha256: "d".repeat(64),
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 2,
    summary: "Restore the exact missing local script referenced by the page",
    content: "export const restored = true;\\n"
  });
  assert.equal(created.ok, true);
  assert.equal(created.artifact.schemaVersion, 3);
  assert.equal(created.artifact.operation, "create_file");
  const verified = await verifyPatchArtifactRecord(created.artifact, created.artifactSha256);
  assert.equal(verified.ok, true);
  assert.equal(verified.operation, "create_file");
  assert.deepEqual(verified.targetPaths, ["assets/js/missing-entry.js"]);

  const tampered = {
    ...created.artifact,
    createFile: { ...created.artifact.createFile, content: "export const altered = true;\\n" }
  };
  assert.equal((await verifyPatchArtifactRecord(tampered, created.artifactSha256)).code,
    "create_file_content_digest_mismatch");
});

test("create-file artifacts reject a forged owner reference or stale base", async () => {
  const base = {
    operation: "create_file",
    proposalId: "323e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-18T00:00:00.000Z",
    baseSha: "c".repeat(40),
    targetPath: "assets/js/missing-entry.js",
    ownerPath: "index.html",
    ownerSha256: "d".repeat(64),
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 2,
    summary: "Restore the exact missing local script referenced by the page",
    content: "export const restored = true;\\n"
  };
  assert.equal((await createPatchArtifactRecord({ ...base, referenceAttribute: "href" })).code,
    "reference_identity_invalid");
  assert.equal((await createPatchArtifactRecord({ ...base, baseSha: "not-a-commit-sha" })).code,
    "stale_base_sha");
});


test("persists and verifies the explicit single-file control-plane recovery lane", async () => {
  const recoveryPath = "scripts/intelligence-github-native-queue.mjs";
  const recoveryInput = {
    ...validInput,
    lane: "control_plane_recovery",
    targetPath: recoveryPath,
    targetPaths: [recoveryPath],
    diff: `--- a/${recoveryPath}
+++ b/${recoveryPath}
@@ -10,0 +11,1 @@
+// verified recovery-lane artifact
`
  };
  const created = await createPatchArtifactRecord(recoveryInput);
  assert.equal(created.ok, true);
  assert.equal(created.artifact.schemaVersion, 4);
  assert.equal(created.artifact.lane, "control_plane_recovery");
  const verified = await verifyPatchArtifactRecord(created.artifact, created.artifactSha256);
  assert.equal(verified.ok, true);
  assert.equal(verified.lane, "control_plane_recovery");
  assert.deepEqual(verified.targetPaths, [recoveryPath]);
});

test("recovery artifacts reject forged lanes, unlisted targets, and multi-file proposals", async () => {
  const recoveryPath = "scripts/intelligence-github-native-queue.mjs";
  const created = await createPatchArtifactRecord({
    ...validInput,
    lane: "control_plane_recovery",
    targetPath: recoveryPath,
    targetPaths: [recoveryPath],
    diff: `--- a/${recoveryPath}
+++ b/${recoveryPath}
@@ -10,0 +11,1 @@
+// verified recovery-lane artifact
`
  });
  assert.equal(created.ok, true);
  assert.equal((await verifyPatchArtifactRecord({
    ...created.artifact, lane: "repair"
  }, created.artifactSha256)).code, "artifact_schema_mismatch");
  const unlisted = {
    ...created.artifact,
    targetPath: "scripts/worker-auth.mjs",
    diff: created.artifact.diff.replaceAll(recoveryPath, "scripts/worker-auth.mjs")
  };
  unlisted.diffSha256 = created.artifact.diffSha256;
  assert.equal((await verifyPatchArtifactRecord(unlisted, created.artifactSha256)).code, "path_not_allowed");
  const multi = await createPatchArtifactRecord({
    ...validInput,
    lane: "control_plane_recovery",
    files: multiFileInput.files
  });
  assert.equal(multi.ok, false);
  assert.equal(multi.code, "invalid_patch_lane");
});

test("ordinary repair artifacts retain the version-one schema", async () => {
  const created = await createPatchArtifactRecord(validInput);
  assert.equal(created.ok, true);
  assert.equal(created.artifact.schemaVersion, 1);
  assert.equal(Object.hasOwn(created.artifact, "lane"), false);
});
