import assert from "node:assert/strict";
import test from "node:test";
import { validatePatchProposal } from "./intelligence-patch-policy.mjs";

const path = "scripts/intelligence-capabilities.test.mjs";
const base = {
  baseSha: "a".repeat(40),
  targetPaths: [path],
  summary: "Add a focused regression test",
  diff: `--- a/${path}
+++ b/${path}
@@ -1,1 +1,1 @@
-old
+new
`
};

test("accepts a structurally valid bounded test-only patch", () => {
  assert.equal(validatePatchProposal(base).ok, true);
});

test("rejects unsafe or excessive hunk line positions", () => {
  for (const position of ["9007199254740992", "1000001"]) {
    const input = { ...base, diff: base.diff.replace("@@ -1,1 +1,1 @@", `@@ -${position},1 +1,1 @@`) };
    assert.equal(validatePatchProposal(input).code, "invalid_hunk_position");
  }
});

test("rejects unsafe or excessive hunk counts", () => {
  for (const count of ["9007199254740992", "8193"]) {
    const input = { ...base, diff: base.diff.replace("@@ -1,1 +1,1 @@", `@@ -1,${count} +1,1 @@`) };
    assert.equal(validatePatchProposal(input).code, "invalid_hunk_counts");
  }
});

const sourcePath = "scripts/intelligence-bounded-response.mjs";
const sourceDiff = `--- a/${sourcePath}
+++ b/${sourcePath}
@@ -1,2 +1,2 @@
-export async function oldReader() {
+export async function readBoundedResponse() {
   return "bounded";
`;
test("allows only one context-anchored hunk for the bounded source utility", () => {
  const result = validatePatchProposal({ ...base, targetPaths: [sourcePath], diff: sourceDiff });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "single_hunk_source");
  assert.equal(result.contextLines, 1);
});
test("rejects source edits without context and multiple hunks", () => {
  const noContext = [
    `--- a/${sourcePath}`,
    `+++ b/${sourcePath}`,
    "@@ -1,1 +1,1 @@",
    "-export async function oldReader() {",
    "+export async function readBoundedResponse() {",
    ""
  ].join("\n");
    assert.equal(validatePatchProposal({ ...base, targetPaths: [sourcePath], diff: noContext }).code, "source_patch_requires_context");
  const multiple = sourceDiff.replace("  return \"bounded\";\n", "  return \"bounded\";\n@@ -4,1 +4,1 @@\n-old\n+new\n");
  assert.equal(validatePatchProposal({ ...base, targetPaths: [sourcePath], diff: multiple }).code, "multiple_hunks_not_allowed");
});
