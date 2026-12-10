import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { delimiter } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBoundedGithubNativeRepairMission,
  isAllowedGithubNativeRepairTarget,
  executeNextGithubNativeRepair,
  fetchGithubNativeAiPatchProposal,
  buildRepairTargetValidationCommand,
  reconcileAwaitingMergeMissions
} from "./intelligence-github-native-repair-runner.mjs";
import { createPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";

test("repair runner refuses test fixtures and test directories as autonomous targets", () => {
  for (const path of [
    "scripts/example.test.mjs",
    "scripts/example.spec.js",
    "scripts/test-example.mjs",
    "scripts/test_example.py",
    "scripts/tests/fixture.js",
    "scripts/nested/test-fixtures/example.js"
  ]) assert.equal(isAllowedGithubNativeRepairTarget(path), false, path);
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/application.mjs"), true);
  for (const path of [
    "scripts/application.html", "assets/css/application.css",
    "scripts/application.ts", "scripts/application.tsx",
    "scripts/application.jsx"
  ]) assert.equal(isAllowedGithubNativeRepairTarget(path), false, path);
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/config.json"), true);
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/application.py"), true);
});

test("selects offline syntax validators for each enabled target language", () => {
  assert.equal(buildRepairTargetValidationCommand("scripts/app.mjs"), "node --check scripts/app.mjs");
  assert.match(buildRepairTargetValidationCommand("scripts/app.py"), /^python3 -c /);
  assert.match(buildRepairTargetValidationCommand("scripts/config.json"), /^node -e /);
  assert.equal(buildRepairTargetValidationCommand("scripts/app.html"), null);
  assert.equal(buildRepairTargetValidationCommand("scripts/app.ts"), null);
});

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
    mkdirSync("intelligence/github-native/awaiting_merge", { recursive: true });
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

test("executes a deterministic repair through isolated tests, PR creation, and gated auto-merge", async t => {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); }
  catch { t.skip("Git CLI is unavailable in this minimal isolated test container"); return; }
  const previous = process.cwd();
  const previousPath = process.env.PATH;
  const previousDockerBin = process.env.MEHRAN_REPAIR_DOCKER_BIN;
  const previousGhToken = process.env.GH_TOKEN;
  const previousGithubToken = process.env.GITHUB_TOKEN;
  const previousAutoMerge = process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED;
  const root = mkdtempSync(join(tmpdir(), "mehran-native-repair-e2e-"));
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  const bin = join(root, "bin");
  try {
    mkdirSync(repo, { recursive: true });
    mkdirSync(bin, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Repair Test"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "repair-test@example.invalid"], { cwd: repo });
    mkdirSync(join(repo, "scripts"), { recursive: true });
    mkdirSync(join(repo, "intelligence/github-native/queue"), { recursive: true });
    mkdirSync(join(repo, "intelligence/github-native/completed"), { recursive: true });
    mkdirSync(join(repo, "intelligence/github-native/failed"), { recursive: true });
    writeFileSync(join(repo, "worker.js"), "export const workerHealthy = true;\n");
    writeFileSync(join(repo, "scripts/example.js"), "debugger;\nexport const value = 42;\n");
    writeFileSync(join(repo, "scripts/example.test.mjs"),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\ntest("repaired source no longer contains standalone debugger", () => { assert.doesNotMatch(readFileSync("scripts/example.js", "utf8"), /^debugger;?$/m); });\n');
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "fixture base"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", remote], { cwd: repo });
    execFileSync("git", ["push", "origin", "main"], { cwd: repo, stdio: "ignore" });
    const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

    const realDocker = process.env.MEHRAN_REPAIR_CERTIFICATION_REAL_DOCKER === "true";
    let realDockerPath = null;
    if (realDocker) {
      // Certification mode must exercise the actual Docker CLI and pinned image.
      // Never silently fall back to a mock when real certification is requested.
      realDockerPath = execFileSync("which", ["docker"], { encoding: "utf8" }).trim();
      if (!realDockerPath) throw new Error("real Docker executable path unavailable");
      execFileSync(realDockerPath, ["info"], { stdio: "ignore", timeout: 30000 });
    } else {
      const dockerPath = join(bin, "docker");
      writeFileSync(dockerPath, [
        "#!/bin/sh",
        "set -eu",
        "mount=''",
        "for arg in \"$@\"; do",
        "  case \"$arg\" in type=bind,src=*,dst=/workspace,readonly) mount=${arg#type=bind,src=}; mount=${mount%,dst=/workspace,readonly} ;; esac",
        "done",
        "[ -n \"$mount\" ] || exit 91",
        "cd \"$mount\"",
        "node --check worker.js",
        "if grep -q 'debugger;' scripts/example.js; then exit 93; fi",
        "printf '%s\n' 'TAP version 13' '1..1' 'ok 1 - deterministic patch applied' '# tests 1' '# suites 0' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0' '# duration_ms 1'"
      ].join("\n") + "\n");
      chmodSync(dockerPath, 0o755);
    }

    const ghPath = join(bin, "gh");
    writeFileSync(ghPath, [
      "#!/bin/sh",
      "set -eu",
      "if [ \"$1\" = pr ] && [ \"$2\" = list ]; then printf '[]\n'; exit 0; fi",
      "if [ \"$1\" = pr ] && [ \"$2\" = create ]; then printf 'https://github.com/Mehranmsh/mehranmsh.github.io/pull/99999\n'; exit 0; fi",
      "if [ \"$1\" = pr ] && [ \"$2\" = merge ]; then printf 'auto-merge queued\n'; exit 0; fi",
      "exit 92"
    ].join("\n") + "\n");
    chmodSync(ghPath, 0o755);

    writeFileSync(join(repo, "intelligence/github-native/queue/mission.json"), JSON.stringify({
      id: "native-e2e-repair-test",
      mode: "bounded_app_repair",
      base_sha: baseSha,
      objective: "Remove the single confirmed standalone debugger statement.",
      scope: {
        mode: "bounded_app_repair",
        patch_target_path: "scripts/example.js",
        allowed_actions: ["propose_code_patch"]
      }
    }));

    process.env.PATH = bin + delimiter + previousPath;
    if (realDockerPath) process.env.MEHRAN_REPAIR_DOCKER_BIN = realDockerPath;
    process.env.GH_TOKEN = "test-token";
    process.env.GITHUB_TOKEN = "test-token";
    process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED = "true";
    process.chdir(repo);

    const result = await executeNextGithubNativeRepair({ baseSha, runId: "e2e-test" });
    assert.equal(result.success, true, result.error);
    assert.equal(result.proposal_created, true);
    assert.equal(result.repair_rule, "remove-standalone-debugger-v1");
    assert.equal(result.isolated_tests.passed, 1);
    assert.equal(result.isolated_tests.failed, 0);
    assert.equal(result.auto_merge_queued, true);
    assert.equal(result.repair_status, "auto_merge_queued");
    assert.equal(result.repair_merged, false);
    assert.match(result.pr_url, /pull\/99999$/);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/completed"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/awaiting_merge"), ["mission.json"]);
    const awaiting = JSON.parse(await import("node:fs").then(fs => fs.readFileSync("intelligence/github-native/awaiting_merge/mission.json", "utf8")));
    assert.equal(awaiting.status, "awaiting_merge");
    assert.equal(awaiting.outcome.repair_status, "awaiting_merge");
    assert.equal(awaiting.outcome.pr_number, 99999);
    const pushed = execFileSync("git", ["--git-dir", remote, "show-ref", "--verify",
      "refs/heads/intelligence/github-native-native-e2e-repair-test"], { encoding: "utf8" });
    assert.match(pushed, /refs\/heads\/intelligence\/github-native-native-e2e-repair-test/);
  } finally {
    process.chdir(previous);
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = previousGhToken;
    if (previousGithubToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousGithubToken;
    if (previousAutoMerge === undefined) delete process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED;
    else process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED = previousAutoMerge;
    rmSync(root, { recursive: true, force: true });
  }
});


test("awaiting-merge reconciliation completes only after GitHub confirms merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-reconcile-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const mission = { id: "merge-confirmed", status: "awaiting_merge", outcome: { success: true, pr_number: 41, pr_url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/41", repair_status: "awaiting_merge", repair_merged: false } };
    writeFileSync("intelligence/github-native/awaiting_merge/mission.json", JSON.stringify(mission));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => ({ state: "closed", merged: true, mergedAt: "2026-12-09T20:00:00Z" }) });
    assert.deepEqual(result, { checked: 1, completed: 1, failed: 0, still_open: 0, unavailable: 0 });
    const saved = JSON.parse(readFileSync("intelligence/github-native/completed/mission.json", "utf8"));
    assert.equal(saved.status, "completed");
    assert.equal(saved.outcome.repair_merged, true);
    assert.equal(saved.outcome.repair_status, "merged");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("open PRs and unavailable GitHub lookups remain awaiting merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-pending-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    writeFileSync("intelligence/github-native/awaiting_merge/open.json", JSON.stringify({ id: "open", status: "awaiting_merge", outcome: { pr_number: 42 } }));
    writeFileSync("intelligence/github-native/awaiting_merge/unavailable.json", JSON.stringify({ id: "unavailable", status: "awaiting_merge", outcome: { pr_number: 43 } }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: number => {
      if (number === 42) return { state: "open", merged: false, mergedAt: null };
      throw new Error("temporary api failure");
    } });
    assert.deepEqual(result, { checked: 1, completed: 0, failed: 0, still_open: 1, unavailable: 1 });
    assert.deepEqual(readdirSync("intelligence/github-native/awaiting_merge").sort(), ["open.json", "unavailable.json"]);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("closed unmerged PRs are failed, never marked completed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-closed-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    writeFileSync("intelligence/github-native/awaiting_merge/closed.json", JSON.stringify({ id: "closed", status: "awaiting_merge", outcome: { pr_number: 44 } }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => ({ state: "closed", merged: false, mergedAt: null }) });
    assert.equal(result.failed, 1);
    assert.equal(readdirSync("intelligence/github-native/completed").length, 0);
    const saved = JSON.parse(readFileSync("intelligence/github-native/failed/closed.json", "utf8"));
    assert.equal(saved.outcome.repair_status, "closed_unmerged");
    assert.equal(saved.outcome.repair_merged, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("AI proposal fetch rejects test and Intelligence control-plane targets before network access", async () => {
  for (const targetPath of ["scripts/example.test.mjs", "scripts/example.spec.js", "scripts/intelligence-example.mjs"]) {
    let fetchCalls = 0;
    await assert.rejects(
      fetchGithubNativeAiPatchProposal({
        ownerToken: "x".repeat(48),
        baseSha: "a".repeat(40),
        mission: {
          id: "ai-target-policy",
          objective: "Repair the confirmed issue in this bounded application script.",
          ai_required: true,
          scope: { ai_patch_allowed: true, patch_target_path: targetPath }
        },
        fetchImpl: async () => { fetchCalls++; throw new Error("network must not be called"); }
      }),
      /ai_patch_request_not_authorized_or_bounded/
    );
    assert.equal(fetchCalls, 0, targetPath);
  }
});


test("executes Python and JSON validators against valid and invalid files", t => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-validator-runtime-"));
  try {
    try { execFileSync("python3", ["--version"], { stdio: "ignore" }); }
    catch { t.skip("Python 3 is unavailable in this test environment"); return; }
    process.chdir(root);
    mkdirSync("scripts", { recursive: true });

    writeFileSync("scripts/valid.py", "value = 42\n");
    writeFileSync("scripts/invalid.py", "def broken(:\n");
    writeFileSync("scripts/valid.json", '{"enabled":true}');
    writeFileSync("scripts/invalid.json", '{"enabled":}');

    for (const target of ["scripts/valid.py", "scripts/valid.json"]) {
      execFileSync("sh", ["-c", buildRepairTargetValidationCommand(target)]);
    }
    for (const target of ["scripts/invalid.py", "scripts/invalid.json"]) {
      assert.throws(() => execFileSync("sh", ["-c", buildRepairTargetValidationCommand(target)]), undefined, target);
    }
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("AI patch client sends and verifies a bounded multi-file artifact", async () => {
  const baseSha = "a".repeat(40);
  const firstPath = "scripts/first.mjs";
  const secondPath = "scripts/second.mjs";
  const files = [firstPath, secondPath].map((path, index) => ({
    targetPath: path,
    diff: `--- a/${path}
+++ b/${path}
@@ -1,0 +2,1 @@
+export const value${index + 1} = true;
`
  }));
  const created = await createPatchArtifactRecord({
    proposalId: "223e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-10T00:00:00.000Z",
    baseSha,
    summary: "Coordinate two bounded source corrections",
    files
  });
  assert.equal(created.ok, true);
  let requestBody;
  const result = await fetchGithubNativeAiPatchProposal({
    ownerToken: "o".repeat(48), baseSha,
    mission: {
      id: "ai-multifile-mission",
      objective: "Coordinate the two evidence-backed source corrections.",
      ai_required: true,
      scope: { ai_patch_allowed: true, patch_target_paths: [firstPath, secondPath] }
    },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        success: true, artifact: created.artifact, artifactSha256: created.artifactSha256
      }), { status: 200 });
    }
  });
  assert.deepEqual(requestBody.targetPaths, [firstPath, secondPath]);
  assert.equal(Object.hasOwn(requestBody, "targetPath"), false);
  assert.deepEqual(result.artifact.targetPaths, [firstPath, secondPath]);
});
