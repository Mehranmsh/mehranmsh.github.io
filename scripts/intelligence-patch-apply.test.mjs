import assert from "node:assert/strict";
import test from "node:test";
import { applyValidatedPatchInMemory } from "./intelligence-patch-apply.mjs";

const targetPath = "scripts/intelligence-capabilities.test.mjs";
const baseSha = "a".repeat(40);
const source = "const existing = true;\n";
const diff = `--- a/${targetPath}
+++ b/${targetPath}
@@ -1,0 +2,1 @@
+test("safe append", () => {});
`;

test("applies a validated append-only patch in memory", () => {
  const result = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source, targetPath,
    summary: "Append a focused regression test", diff
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, source + 'test("safe append", () => {});\n');
  assert.equal(result.mode, "in_memory_only");
});

test("rejects null and array input without throwing", () => {
  assert.deepEqual(applyValidatedPatchInMemory(null), { ok: false, code: "invalid_input" });
  assert.deepEqual(applyValidatedPatchInMemory([]), { ok: false, code: "invalid_input" });
});

test("rejects stale bases and oversized source input", () => {
  assert.equal(applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: "b".repeat(40), source, targetPath,
    summary: "Append a focused regression test", diff
  }).code, "stale_base_sha");
  assert.equal(applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: "x".repeat(128 * 1024) + "\n",
    targetPath, summary: "Append a focused regression test", diff
  }).code, "invalid_source");
});

test("preserves source files that do not end with a final newline", () => {
  const noFinalNewline = "const existing = true;";
  const result = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: noFinalNewline, targetPath,
    summary: "Append a focused regression test", diff
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, noFinalNewline + '\n' + 'test("safe append", () => {});');
  assert.equal(result.content.endsWith("\n"), false);
});

test("preserves a missing final newline when replacing the final source line", () => {
  const noFinalNewline = "const existing = true;";
  const replacement = `--- a/${targetPath}
+++ b/${targetPath}
@@ -1 +1 @@
-const existing = true;
+const updated = true;
`;
  const result = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: noFinalNewline, targetPath,
    summary: "Replace the confirmed source value", diff: replacement
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, "const updated = true;");
  assert.equal(result.content.endsWith("\n"), false);
});

test("rejects excessive source line counts", () => {
  const manyLines = "x\n".repeat(20001);
  assert.equal(applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: manyLines, targetPath,
    summary: "Append a focused regression test", diff
  }).code, "invalid_source");
});

test("applies a validated deletion and rejects a patch targeting another file", () => {
  const deletion = diff.replace("@@ -1,0 +2,1 @@", "@@ -1,1 +1,0 @@")
    .replace('+test("safe append", () => {});', "-const existing = true;");
  const deleted = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source, targetPath,
    summary: "Append a focused regression test", diff: deletion
  });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.content, "\n");
  const wrongPath = diff.replaceAll(targetPath, ".github/workflows/runner.yml");
  assert.equal(applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source, targetPath: ".github/workflows/runner.yml",
    summary: "Append a focused regression test", diff: wrongPath
  }).code, "path_not_allowed");
});


test("applies multi-file patches atomically against one immutable base", async () => {
  const { applyValidatedPatchesInMemory } = await import("./intelligence-patch-apply.mjs");
  const firstPath = "scripts/first.mjs";
  const secondPath = "scripts/second.mjs";
  const firstDiff = `--- a/${firstPath}
+++ b/${firstPath}
@@ -1,0 +2,1 @@
+export const first = true;
`;
  const secondDiff = `--- a/${secondPath}
+++ b/${secondPath}
@@ -1,1 +1,2 @@
 export const original = false;
+export const second = true;
`;
  const result = applyValidatedPatchesInMemory({
    baseSha, expectedBaseSha: baseSha, summary: "Apply two coordinated bounded source changes",
    files: [
      { targetPath: firstPath, source: "export const original = true;\n", diff: firstDiff },
      { targetPath: secondPath, source: "export const original = false;\n", diff: secondDiff }
    ]
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "in_memory_atomic");
  assert.equal(result.files.length, 2);
  assert.match(result.files[0].content, /first = true/);
  assert.match(result.files[1].content, /second = true/);
  const rejected = applyValidatedPatchesInMemory({
    baseSha, expectedBaseSha: baseSha, summary: "Reject the complete set when one target is stale",
    files: [
      { targetPath: firstPath, source: "export const original = true;\n", diff: firstDiff },
      { targetPath: secondPath, source: "different source\n", diff: secondDiff }
    ]
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "context_mismatch");
});


test("applies a create-file proposal only when the target is absent", async () => {
  const { applyValidatedCreateFileInMemory } = await import("./intelligence-patch-apply.mjs");
  const proposal = {
    baseSha,
    targetPath: "assets/js/missing-entry.js",
    ownerPath: "index.html",
    ownerSha256: "d".repeat(64),
    referenceSource: "./assets/js/missing-entry.js",
    referenceTag: "script",
    referenceAttribute: "src",
    referenceIndex: 2,
    content: "export const restored = true;\\n"
  };
  const created = applyValidatedCreateFileInMemory({
    baseSha, expectedBaseSha: baseSha, proposal, existingPaths: ["index.html"]
  });
  assert.equal(created.ok, true);
  assert.equal(created.operation, "create_file");
  assert.equal(created.content, proposal.content);
  assert.equal(created.mode, "in_memory_create_only");

  const collision = applyValidatedCreateFileInMemory({
    baseSha, expectedBaseSha: baseSha, proposal,
    existingPaths: ["index.html", "assets/js/missing-entry.js"]
  });
  assert.equal(collision.code, "create_target_already_exists");
  assert.equal(applyValidatedCreateFileInMemory({
    baseSha, expectedBaseSha: "b".repeat(40), proposal
  }).code, "stale_base_sha");
});


test("applies a control-plane recovery patch only when the explicit recovery lane is supplied", () => {
  const recoveryPath = "scripts/intelligence-github-native-queue.mjs";
  const recoverySource = "const queued = true;\n";
  const recoveryDiff = `--- a/${recoveryPath}
+++ b/${recoveryPath}
@@ -1,1 +1,1 @@
-const queued = true;
+const queued = false;
`;
  const ordinary = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: recoverySource,
    targetPath: recoveryPath, summary: "Repair a verified queue control-plane defect",
    diff: recoveryDiff
  });
  assert.equal(ordinary.ok, false);
  assert.equal(ordinary.code, "path_not_allowed");

  const recovered = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: recoverySource,
    targetPath: recoveryPath, summary: "Repair a verified queue control-plane defect",
    diff: recoveryDiff, lane: "control_plane_recovery"
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.content, "const queued = false;\n");
  assert.equal(recovered.mode, "in_memory_only");
});

test("rejects control-plane recovery lane for multi-file patch application", async () => {
  const { applyValidatedPatchesInMemory } = await import("./intelligence-patch-apply.mjs");
  const result = applyValidatedPatchesInMemory({
    baseSha, expectedBaseSha: baseSha, lane: "control_plane_recovery",
    summary: "Reject a multi-file control-plane recovery patch",
    files: [
      { targetPath: "scripts/first.mjs", source: "const a = true;\\n", diff: "x" },
      { targetPath: "scripts/second.mjs", source: "const b = true;\\n", diff: "y" }
    ]
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_patch_lane");
});


test("applies multiple separated hunks against original source coordinates atomically", () => {
  const multiSource = "const first = 1;\nconst second = 2;\nconst third = 3;\nconst fourth = 4;\n";
  const multiDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -1,1 +1,2 @@",
    "-const first = 1;",
    "+const first = 10;",
    "+const firstExtra = true;",
    "@@ -3,1 +4,1 @@",
    "-const third = 3;",
    "+const third = 30;",
    ""
  ].join("\n");
  const result = applyValidatedPatchInMemory({
    baseSha, expectedBaseSha: baseSha, source: multiSource, targetPath,
    summary: "Repair separated verified source statements", diff: multiDiff
  });
  assert.equal(result.ok, true);
  assert.equal(result.content,
    "const first = 10;\nconst firstExtra = true;\nconst second = 2;\nconst third = 30;\nconst fourth = 4;\n");
});
