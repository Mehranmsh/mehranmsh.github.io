import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedTestAuthoringTarget, isAllowedTestAuthoringSource, isAllowedUIAIPatchTarget, isTestSourcePath, isAllowedInspectionPath, normalizeInspectionPaths, validatePatchProposal, validateControlPlaneRecoveryPatchProposal, isAllowedControlPlaneRecoveryTarget } from "./intelligence-patch-policy.mjs";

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
  assert.equal(isAllowedPatchPath("privacy.html"), true);
  assert.equal(isAllowedPatchPath("terms.html"), true);
  assert.equal(isAllowedPatchPath("ai-singer/server.py"), true);
  assert.equal(isAllowedPatchPath("engine/preflight.py"), true);
  assert.equal(isAllowedPatchPath("intelligence/github-native/queue/mission.json"), false);
  for (const path of ["wrangler.toml", "wrangler.jsonc", ".github/workflows/runner.yml", ".env", "scripts/secrets.json", "src/auth-session.js", "scripts/intelligence-patch-policy.mjs"]) {
    assert.equal(isAllowedPatchPath(path), false, path);
  }
});

test("normalizes AI-selected inspection paths to the strict allowlist and fixed fallback", () => {
  assert.deepEqual(normalizeInspectionPaths([
    "../../.env",
    "worker.js",
    "worker.js",
    "scripts/intelligence-agent.mjs",
    ".github/workflows/runner.yml",
    "src/app.mjs",
    "pages/home.html",
    "components/card.jsx",
    "modules/core.ts",
    "assets/js/app.js",
    "public/js/app.js"
  ]), [
    "worker.js",
    "scripts/intelligence-agent.mjs",
    "src/app.mjs",
    "pages/home.html",
    "components/card.jsx",
    "modules/core.ts"
  ]);
  assert.deepEqual(normalizeInspectionPaths(["../../.env", ".github/workflows/runner.yml", 42]), ["@app-inventory"]);
  assert.deepEqual(normalizeInspectionPaths(null), ["@app-inventory"]);
  assert.equal(isAllowedInspectionPath("@app-inventory"), true);
});

test("allows CommonJS source and test artifacts for read-only inspection", () => {
  assert.equal(isAllowedInspectionPath("scripts/runtime.cjs"), true);
  assert.equal(isAllowedInspectionPath("scripts/runtime.test.cjs"), true);
  assert.equal(isAllowedTestAuthoringTarget("scripts/runtime.test.cjs"), true);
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


test("HTML and CSS test fixtures are excluded from every automatic repair lane", () => {
  for (const path of [
    "pages/example.test.html",
    "components/widget.spec.html",
    "assets/css/theme.test.css",
    "public/css/theme.spec.css",
    "pages/legacy_test.html",
    "assets/css/test-theme.css"
  ]) {
    assert.equal(isTestSourcePath(path), true, path);
    assert.equal(isAllowedAIPatchTarget(path), false, path);
    assert.equal(isAllowedUIAIPatchTarget(path), false, path);
  }
  assert.equal(isAllowedUIAIPatchTarget("pages/home.html"), true);
  assert.equal(isAllowedUIAIPatchTarget("assets/css/theme.css"), true);
});

test("MTS and CTS test files remain excluded from import and repair eligibility", () => {
  for (const path of ["scripts/example.test.mts", "scripts/example.spec.cts", "scripts/test-example.mts"]) {
    assert.equal(isTestSourcePath(path), true, path);
    assert.equal(isAllowedAIPatchTarget(path), false, path);
  }
  assert.equal(isAllowedAIPatchTarget("scripts/runtime.mts"), false);
  assert.equal(isAllowedAIPatchTarget("scripts/runtime.cts"), false);
});

test("AI repair covers Intelligence modules while retaining test and trust-boundary exclusions", () => {
  assert.equal(isAllowedAIPatchTarget("scripts/example.mjs"), true);
  assert.equal(isAllowedAIPatchTarget("scripts/nested/example.js"), true);
  for (const path of [
    "scripts/example.test.mjs",
    "scripts/example.test.tsx",
    "scripts/example.test.mts",
    "scripts/example.spec.cts",
    "scripts/example.spec.js",
    "scripts/test-example.mjs",
    "scripts/test_example.py",
    "scripts/legacy_test.py",
    "scripts/nested/legacy_test.py",
    "scripts/nested/test-fixtures/example.js",
    "scripts/../src/example.js",
    "src/auth-session.js",
    "scripts/secrets.json"
  ]) {
    assert.equal(isAllowedAIPatchTarget(path), false, path);
  }
  for (const path of [
    "src/example.js", "src/nested/module.mjs", "pages/home.js",
    "components/card.js", "modules/core.py", "social/feed.js",
    "nexus/runtime.mjs", "ai/agent.js", "music-studio/player.js",
    "studio/editor.js", "assets/js/app.js", "public/js/app.js",
    "ai-singer/server.py", "engine/preflight.py", "intelligence/runtime.mjs",
    "scripts/runtime.jsx", "scripts/runtime.ts", "scripts/runtime.tsx",
    "api/adapter.ts", "lib/view.tsx", "components/widget.jsx", "workers/edge.ts",
  ]) {
    assert.equal(isAllowedAIPatchTarget(path), true, path);
  }
});


test("AI patch target policy supports isolated Python and JSON source files with existing exclusions", () => {
  for (const path of ["scripts/tool.py", "scripts/nested/settings.json"]) {
    assert.equal(isAllowedAIPatchTarget(path), true, path);
  }
  for (const path of [
    "scripts/quality-check.py",
    "scripts/tool.test.py",
    "scripts/settings.test.json",
    "scripts/intelligence-private.py",
    "scripts/secrets.json",
    "scripts/../src/tool.py"
  ]) {
    assert.equal(isAllowedAIPatchTarget(path), false, path);
  }
});

test("all safe Intelligence orchestration modules are eligible while core trust boundaries stay protected", () => {
  const allowed = [
    "scripts/intelligence-diagnostic-clustering.mjs",
    "scripts/intelligence-executor-diagnostics.mjs",
    "scripts/intelligence-failure-stage.mjs",
    "scripts/intelligence-github-native-failure-diagnostics.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-scheduler-diagnostics.mjs"
  ];
  for (const path of allowed) {
    assert.equal(isAllowedAIPatchTarget(path), true, path);
    assert.equal(isAllowedPatchPath(path), true, path);
  }
  for (const path of [
    "scripts/intelligence-agent.mjs",
    "scripts/intelligence-capabilities.mjs",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-patch-policy.mjs",
    "scripts/intelligence-patch-apply.mjs",
    "scripts/intelligence-patch-artifact.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-github-native-ai-transport.mjs",
    "scripts/intelligence-ai-budget-policy.mjs",
    "scripts/intelligence-recovery-supervisor.cjs"
  ]) {
    assert.equal(isAllowedAIPatchTarget(path), false, path);
  }
});

test("test-authoring lane permits only test files under approved roots without widening ordinary AI repair", () => {
  for (const path of [
    "scripts/intelligence-github-native-tick.test.mjs",
    "scripts/nested/tool.spec.js",
    "scripts/tool_test.py",
    "ai-singer/model.test.mjs",
    "ai-singer/test_model.py",
    "engine/audio.spec.js",
    "engine/test_audio_core.py"
  ]) assert.equal(isAllowedTestAuthoringTarget(path), true, path);
  for (const path of [
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/example.mjs",
    "scripts/intelligence-recovery-supervisor.test.cjs",
    "scripts/quality-check.test.py",
    "scripts/secrets.test.json",
    ".github/workflows/test.yml",
    "src/example.test.js",
    "ai-singer/model.mjs",
    "engine/audio.py",
    "ai-singer/secrets.test.json"
  ]) assert.equal(isAllowedTestAuthoringTarget(path), false, path);
  assert.equal(isAllowedAIPatchTarget("scripts/intelligence-github-native-tick.test.mjs"), false);
  assert.equal(isAllowedTestAuthoringSource("ai-singer/voice-model.py"), true);
  assert.equal(isAllowedTestAuthoringSource("engine/audio-core.py"), true);
  assert.equal(isAllowedTestAuthoringSource("ai-singer/test_voice_model.py"), false);
  assert.equal(isAllowedTestAuthoringSource("src/unapproved.mjs"), false);
});


test("control-plane recovery lane covers exact repair-engine and autonomy-diagnostic modules with one-file bounded patches", () => {
  const allowed = [
    "scripts/intelligence-github-native-queue.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-github-native-ai-transport.mjs",
    "scripts/intelligence-github-native-patch-generation.mjs",
    "scripts/intelligence-patch-generation-service.mjs",
    "scripts/intelligence-patch-artifact.mjs",
    "scripts/intelligence-patch-apply.mjs"
  ];
  for (const target of allowed) {
    assert.equal(isAllowedControlPlaneRecoveryTarget(target), true, target);
    const diff = `--- a/${target}
+++ b/${target}
@@ -1,1 +1,1 @@
-const before = true;
+const after = true;
`;
    const input = {
      baseSha: "c".repeat(40), targetPaths: [target],
      summary: "Apply a narrowly scoped verified control-plane recovery change",
      diff
    };
    assert.equal(validateControlPlaneRecoveryPatchProposal(input).ok, true, target);
    assert.equal(validatePatchProposal(input).code, "path_not_allowed", target);
  }
  const autonomyTargets = [
    "scripts/intelligence-diagnostic-clustering.mjs",
    "scripts/intelligence-executor-diagnostics.mjs",
    "scripts/intelligence-failure-stage.mjs",
    "scripts/intelligence-github-native-failure-diagnostics.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-scheduler-diagnostics.mjs"
  ];
  for (const target of autonomyTargets) {
    assert.equal(isAllowedControlPlaneRecoveryTarget(target), true, target);
    const diff = `--- a/${target}
+++ b/${target}
@@ -1,1 +1,1 @@
-const before = true;
+const after = true;
`;
    const input = {
      baseSha: "c".repeat(40), targetPaths: [target],
      summary: "Apply a narrowly scoped verified autonomy diagnostic recovery change",
      diff
    };
    assert.equal(validateControlPlaneRecoveryPatchProposal(input).ok, true, target);
    assert.equal(validatePatchProposal(input).ok, true, target);
  }
  for (const target of [
    "scripts/intelligence-patch-policy.mjs",
    "scripts/intelligence-patch-request-store.mjs",
    "scripts/intelligence-agent.mjs",
    "scripts/quality-check.py",
    ".github/workflows/ci.yml",
    "worker.js",
    "intelligence/github-native/queue/mission.json",
    "scripts/intelligence-github-native-queue.test.mjs"
  ]) assert.equal(isAllowedControlPlaneRecoveryTarget(target), false, target);

  const target = allowed[0];
  const diff = `--- a/${target}
+++ b/${target}
@@ -1,1 +1,1 @@
-const before = true;
+const after = true;
`;
  assert.equal(validateControlPlaneRecoveryPatchProposal({
    baseSha: "c".repeat(40), targetPaths: [target, allowed[1]],
    summary: "Attempt a multi-file control-plane recovery patch", diff
  }).code, "invalid_target_count");
  assert.equal(validatePatchProposal({
    baseSha: "c".repeat(40), targetPaths: [target],
    summary: "Attempt unknown patch lane", diff
  }, { lane: "untrusted" }).code, "invalid_patch_lane");
});


test("accepts multiple ordered non-overlapping hunks within the per-file change budget", () => {
  const target = "scripts/multi-hunk.mjs";
  const diff = [
    "--- a/" + target,
    "+++ b/" + target,
    "@@ -1,1 +1,1 @@",
    "-const first = 1;",
    "+const first = 2;",
    "@@ -3,1 +3,1 @@",
    "-const third = 3;",
    "+const third = 4;",
    ""
  ].join("\n");
  const result = validatePatchProposal({
    baseSha: "a".repeat(40), targetPaths: [target],
    summary: "Repair two independently verified source locations", diff
  });
  assert.equal(result.ok, true);
  assert.equal(result.hunkCount, 2);
  assert.equal(result.maxHunks, 8);
});

test("rejects overlapping and excessive hunk sets", () => {
  const target = "scripts/multi-hunk.mjs";
  const header = ["--- a/" + target, "+++ b/" + target, ""].join("\n");
  const overlap = header + [
    "@@ -1,1 +1,1 @@", "-a", "+b",
    "@@ -1,1 +1,1 @@", "-c", "+d", ""
  ].join("\n");
  const tooMany = header + Array.from({ length: 9 }, (_, i) =>
    ["@@ -" + (i * 2 + 1) + ",1 +" + (i * 2 + 1) + ",1 @@", "-old" + i, "+new" + i].join("\n")
  ).join("\n") + "\n";
  assert.equal(validatePatchProposal({
    baseSha: "a".repeat(40), targetPaths: [target],
    summary: "Reject overlapping source edits", diff: overlap
  }).code, "hunk_position_mismatch");
  assert.equal(validatePatchProposal({
    baseSha: "a".repeat(40), targetPaths: [target],
    summary: "Reject excessive source edit fragments", diff: tooMany
  }).code, "hunk_limit_exceeded");
});
