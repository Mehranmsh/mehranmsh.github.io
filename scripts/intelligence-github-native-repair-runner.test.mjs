import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { delimiter } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBoundedGithubNativeRepairMission,
  executeNextGithubNativeRepair
} from "./intelligence-github-native-repair-runner.mjs";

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


test("executes a deterministic repair through isolated tests, PR creation, and gated auto-merge", async t => {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); }
  catch { t.skip("Git CLI is unavailable in this minimal isolated test container"); return; }
  const previous = process.cwd();
  const previousPath = process.env.PATH;
  const previousGhToken = process.env.GH_TOKEN;
  const previousGithubToken = process.env.GITHUB_TOKEN;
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
      "printf '%s\\n' 'TAP version 13' '1..1' 'ok 1 - deterministic patch applied' '# tests 1' '# suites 0' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0' '# duration_ms 1'"
    ].join("\n") + "\n");
    chmodSync(dockerPath, 0o755);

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
    process.env.GH_TOKEN = "test-token";
    process.env.GITHUB_TOKEN = "test-token";
    process.chdir(repo);

    const result = await executeNextGithubNativeRepair({ baseSha, runId: "e2e-test" });
    assert.equal(result.success, true, result.error);
    assert.equal(result.repair_rule, "remove-standalone-debugger-v1");
    assert.equal(result.isolated_tests.passed, 1);
    assert.equal(result.isolated_tests.failed, 0);
    assert.equal(result.auto_merge_queued, true);
    assert.match(result.pr_url, /pull\/99999$/);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/completed"), ["mission.json"]);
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
    rmSync(root, { recursive: true, force: true });
  }
});
 scripts/example.js; then exit 93; fi",
      "printf '%s\\n' 'TAP version 13' '1..1' 'ok 1 - deterministic patch applied' '# tests 1' '# suites 0' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0' '# duration_ms 1'"
    ].join("\n") + "\n");
    chmodSync(dockerPath, 0o755);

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
    process.env.GH_TOKEN = "test-token";
    process.env.GITHUB_TOKEN = "test-token";
    process.chdir(repo);

    const result = await executeNextGithubNativeRepair({ baseSha, runId: "e2e-test" });
    assert.equal(result.success, true, result.error);
    assert.equal(result.repair_rule, "remove-standalone-debugger-v1");
    assert.equal(result.isolated_tests.passed, 1);
    assert.equal(result.isolated_tests.failed, 0);
    assert.equal(result.auto_merge_queued, true);
    assert.match(result.pr_url, /pull\/99999$/);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/completed"), ["mission.json"]);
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
    rmSync(root, { recursive: true, force: true });
  }
});
