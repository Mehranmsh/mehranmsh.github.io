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
