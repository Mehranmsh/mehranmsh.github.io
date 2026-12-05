import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedPatchPath, validatePatchProposal } from "./intelligence-patch-policy.mjs";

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

test("accepts bounded application and Worker implementation paths while excluding confidential control surfaces", () => {
  assert.equal(validatePatchProposal(base).ok, true);
  assert.equal(isAllowedPatchPath("worker.js"), true);
  for (const path of ["wrangler.toml", "wrangler.jsonc", ".github/workflows/runner.yml", ".env", "scripts/secrets.json", "src/auth-session.js", "scripts/intelligence-patch-policy.mjs"]) {
    assert.equal(isAllowedPatchPath(path), false, path);
  }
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

test("recovery supervisor and its tests are protected from autonomous patch proposals", () => {
  assert.equal(isAllowedPatchPath("scripts/intelligence-recovery-supervisor.cjs"), false);
  assert.equal(isAllowedPatchPath("scripts/intelligence-recovery-supervisor.test.cjs"), false);
  assert.equal(isAllowedPatchPath("scripts/quality-check.py"), false);
});
