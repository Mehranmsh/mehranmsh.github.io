import assert from "node:assert/strict";
import test from "node:test";
import { applyValidatedPatchSetInMemory, INTELLIGENCE_MULTI_FILE_PATCH_LIMITS } from "./intelligence-patch-set-apply.mjs";

const baseSha = "a".repeat(40);
const firstPath = "scripts/example-one.test.mjs";
const secondPath = "scripts/example-two.test.mjs";
const file = (targetPath, source, diff) => ({ targetPath, source, diff });
const first = file(firstPath, "const first = true;\n", `--- a/${firstPath}
+++ b/${firstPath}
@@ -1,1 +1,2 @@
 const first = true;
+export { first };
`);
const second = file(secondPath, "const second = true;\n", `--- a/${secondPath}
+++ b/${secondPath}
@@ -1,1 +1,2 @@
 const second = true;
+export { second };
`);

test("applies every file in a multi-file set in memory as one validated result", () => {
  const result = applyValidatedPatchSetInMemory({
    baseSha, expectedBaseSha: baseSha, summary: "Add coordinated exports to two modules",
    files: [first, second]
  });
  assert.equal(result.ok, true);
  assert.equal(result.fileCount, 2);
  assert.equal(result.changes[0].content, "const first = true;\nexport { first };\n");
  assert.equal(result.changes[1].content, "const second = true;\nexport { second };\n");
  assert.equal(result.mode, "in_memory_atomic_change_set");
});

test("rejects duplicate paths, unsafe paths, and file counts outside limits", () => {
  const input = { baseSha, expectedBaseSha: baseSha, summary: "Add coordinated exports to two modules", files: [first, second] };
  assert.equal(applyValidatedPatchSetInMemory({ ...input, files: [first, first] }).code, "invalid_or_duplicate_path");
  assert.equal(applyValidatedPatchSetInMemory({ ...input, files: [first, { ...second, targetPath: ".github/workflows/runner.yml" }] }).code, "invalid_or_duplicate_path");
  assert.equal(applyValidatedPatchSetInMemory({ ...input, files: [first] }).code, "invalid_file_count");
  assert.equal(applyValidatedPatchSetInMemory({ ...input, files: Array(5).fill(first).map((item, i) => ({ ...item, targetPath: `scripts/file-${i}.test.mjs` })) }).code, "invalid_file_count");
});

test("rejects the whole set when any file patch fails validation", () => {
  const invalid = { ...second, diff: second.diff.replace("const second = true;", "not the source") };
  const result = applyValidatedPatchSetInMemory({
    baseSha, expectedBaseSha: baseSha, summary: "Add coordinated exports to two modules",
    files: [first, invalid]
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "file_patch_rejected");
  assert.equal(result.targetPath, secondPath);
  assert.equal(result.changes, undefined);
});

test("enforces aggregate patch byte and changed-line limits", () => {
  assert.equal(INTELLIGENCE_MULTI_FILE_PATCH_LIMITS.maxFiles, 4);
  const huge = { ...second, diff: second.diff + "+".repeat(33000) + "\n" };
  assert.equal(applyValidatedPatchSetInMemory({
    baseSha, expectedBaseSha: baseSha, summary: "Add coordinated exports to two modules",
    files: [first, huge]
  }).code, "total_patch_size_invalid");
});
