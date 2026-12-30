import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync, existsSync, symlinkSync, lstatSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { delimiter } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectJavaScriptRelativeImports } from "./intelligence-github-native-tick.mjs";
import {
  isBoundedGithubNativeRepairMission,
  isRetryableRepairInfrastructureFailure,
  reconcilePendingRepairPush,
  extractRemoteBranchSha,
  parseVerifiedRepairPullRequestUrl,
  selectVerifiedExistingRepairPullRequest,
  quarantineConflictingRepairPush,
  isStaleQueuedRepairMission,
  assertNoSymlinkPathComponents,
  ensureSafeCreateFileParentDirectories,
  inspectSafeCreateFileTargetPath,
  isAllowedGithubNativeRepairTarget,
  executeNextGithubNativeRepair,
  buildRepairTargetValidationCommand,
  validateHtmlControlAccessibleNamePatch,
  reconcileAwaitingMergeMissions,
  buildGithubNativeRepairRunnerResult,
  isCompletedGithubNativeRepairOutcome,
  shouldContinueGithubNativeRepairQueue,
  hasQueuedGithubNativeRepairMission,
  isGithubNativeRepairMissionDue,
  prioritizeGithubNativeRepairCandidates,
  validateRepairCommitEvidence,
  shouldUseGithubNativeRepairAI
} from "./intelligence-github-native-repair-runner.mjs";


test("verified deterministic rule overrides a stale AI-required flag without widening AI scope", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/example.mjs";
  const currentSources = new Map([[targetPath, "console.warn('confirmed');\nexport const value = 1;\n"]]);
  const mission = {
    ai_required: true,
    scope: { deterministic_rule_id: "remove-standalone-console-warn-v1" }
  };
  assert.equal(shouldUseGithubNativeRepairAI({ mission, baseSha, targetPaths: [targetPath], currentSources }), false);
  assert.equal(shouldUseGithubNativeRepairAI({
    mission: { ...mission, scope: { ...mission.scope, ai_patch_allowed: true } },
    baseSha, targetPaths: [targetPath], currentSources
  }), true);
  assert.equal(shouldUseGithubNativeRepairAI({
    mission, baseSha, targetPaths: ["scripts/missing.mjs"], currentSources
  }), true);
});

test("HTML accessible-name validation accepts explicit, ARIA, and wrapping labels and rejects unnamed controls", () => {
  const original = '<form><input type="text"></form>';
  const evidence = {
    control_index: 1,
    control_tag: "input",
    control_source_sha256: createHash("sha256").update('<input type="text">').digest("hex"),
    control_id: null,
    control_type: "text",
    control_name: null,
    control_placeholder: null
  };
  assert.equal(validateHtmlControlAccessibleNamePatch(
    original, '<form><label>Search <input type="text"></label></form>', evidence
  ).ok, true);
  assert.equal(validateHtmlControlAccessibleNamePatch(
    original, '<form><label for="q">Search</label><input id="q" type="text"></form>',
    { ...evidence, control_id: null }
  ).ok, false);
  const identifiedOriginal = '<form><input id="q" type="text"></form>';
  const identifiedEvidence = {
    ...evidence,
    control_source_sha256: createHash("sha256").update('<input id="q" type="text">').digest("hex"),
    control_id: "q"
  };
  assert.equal(validateHtmlControlAccessibleNamePatch(
    identifiedOriginal, '<form><label for="q">Search</label><input id="q" type="text"></form>',
    identifiedEvidence
  ).ok, true);
  assert.equal(validateHtmlControlAccessibleNamePatch(
    original, '<form><input type="text"></form>', evidence
  ).code, "html_control_accessible_name_still_missing");
  assert.equal(validateHtmlControlAccessibleNamePatch(
    original, '<form><input aria-label="Search" type="text"></form>', evidence
  ).ok, true);
});

test("terminal mission persistence validates matching outcomes and rejects symlink paths", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /mission_terminal_destination_unreadable/);
  assert.match(source, /mission_terminal_destination_conflict/);
  assert.match(source, /mission_terminal_destination_not_regular/);
  assert.match(source, /missionTerminalOutcomeMatches\(existing, outcome, status\)/);
  assert.match(source, /existing\.base_sha !== entry\.mission\?\.base_sha/);
  assert.match(source, /function ensureSafeMissionStateDirectory/);
  assert.match(source, /mission_state_symlink_component/);
  assert.match(source, /mission_source_not_regular/);
});
test("isolated Docker test timeouts are separately classified and retain stage diagnostics", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /REPAIR_TEST_RUNNER_TIMEOUT/);
  assert.match(source, /stage = "isolated_docker_tests"/);
  assert.match(source, /failure_stage: String\(error\?\.stage \|\| stage\)/);
  assert.match(source, /spawn_error_code: test\.error\?\.code/);
  assert.match(source, /timeout: 900000, allowFailure: true/);
  assert.match(source, /stdoutTail: safeFailureText\(test\.stdout\)/);
  assert.match(source, /stderrTail: safeFailureText\(test\.stderr\)/);
  assert.doesNotMatch(source, /stdout_tail: safeFailureText\(test\.stdout\)/);
  assert.match(source, /--test-concurrency=2/);
  assert.match(source, /"--cpus", "2", "--tmpfs"/);
});

test("deferred AI retry metadata uses atomic queue persistence", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /if \(error\?\.advanceRequestId === true\)[\s\S]{0,2600}persistQueuedMission\(entry, mission\);/);
  assert.doesNotMatch(source, /writeFileSync\(entry\.path, JSON\.stringify\(\{ \.\.\.mission, status: "queued" \}/);
});

test("repair PR recovery fails closed on malformed lookup results and unverified URLs", () => {
  assert.deepEqual(
    selectVerifiedExistingRepairPullRequest('[{"url":"https://github.com/Mehranmsh/mehranmsh.github.io/pull/87654","number":87654,"headRefName":"intelligence/github-native-mission-1","baseRefName":"main","state":"OPEN"}]', "intelligence/github-native-mission-1"),
    { url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/87654", number: 87654 }
  );
  assert.equal(selectVerifiedExistingRepairPullRequest("[]", "intelligence/github-native-mission-1"), null);
  const valid = { url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/87654",
    number: 87654, headRefName: "intelligence/github-native-mission-1", headRefOid: "a".repeat(40),
    baseRefName: "main", state: "OPEN" };
  assert.deepEqual(selectVerifiedExistingRepairPullRequest(JSON.stringify([valid]),
    "intelligence/github-native-mission-1", "a".repeat(40)),
    { url: valid.url, number: valid.number });
  assert.throws(() => selectVerifiedExistingRepairPullRequest(JSON.stringify([valid]),
    "intelligence/github-native-mission-1", "b".repeat(40)), /pull_request_lookup_unverified/);
  assert.throws(() => selectVerifiedExistingRepairPullRequest(JSON.stringify([valid, valid]),
    "intelligence/github-native-mission-1"), /pull_request_lookup_ambiguous/);
  assert.throws(() => selectVerifiedExistingRepairPullRequest(JSON.stringify({
    ...valid, headRefName: "intelligence/github-native-other"
  }), "intelligence/github-native-mission-1"), /pull_request_/);
  assert.throws(() => selectVerifiedExistingRepairPullRequest(JSON.stringify({
    ...valid, baseRefName: "develop"
  }), "intelligence/github-native-mission-1"), /pull_request_/);
  assert.throws(() => selectVerifiedExistingRepairPullRequest(JSON.stringify({
    ...valid, number: 999
  }), "intelligence/github-native-mission-1"), /pull_request_/);
  for (const output of ["not-json", "{}", '[{"url":"https://example.com/pull/12"}]', '[{"url":"https://github.com/Mehranmsh/mehranmsh.github.io/pull/0"}]']) {
    assert.throws(() => selectVerifiedExistingRepairPullRequest(output), /pull_request_/);
  }
  for (const url of [
    "https://github.com/Other/repo/pull/12",
    "https://github.com/Mehranmsh/mehranmsh.github.io/pull/not-a-number",
    "https://github.com/Mehranmsh/mehranmsh.github.io/pull/12?tab=files"
  ]) assert.throws(() => parseVerifiedRepairPullRequestUrl(url), /pull_request_url_unverified/);
});

test("bounded repair continuation detects remaining eligible queued missions without claiming them", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-continuation-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "completed", "awaiting_merge", "failed"]) {
      mkdirSync(join("intelligence/github-native", dir), { recursive: true });
    }
    assert.equal(hasQueuedGithubNativeRepairMission(), false);
    const baseSha = "a".repeat(40);
    const mission = {
      id: "continuation-mission",
      mode: "bounded_app_repair",
      base_sha: baseSha,
      objective: "Remove a confirmed standalone debugger statement",
      diagnostic_verification: {
        status: "confirmed", base_sha: baseSha, target_path: "scripts/example.js",
        finding_code: "standalone_debugger_statement", digest: "d".repeat(64)
      },
      findings: [{ code: "standalone_debugger_statement", targetPath: "scripts/example.js" }],
      scope: {
        mode: "bounded_app_repair",
        patch_target_paths: ["scripts/example.js"],
        allowed_actions: ["propose_code_patch"]
      },
      status: "queued"
    };
    writeFileSync("intelligence/github-native/queue/mission.json", JSON.stringify(mission));
    assert.equal(hasQueuedGithubNativeRepairMission(), true);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), ["mission.json"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("repair runner combines reconciliation and mission outcome into one parseable JSON document", () => {
  const result = buildGithubNativeRepairRunnerResult(
    { checked: 2, completed: 1, failed: 0, still_open: 1, unavailable: 0 },
    { success: true, skipped: true, reason: "no_bounded_repair_mission" }
  );
  const serialized = JSON.stringify(result);
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.success, true);
  assert.equal(parsed.skipped, true);
  assert.equal(parsed.reason, "no_bounded_repair_mission");
  assert.deepEqual(parsed.reconciliation, {
    checked: 2, completed: 1, failed: 0, still_open: 1, unavailable: 0
  });
});

test("resumes PR creation from a durable checkpoint after the repair branch was pushed", {
  skip: spawnSync("git", ["--version"], { encoding: "utf8" }).error?.code === "ENOENT"
}, async () => {
  const previous = process.cwd();
  const previousPath = process.env.PATH;
  const root = mkdtempSync(join(tmpdir(), "mehran-native-pr-recovery-"));
  try {
    const repo = join(root, "repo");
    const remote = join(root, "remote.git");
    const bin = join(root, "bin");
    mkdirSync(repo); mkdirSync(bin);
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    execFileSync("git", ["init", repo], { stdio: "ignore" });
    mkdirSync(join(repo, "scripts"), { recursive: true });
    execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
    execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
    writeFileSync(join(repo, "worker.js"), "export default 1;\n");
    execFileSync("git", ["-C", repo, "add", "worker.js"]);
    execFileSync("git", ["-C", repo, "commit", "-m", "base"], { stdio: "ignore" });
    const baseSha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const branchName = "intelligence/github-native-recovery-test";
    writeFileSync(join(repo, "scripts/repaired.js"), "export const repaired = true;\n");
    execFileSync("git", ["-C", repo, "add", "scripts/repaired.js"]);
    execFileSync("git", ["-C", repo, "commit", "-m", "repair"], { stdio: "ignore" });
    const branchSha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync("git", ["-C", repo, "remote", "add", "origin", remote]);
    execFileSync("git", ["-C", repo, "push", "origin", "HEAD:refs/heads/" + branchName], { stdio: "ignore" });

    writeFileSync(join(bin, "gh"), [
      "#!/bin/sh", "set -eu",
      "if [ \"$1\" = pr ] && [ \"$2\" = list ]; then printf '[]\n'; exit 0; fi",
      "if [ \"$1\" = pr ] && [ \"$2\" = create ]; then printf 'https://github.com/Mehranmsh/mehranmsh.github.io/pull/87654\n'; exit 0; fi",
      "exit 92"
    ].join("\n") + "\n");
    chmodSync(join(bin, "gh"), 0o755);
    mkdirSync(join(repo, "intelligence/github-native/queue"), { recursive: true });
    for (const dir of ["awaiting_merge", "completed", "failed"]) {
      mkdirSync(join(repo, "intelligence/github-native", dir), { recursive: true });
    }
    writeFileSync(join(repo, "intelligence/github-native/queue/recovery.json"), JSON.stringify({
      id: "recovery-test", status: "queued",
      diagnostic_verification: { finding_code: "standalone_debugger_statement" },
      repair_checkpoint: {
        status: "branch_pushed", branch: branchName, base_sha: baseSha,
        branch_commit_sha: branchSha, target_paths: ["scripts/repaired.js"],
        summary: "Recovered repair", ai_required: false, tests_passed: 3, test_summary: { total: 3, suites: 1, passed: 3, failed: 0, cancelled: 0, skipped: 0, todo: 0 },
        run_id: "recovery-run", started_at: "2026-12-18T00:00:00.000Z"
      }
    }));
    process.chdir(repo);
    process.env.PATH = bin + delimiter + (previousPath || "");
    const result = await executeNextGithubNativeRepair({ baseSha });
    assert.equal(result.success, true, result.reason);
    assert.equal(result.recovered_after_branch_push, true);
    assert.equal(result.pr_number, 87654);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    const awaiting = JSON.parse(readFileSync("intelligence/github-native/awaiting_merge/recovery.json", "utf8"));
    assert.equal(awaiting.outcome.pr_number, 87654);
    assert.equal(awaiting.outcome.branch, branchName);
    assert.equal(awaiting.outcome.branch_commit_sha, branchSha);
    assert.equal(awaiting.outcome.base_ref, "main");
    assert.deepEqual(awaiting.outcome.isolated_tests, { total: 3, suites: 1, passed: 3, failed: 0, cancelled: 0, skipped: 0, todo: 0 });
  } finally {
    process.chdir(previous);
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a deferred push checkpoint does not starve independent queued repair missions", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("const deferredCheckpointMissionIds = new Set(queuedEntries"));
  assert.ok(source.includes("!isGithubNativeRepairMissionDue(entry.mission)"));
  assert.ok(source.includes("deferredCheckpointMissionIds.add(String(checkpointEntry.mission.id))"));
  assert.ok(source.includes("!deferredCheckpointMissionIds.has(String(entry.mission?.id))"));
});

test("does not stale-retire a repair mission while a pushed branch checkpoint is pending recovery", () => {
  const baseSha = "a".repeat(40);
  const mission = {
    id: "stale-checkpoint",
    mode: "bounded_app_repair",
    status: "queued",
    base_sha: baseSha,
    scope: {
      patch_target_path: "scripts/application.mjs",
      deterministic_rule_id: "remove-standalone-debugger-v1",
      allowed_actions: ["propose_code_patch"]
    },
    diagnostic_verification: {
      status: "confirmed",
      base_sha: baseSha,
      digest: "d".repeat(64),
      target_path: "scripts/application.mjs",
      finding_code: "standalone_debugger_statement",
      targets: [{
        target_path: "scripts/application.mjs",
        finding_code: "standalone_debugger_statement",
        rule_id: "remove-standalone-debugger-v1",
        source_sha256: "e".repeat(64)
      }]
    },
    findings: [{
      code: "standalone_debugger_statement",
      targetPath: "scripts/application.mjs"
    }],
    repair_checkpoint: {
      status: "branch_pushed",
      branch: "intelligence/github-native-stale-checkpoint"
    }
  };
  assert.equal(isStaleQueuedRepairMission(mission, "b".repeat(40)), false);
  delete mission.repair_checkpoint;
  assert.equal(isStaleQueuedRepairMission(mission, "b".repeat(40)), true);
});

test("push recovery uses the shared remote SHA parser for mismatch quarantine", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /const remoteSha = extractRemoteBranchSha\(remote\.stdout\);/);
  assert.match(source, /quarantineConflictingRepairPush\(checkpointEntry,\s*extractRemoteBranchSha\(remote\.stdout\)\)/);
});

test("extracts the exact remote branch SHA from git ls-remote output", () => {
  const sha = "c".repeat(40);
  assert.equal(extractRemoteBranchSha(sha + "\trefs/heads/intelligence/github-native-example\n"), sha);
  assert.equal(extractRemoteBranchSha(""), "");
  assert.equal(extractRemoteBranchSha("  " + sha + "  refs/heads/example  "), sha);
  for (const malformed of [
    "not-a-sha refs/heads/example",
    sha + " refs/tags/example",
    sha + " refs/heads/example\n" + sha + " refs/heads/other",
    sha + " refs/heads/"
  ]) assert.throws(() => extractRemoteBranchSha(malformed), /remote_branch_lookup_unverified/);
});

test("reconciles ambiguous push outcomes by exact remote commit SHA", () => {
  const makeEntry = () => ({
    mission: {
      id: "ambiguous-push",
      diagnostic_verification: { finding_code: "standalone_debugger_statement" },
      repair_checkpoint: {
        status: "branch_push_pending",
        branch: "intelligence/github-native-ambiguous-push",
        base_sha: "a".repeat(40),
        branch_commit_sha: "b".repeat(40),
        target_paths: ["scripts/repaired.js"],
        summary: "Repair source",
        ai_required: false,
        tests_passed: 2,
        run_id: "ambiguous-run",
        started_at: "2026-12-18T00:00:00.000Z"
      }
    }
  });
  const accepted = makeEntry();
  assert.equal(reconcilePendingRepairPush(accepted, "b".repeat(40)), "push_confirmed");
  assert.equal(accepted.mission.repair_checkpoint.status, "branch_pushed");

  const absent = makeEntry();
  assert.equal(reconcilePendingRepairPush(absent, ""), "remote_branch_absent");
  assert.equal(Object.hasOwn(absent.mission, "repair_checkpoint"), false);

  const conflicting = makeEntry();
  assert.equal(reconcilePendingRepairPush(conflicting, "c".repeat(40)), "remote_branch_sha_mismatch");
  assert.equal(conflicting.mission.repair_checkpoint.status, "branch_push_pending");
});

test("quarantines an ambiguous push when the remote branch points to a different commit", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-push-conflict-"));
  try {
    process.chdir(root);
    const queue = "intelligence/github-native/queue";
    mkdirSync(queue, { recursive: true });
    mkdirSync("intelligence/github-native/failed", { recursive: true });
    const mission = {
      id: "conflicting-push",
      diagnostic_verification: { finding_code: "standalone_debugger_statement" },
      repair_checkpoint: {
        status: "branch_push_pending",
        branch: "intelligence/github-native-conflicting-push",
        base_sha: "a".repeat(40),
        branch_commit_sha: "b".repeat(40),
        target_paths: ["scripts/repaired.js"],
        summary: "Repair source",
        tests_passed: 1
      }
    };
    const path = join(queue, "conflicting-push.json");
    writeFileSync(path, JSON.stringify(mission));
    const entry = { name: "conflicting-push.json", path, mission };
    const outcome = quarantineConflictingRepairPush(entry, "c".repeat(40));
    assert.equal(outcome.repair_status, "manual_review_required");
    assert.equal(outcome.error, "repair_branch_commit_sha_conflict");
    assert.equal(outcome.expected_branch_commit_sha, "b".repeat(40));
    assert.equal(outcome.observed_remote_sha, "c".repeat(40));
    assert.equal(existsSync(path), false);
    const failed = JSON.parse(readFileSync("intelligence/github-native/failed/conflicting-push.json", "utf8"));
    assert.equal(failed.outcome.repair_status, "manual_review_required");
    assert.equal(failed.repair_checkpoint.branch_commit_sha, "b".repeat(40));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("transient infrastructure failures defer a repair mission without retrying after a branch push", () => {
  for (const error of [
    Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" }),
    Object.assign(new Error("command timed out"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("Cannot connect to the Docker daemon"), { code: "REPAIR_COMMAND_FAILED" }),
    Object.assign(new Error("fatal: unable to access remote: Could not resolve host"), { code: "REPAIR_COMMAND_FAILED" })
  ]) {
    assert.equal(isRetryableRepairInfrastructureFailure(error), true);
  }
  assert.equal(isRetryableRepairInfrastructureFailure(
    Object.assign(new Error("Cannot connect to the Docker daemon"), { code: "REPAIR_COMMAND_FAILED" }),
    { branchPushed: true }
  ), false);
  assert.equal(isRetryableRepairInfrastructureFailure(
    Object.assign(new Error("isolated test process was interrupted"), { code: "REPAIR_TEST_RUNNER_INTERRUPTED" })
  ), true);
  assert.equal(isRetryableRepairInfrastructureFailure(
    Object.assign(new Error("invalid patch content"), { code: "REPAIR_COMMAND_FAILED" })
  ), false);
});

test("repair runner refuses test fixtures and test directories as autonomous targets", () => {
  for (const path of [
    "scripts/example.test.mjs",
    "scripts/example.spec.js",
    "scripts/example.test.tsx",
    "scripts/example.spec.jsx",
    "scripts/test-example.mjs",
    "scripts/test_example.py",
    "scripts/tests/fixture.js",
    "scripts/nested/test-fixtures/example.js",
    "scripts/test-fixtures/component.tsx"
  ]) assert.equal(isAllowedGithubNativeRepairTarget(path), false, path);
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/application.mjs"), true);
  for (const path of ["scripts/application.ts", "scripts/application.tsx", "scripts/application.jsx"]) {
    assert.equal(isAllowedGithubNativeRepairTarget(path), true, path);
  }
  for (const path of ["scripts/application.html", "assets/css/application.css"]) {
    assert.equal(isAllowedGithubNativeRepairTarget(path), false, path);
  }
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/config.json"), true);
  assert.equal(isAllowedGithubNativeRepairTarget("scripts/application.py"), true);
});

test("repair runner accepts only the selected diagnostic core targets", () => {
  for (const path of [
    "scripts/intelligence-diagnostic-clustering.mjs",
    "scripts/intelligence-executor-diagnostics.mjs",
    "scripts/intelligence-failure-stage.mjs",
    "scripts/intelligence-github-native-failure-diagnostics.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-scheduler-diagnostics.mjs"
  ]) {
    assert.equal(isAllowedGithubNativeRepairTarget(path), true, path);
    assert.equal(buildRepairTargetValidationCommand(path), "node --check " + path);
  }
  for (const path of [
    "scripts/intelligence-github-native-queue.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-github-native-ai-transport.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ]) assert.equal(isAllowedGithubNativeRepairTarget(path), false, path);
});

test("selects offline syntax validators for each enabled target language", () => {
  assert.equal(buildRepairTargetValidationCommand("scripts/app.mjs"), "node --check scripts/app.mjs");
  assert.equal(buildRepairTargetValidationCommand("scripts/app.jsx"),
    "node scripts/intelligence-typescript-syntax-validator.mjs scripts/app.jsx");
  assert.equal(buildRepairTargetValidationCommand("scripts/app.ts"),
    "node scripts/intelligence-typescript-syntax-validator.mjs scripts/app.ts");
  assert.equal(buildRepairTargetValidationCommand("scripts/app.tsx"),
    "node scripts/intelligence-typescript-syntax-validator.mjs scripts/app.tsx");
  assert.match(buildRepairTargetValidationCommand("scripts/app.py"), /^python3 -c /);
  assert.match(buildRepairTargetValidationCommand("scripts/config.json"), /^node -e /);
  assert.equal(buildRepairTargetValidationCommand("scripts/app.html"), null);
  const inlineHtmlCode = "embedded_html_script_syntax_invalid";
  assert.equal(isAllowedGithubNativeRepairTarget("pages/app.html", inlineHtmlCode), true);
  assert.equal(buildRepairTargetValidationCommand("pages/app.html", {
    findingCode: inlineHtmlCode, inlineScriptIndex: 2, scriptModule: true
  }), "node --experimental-vm-modules scripts/intelligence-html-inline-script-validator.mjs pages/app.html 2 1");
  assert.equal(buildRepairTargetValidationCommand("pages/app.html", {
    findingCode: inlineHtmlCode, inlineScriptIndex: 2
  }), null);
  assert.equal(isAllowedGithubNativeRepairTarget("assets/css/app.css", inlineHtmlCode), false);
});

test("isolated CSS create-file validator verifies exact local imports and stylesheet content", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-css-create-validator-"));
  const cssDir = join(root, "assets", "css");
  mkdirSync(cssDir, { recursive: true });
  const owner = join(cssDir, "main.css");
  const target = join(cssDir, "theme.css");
  const validator = fileURLToPath(new URL("./intelligence-css-create-file-validator.mjs", import.meta.url));
  try {
    writeFileSync(owner, '@import "./theme.css";\n', "utf8");
    writeFileSync(target, ".theme { color: red; }\n", "utf8");
    assert.doesNotThrow(() => execFileSync(process.execPath, [
      validator, "assets/css/theme.css", "assets/css/main.css", "./theme.css", "1"
    ], { cwd: root, stdio: "pipe" }));
    writeFileSync(target, ".theme { background: url('./pixel.png'); }\n", "utf8");
    assert.throws(() => execFileSync(process.execPath, [
      validator, "assets/css/theme.css", "assets/css/main.css", "./theme.css", "1"
    ], { cwd: root, stdio: "pipe" }));
    writeFileSync(target, ".theme { color: red; }\n", "utf8");
    assert.throws(() => execFileSync(process.execPath, [
      validator, "assets/css/theme.css", "assets/css/main.css", "./missing.css", "1"
    ], { cwd: root, stdio: "pipe" }));

    mkdirSync(join(root, "pages"), { recursive: true });
    writeFileSync(join(root, "pages", "home.html"),
      '<style>.first { color: black; }</style>\n<style>@import "./theme.css";</style>\n', "utf8");
    writeFileSync(join(root, "pages", "theme.css"), ".theme { color: blue; }\n", "utf8");
    assert.doesNotThrow(() => execFileSync(process.execPath, [
      validator, "pages/theme.css", "pages/home.html", "./theme.css", "1", "2"
    ], { cwd: root, stdio: "pipe" }));
    assert.throws(() => execFileSync(process.execPath, [
      validator, "pages/theme.css", "pages/home.html", "./theme.css", "1", "1"
    ], { cwd: root, stdio: "pipe" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CSS import create-file missions receive an exact isolated post-create validator", () => {
  const findingCode = "css_asset_target_missing";
  assert.equal(isAllowedGithubNativeRepairTarget("assets/css/theme.css", findingCode), true);
  assert.ok(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode,
    createFileOwnerPath: "assets/css/main.css",
    createFileReferenceSource: "./theme.css",
    createFileReferenceIndex: 2
  }).startsWith("node scripts/intelligence-css-create-file-validator.mjs "));
  assert.ok(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode,
    createFileOwnerPath: "pages/home.html",
    createFileReferenceSource: "./theme.css",
    createFileReferenceIndex: 2,
    createFileInlineStyleIndex: 3
  }).endsWith("'3'"));
  assert.equal(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode,
    createFileOwnerPath: "pages/home.html",
    createFileReferenceSource: "./theme.css",
    createFileReferenceIndex: 2
  }), null);
  assert.equal(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode,
    createFileOwnerPath: "pages/home.html",
    createFileReferenceSource: "./theme.css",
    createFileReferenceIndex: 2,
    createFileInlineStyleIndex: 0
  }), null);
  assert.equal(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode,
    createFileOwnerPath: "assets/css/main.css",
    createFileReferenceSource: "./theme.css"
  }), null);
  assert.equal(buildRepairTargetValidationCommand("assets/css/theme.css", {
    findingCode: "html_script_target_missing",
    createFileOwnerPath: "assets/css/main.css",
    createFileReferenceSource: "./theme.css",
    createFileReferenceIndex: 2
  }), null);
});

test("batch repair rejects target evidence whose deterministic rule differs from the mission rule", () => {
  const baseSha = "e".repeat(40);
  const targetPaths = ["scripts/one.mjs", "scripts/two.mjs"];
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: {
      status: "confirmed", base_sha: baseSha,
      target_path: targetPaths[0], finding_code: "standalone_debugger_statement",
      digest: "d".repeat(64),
      targets: targetPaths.map((targetPath, index) => ({
        target_path: targetPath, finding_code: "standalone_debugger_statement",
        rule_id: "remove-standalone-debugger-v1",
        source_sha256: String(index + 1).repeat(64)
      }))
    },
    findings: targetPaths.map(targetPath => ({
      code: "standalone_debugger_statement", targetPath
    })),
    scope: {
      patch_target_paths: targetPaths,
      deterministic_rule_id: "remove-standalone-debugger-v1",
      allowed_actions: ["inspect_repository", "propose_code_patch"]
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const mismatchedRule = structuredClone(mission);
  mismatchedRule.diagnostic_verification.targets[0].rule_id = "remove-trailing-whitespace-v1";
  assert.equal(isBoundedGithubNativeRepairMission(mismatchedRule), false);
});

test("single-target repair accepts a verified catalog rule carried by target evidence without a scope alias", () => {
  const baseSha = "f".repeat(40);
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    diagnostic_verification: {
      status: "confirmed",
      base_sha: baseSha,
      target_path: "scripts/application.mjs",
      finding_code: "standalone_debugger_statement",
      digest: "d".repeat(64),
      targets: [{
        target_path: "scripts/application.mjs",
        finding_code: "standalone_debugger_statement",
        rule_id: "remove-standalone-debugger-v1",
        source_sha256: "e".repeat(64)
      }]
    },
    findings: [{ code: "standalone_debugger_statement", targetPath: "scripts/application.mjs" }],
    scope: {
      patch_target_path: "scripts/application.mjs",
      allowed_actions: ["inspect_repository", "propose_code_patch"]
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const unknownRule = structuredClone(mission);
  unknownRule.diagnostic_verification.targets[0].rule_id = "remove-arbitrary-code-v1";
  assert.equal(isBoundedGithubNativeRepairMission(unknownRule), false);
});

test("batch repair rejects a target with a different finding code despite matching path and rule evidence", () => {
  const baseSha = "e".repeat(40);
  const targetPaths = ["scripts/one.mjs", "scripts/two.mjs"];
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: {
      status: "confirmed", base_sha: baseSha,
      target_path: targetPaths[0], finding_code: "standalone_debugger_statement",
      digest: "d".repeat(64),
      targets: targetPaths.map((targetPath, index) => ({
        target_path: targetPath,
        finding_code: index === 0 ? "standalone_debugger_statement" : "single_trailing_whitespace_line",
        rule_id: "remove-standalone-debugger-v1",
        source_sha256: String(index + 1).repeat(64)
      }))
    },
    findings: [
      { code: "standalone_debugger_statement", targetPath: targetPaths[0] },
      { code: "single_trailing_whitespace_line", targetPath: targetPaths[1] }
    ],
    scope: {
      patch_target_paths: targetPaths,
      deterministic_rule_id: "remove-standalone-debugger-v1",
      allowed_actions: ["inspect_repository", "propose_code_patch"]
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), false);
});

test("AI-assisted repair missions accept exact source-hash evidence without a deterministic rule id", () => {
  const baseSha = "c".repeat(40);
  const cases = [
    ["scripts/app.js", "critical_source_syntax_invalid"],
    ["scripts/config.json", "repository_json_invalid"],
    ["scripts/importer.mjs", "relative_import_target_missing"],
    ["scripts/package.py", "python_relative_import_target_missing"],
    ["scripts/package.py", "python_absolute_import_target_missing"]
  ];
  for (const [targetPath, findingCode] of cases) {
    const mission = {
      mode: "bounded_app_repair", base_sha: baseSha,
      diagnostic_verification: {
        status: "confirmed", base_sha: baseSha, target_path: targetPath,
        finding_code: findingCode, digest: "e".repeat(64),
        targets: [{
          target_path: targetPath, finding_code: findingCode,
          source_sha256: "f".repeat(64)
        }]
      },
      findings: [{ code: findingCode, targetPath }],
      scope: {
        patch_target_path: targetPath,
        allowed_actions: ["inspect_repository", "propose_code_patch"],
        ai_patch_allowed: true
      }
    };
    assert.equal(isBoundedGithubNativeRepairMission(mission), true, findingCode);
    const missingHash = structuredClone(mission);
    delete missingHash.diagnostic_verification.targets[0].source_sha256;
    assert.equal(isBoundedGithubNativeRepairMission(missingHash), false, findingCode);
    const deterministicWithoutRule = structuredClone(mission);
    deterministicWithoutRule.diagnostic_verification.targets[0].finding_code = "standalone_debugger_statement";
    deterministicWithoutRule.findings[0].code = "standalone_debugger_statement";
    assert.equal(isBoundedGithubNativeRepairMission(deterministicWithoutRule), false, findingCode);
  }
});

test("inline HTML script repair requires exact finding, index, hash, and module evidence", () => {
  const baseSha = "d".repeat(40);
  const targetPath = "pages/index.html";
  const findingCode = "embedded_html_script_syntax_invalid";
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: {
      status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: findingCode, digest: "e".repeat(64),
      inline_script_index: 2, inline_script_sha256: "f".repeat(64),
      script_module: true,
      targets: [{ target_path: targetPath, finding_code: findingCode, source_sha256: "a".repeat(64) }]
    },
    findings: [{ code: findingCode, targetPath }],
    scope: {
      patch_target_path: targetPath,
      allowed_actions: ["inspect_repository", "propose_code_patch"],
      ai_patch_allowed: true
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  for (const change of [
    value => { delete value.diagnostic_verification.inline_script_index; },
    value => { value.diagnostic_verification.inline_script_sha256 = "invalid"; },
    value => { value.diagnostic_verification.script_module = "module"; },
    value => { value.diagnostic_verification.finding_code = "html_media_target_missing"; },
    value => { value.scope.patch_target_path = "assets/css/site.css"; }
  ]) {
    const invalid = structuredClone(mission);
    change(invalid);
    assert.equal(isBoundedGithubNativeRepairMission(invalid), false);
  }
});


test("CSS create-file missions require an exact confirmed local @import chain", () => {
  const baseSha = "c".repeat(40);
  const ownerPath = "assets/css/main.css";
  const targetPath = "assets/css/theme.css";
  const ownerSha = "d".repeat(64);
  const verification = {
    status: "confirmed",
    base_sha: baseSha,
    target_path: ownerPath,
    finding_code: "css_asset_target_missing",
    digest: "e".repeat(64),
    reference_kind: "import",
    referenced_target_path: targetPath,
    reference_source: "./theme.css",
    reference_index: 1,
    owner_sha256: ownerSha
  };
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    diagnostic_verification: verification,
    findings: [{
      code: "css_asset_target_missing",
      targetPath: ownerPath,
      referencedTargetPath: targetPath,
      referenceSource: "./theme.css",
      referenceIndex: 1,
      referenceKind: "import"
    }],
    scope: {
      operation: "create_file",
      patch_target_path: targetPath,
      create_file_evidence: {
        owner_path: ownerPath,
        owner_sha256: ownerSha,
        reference_source: "./theme.css",
        reference_tag: "css",
        reference_attribute: "import",
        reference_index: 1,
        reference_kind: "import"
      },
      allowed_actions: ["inspect_repository", "propose_code_patch"],
      ai_patch_allowed: true
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  for (const mutate of [
    value => { value.scope.create_file_evidence.reference_kind = "url"; },
    value => { value.diagnostic_verification.reference_source = "https://example.com/theme.css"; },
    value => { value.scope.create_file_evidence.owner_sha256 = "f".repeat(64); },
    value => { value.findings[0].referenceKind = "url"; },
    value => { value.scope.create_file_evidence.inline_style_index = 1; }
  ]) {
    const invalid = structuredClone(mission);
    mutate(invalid);
    assert.equal(isBoundedGithubNativeRepairMission(invalid), false);
  }
});
test("inline HTML CSS create-file missions require exact style-block and owner evidence", () => {
  const baseSha = "c".repeat(40);
  const ownerPath = "pages/home.html";
  const targetPath = "pages/theme.css";
  const ownerSha = "d".repeat(64);
  const verification = {
    status: "confirmed", base_sha: baseSha, target_path: ownerPath,
    finding_code: "css_asset_target_missing", digest: "e".repeat(64),
    reference_kind: "import", referenced_target_path: targetPath,
    reference_source: "./theme.css", reference_index: 1,
    inline_style_index: 2, owner_sha256: ownerSha
  };
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: verification,
    findings: [{
      code: "css_asset_target_missing", targetPath: ownerPath,
      referencedTargetPath: targetPath, referenceSource: "./theme.css",
      referenceIndex: 1, referenceKind: "import", inlineStyleIndex: 2
    }],
    scope: {
      operation: "create_file", patch_target_path: targetPath,
      create_file_evidence: {
        owner_path: ownerPath, owner_sha256: ownerSha,
        reference_source: "./theme.css", reference_tag: "css",
        reference_attribute: "import", reference_index: 1,
        reference_kind: "import", inline_style_index: 2
      },
      allowed_actions: ["inspect_repository", "propose_code_patch"],
      ai_patch_allowed: true
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  for (const mutate of [
    value => { value.scope.create_file_evidence.inline_style_index = 1; },
    value => { value.diagnostic_verification.inline_style_index = 3; },
    value => { value.findings[0].inlineStyleIndex = 1; },
    value => { value.scope.create_file_evidence.owner_sha256 = "f".repeat(64); }
  ]) {
    const invalid = structuredClone(mission);
    mutate(invalid);
    assert.equal(isBoundedGithubNativeRepairMission(invalid), false);
  }
});

test("repair missions require exact confirmed diagnostic provenance", () => {
  const baseSha = "a".repeat(40);
  const evidence = {
    status: "confirmed", base_sha: baseSha, target_path: "scripts/example.js",
    finding_code: "standalone_debugger_statement", digest: "d".repeat(64)
  };
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: evidence,
    findings: [{ code: evidence.finding_code, targetPath: evidence.target_path }],
    scope: { patch_target_path: evidence.target_path, allowed_actions: ["inspect_repository", "propose_code_patch"] }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  assert.equal(isBoundedGithubNativeRepairMission({ ...mission, diagnostic_verification: undefined }), false);
  assert.equal(isBoundedGithubNativeRepairMission({ ...mission, diagnostic_verification: { ...evidence, base_sha: "b".repeat(40) } }), false);
  assert.equal(isBoundedGithubNativeRepairMission({ ...mission, scope: { ...mission.scope, patch_target_path: "scripts/other.js" } }), false);
  assert.equal(isBoundedGithubNativeRepairMission({ ...mission, mode: "read_only_diagnostic" }), false);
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
      diagnostic_verification: {
        status: "confirmed", base_sha: "b".repeat(40), target_path: "scripts/example.js",
        finding_code: "standalone_debugger_statement", digest: "d".repeat(64)
      },
      findings: [{ code: "standalone_debugger_statement", targetPath: "scripts/example.js" }],
      scope: { mode: "bounded_app_repair", patch_target_paths: ["scripts/example.js"], allowed_actions: ["propose_code_patch"] }
    };
    writeFileSync("intelligence/github-native/queue/mission.json", JSON.stringify(mission));
    const result = await executeNextGithubNativeRepair({ baseSha: "a".repeat(40) });
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "no_bounded_repair_mission");
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/failed"), ["mission.json"]);
    const failed = JSON.parse(readFileSync("intelligence/github-native/failed/mission.json", "utf8"));
    assert.equal(failed.status, "failed");
    assert.equal(failed.outcome.error, "stale_mission_base_sha");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("preserves queued test-authoring missions for the dedicated executor", async () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-preserve-authoring-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "completed", "awaiting_merge", "failed"]) {
      mkdirSync(join("intelligence/github-native", dir), { recursive: true });
    }
    const mission = {
      schema_version: 1,
      id: "evolution-static-contract",
      backlog_id: "test_coverage_abcdef123456",
      source: "github_native_self_evolution_test_authoring",
      mode: "bounded_test_authoring",
      base_sha: "b".repeat(40),
      objective: "Add focused static source-contract tests for an existing module.",
      ai_required: true,
      scope: { lane: "test_authoring", source_target_path: "scripts/example.mjs",
        test_target_path: "scripts/example.test.mjs", allowed_actions: ["inspect_repository", "propose_code_patch"] },
      status: "queued"
    };
    writeFileSync("intelligence/github-native/queue/test-authoring.json", JSON.stringify(mission));
    assert.equal(hasQueuedGithubNativeRepairMission(), false,
      "test-authoring work must not be advertised as a repair mission");
    const result = await executeNextGithubNativeRepair({ baseSha: "a".repeat(40) });
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "no_bounded_repair_mission");
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), ["test-authoring.json"]);
    assert.deepEqual(readdirSync("intelligence/github-native/failed"), []);
    const preserved = JSON.parse(readFileSync("intelligence/github-native/queue/test-authoring.json", "utf8"));
    assert.equal(preserved.status, "queued");
    assert.equal(preserved.id, "evolution-static-contract");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps AI-dependent missions queued when Worker credentials are not configured", async () => {
  const previous = process.cwd();
  const previousBase = process.env.MEHRAN_WORKER_BASE_URL;
  const previousToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN;
  const root = mkdtempSync(join(tmpdir(), "mehran-native-ai-deferred-"));
  try {
    delete process.env.MEHRAN_WORKER_BASE_URL;
    delete process.env.MEHRAN_ORCHESTRATOR_TOKEN;
    process.chdir(root);
    for (const dir of ["queue", "completed", "awaiting_merge", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/example.js", "export const value = 1;\n");
    const baseSha = "a".repeat(40);
    writeFileSync("intelligence/github-native/queue/mission.json", JSON.stringify({
      id: "legacy-ai-mission",
      mode: "bounded_app_repair",
      base_sha: baseSha,
      objective: "Repair a complex source issue",
      ai_required: true,
      diagnostic_verification: {
        status: "confirmed", base_sha: baseSha, target_path: "scripts/example.js",
        finding_code: "critical_source_syntax_invalid", digest: "d".repeat(64)
      },
      findings: [{ code: "critical_source_syntax_invalid", targetPath: "scripts/example.js" }],
      scope: { ai_patch_allowed: true, patch_target_path: "scripts/example.js", allowed_actions: ["propose_code_patch"] }
    }));
    const result = await executeNextGithubNativeRepair({ baseSha });
    assert.equal(result.success, false);
    assert.equal(result.deferred, true);
    assert.equal(result.queued, true);
    assert.equal(result.reason, "ai_worker_not_configured");
    assert.equal(result.request_attempt, 0);
    const queued = JSON.parse(readFileSync("intelligence/github-native/queue/mission.json", "utf8"));
    assert.equal(queued.ai_request_attempt, undefined);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), ["mission.json"]);
    assert.deepEqual(readdirSync("intelligence/github-native/failed"), []);
  } finally {
    if (previousBase === undefined) delete process.env.MEHRAN_WORKER_BASE_URL; else process.env.MEHRAN_WORKER_BASE_URL = previousBase;
    if (previousToken === undefined) delete process.env.MEHRAN_ORCHESTRATOR_TOKEN; else process.env.MEHRAN_ORCHESTRATOR_TOKEN = previousToken;
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("executes a deterministic four-file repair through isolated tests and manual-review PR creation", async t => {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); }
  catch { t.skip("Git CLI is unavailable in this minimal isolated test container"); return; }
  const previous = process.cwd();
  const previousPath = process.env.PATH;
  const previousDockerBin = process.env.MEHRAN_REPAIR_DOCKER_BIN;
  const previousGhToken = process.env.GH_TOKEN;
  const previousGithubToken = process.env.GITHUB_TOKEN;
  const previousAutoMerge = process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED;
  const previousGhCapture = process.env.GH_CAPTURE;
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
    writeFileSync(join(repo, "scripts/second.js"), "debugger;\nexport const secondValue = 7;\n");
    writeFileSync(join(repo, "scripts/third.js"), "debugger;\nexport const thirdValue = 8;\n");
    writeFileSync(join(repo, "scripts/fourth.js"), "debugger;\nexport const fourthValue = 9;\n");
    writeFileSync(join(repo, "scripts/example.test.mjs"),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nfor (const path of ["scripts/example.js", "scripts/second.js", "scripts/third.js", "scripts/fourth.js"]) test(path + " no longer contains standalone debugger", () => { assert.doesNotMatch(readFileSync(path, "utf8"), /^debugger;?$/m); });\n');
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
        "if grep -q 'debugger;' scripts/example.js scripts/second.js scripts/third.js scripts/fourth.js; then exit 93; fi",
        "test -f scripts/second.js && test -f scripts/third.js && test -f scripts/fourth.js",
        "printf '%s\n' 'TAP version 13' '1..4' 'ok 1 - example.js repaired' 'ok 2 - second.js repaired' 'ok 3 - third.js repaired' 'ok 4 - fourth.js repaired' '# tests 4' '# suites 0' '# pass 4' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0' '# duration_ms 1'"
      ].join("\n") + "\n");
      chmodSync(dockerPath, 0o755);
    }

    const ghPath = join(bin, "gh");
    writeFileSync(ghPath, [
      "#!/bin/sh",
      "set -eu",
      "if [ \"$1\" = pr ] && [ \"$2\" = list ]; then printf '[]\n'; exit 0; fi",
      "if [ \"$1\" = pr ] && [ \"$2\" = create ]; then printf '%s\n' \"$@\" > \"$GH_CAPTURE\"; printf 'https://github.com/Mehranmsh/mehranmsh.github.io/pull/99999\n'; exit 0; fi",
      "if [ \"$1\" = pr ] && [ \"$2\" = merge ]; then printf 'auto-merge queued\n'; exit 0; fi",
      "exit 92"
    ].join("\n") + "\n");
    chmodSync(ghPath, 0o755);

    const targetPaths = ["scripts/example.js", "scripts/second.js", "scripts/third.js", "scripts/fourth.js"];
    const sourceByPath = new Map(targetPaths.map(path => [path, readFileSync(join(repo, path), "utf8")]));
    const verifiedTargets = targetPaths.map(target_path => ({
      target_path, finding_code: "standalone_debugger_statement",
      rule_id: "remove-standalone-debugger-v1",
      source_sha256: createHash("sha256").update(sourceByPath.get(target_path)).digest("hex")
    }));
    writeFileSync(join(repo, "intelligence/github-native/queue/mission.json"), JSON.stringify({
      id: "native-e2e-repair-test",
      mode: "bounded_app_repair",
      base_sha: baseSha,
      objective: "Remove confirmed standalone debugger statements from four exact files.",
      diagnostic_verification: {
        status: "confirmed", base_sha: baseSha, target_path: targetPaths[0],
        finding_code: "standalone_debugger_statement", digest: "d".repeat(64),
        targets: verifiedTargets
      },
      findings: targetPaths.map(targetPath => ({ code: "standalone_debugger_statement", targetPath })),
      scope: {
        mode: "bounded_app_repair",
        patch_target_paths: targetPaths,
        deterministic_rule_id: "remove-standalone-debugger-v1",
        allowed_actions: ["propose_code_patch"]
      }
    }));

    process.env.PATH = bin + delimiter + previousPath;
    if (realDockerPath) process.env.MEHRAN_REPAIR_DOCKER_BIN = realDockerPath;
    process.env.GH_TOKEN = "test-token";
    process.env.GITHUB_TOKEN = "test-token";
    process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED = "true";
    process.env.GH_CAPTURE = join(root, "gh-args.txt");
    process.chdir(repo);

    const result = await executeNextGithubNativeRepair({ baseSha, runId: "e2e-test" });
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.proposal_created, true);
    assert.equal(result.repair_rule, "remove-standalone-debugger-v1");
    assert.deepEqual(result.target_paths, ["scripts/example.js", "scripts/second.js", "scripts/third.js", "scripts/fourth.js"]);
    const prArgs = readFileSync(process.env.GH_CAPTURE, "utf8");
    assert.match(prArgs, /scripts\/example\.js/);
    assert.match(prArgs, /scripts\/second\.js/);
    assert.match(prArgs, /scripts\/third\.js/);
    assert.match(prArgs, /scripts\/fourth\.js/);
    assert.equal(result.isolated_tests.passed, 4);
    assert.equal(result.isolated_tests.failed, 0);
    assert.equal(result.auto_merge_queued, false);
    assert.equal(result.repair_status, "pr_created_pending_merge");
    assert.equal(result.repair_merged, false);
    assert.match(result.pr_url, /pull\/99999$/);
    assert.deepEqual(readdirSync("intelligence/github-native/queue"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/completed"), []);
    assert.deepEqual(readdirSync("intelligence/github-native/awaiting_merge"), ["mission.json"]);
    const awaiting = JSON.parse(await import("node:fs").then(fs => fs.readFileSync("intelligence/github-native/awaiting_merge/mission.json", "utf8")));
    assert.equal(awaiting.status, "awaiting_merge");
    assert.equal(awaiting.outcome.repair_status, "pr_created_pending_merge");
    assert.equal(awaiting.outcome.pr_number, 99999);
    const pushed = execFileSync("git", ["--git-dir", remote, "show-ref", "--verify",
      "refs/heads/intelligence/github-native-native-e2e-repair-test"], { encoding: "utf8" });
    assert.match(pushed, /refs\/heads\/intelligence\/github-native-native-e2e-repair-test/);
    for (const path of targetPaths) {
      const committed = execFileSync("git", ["--git-dir", remote, "show", "refs/heads/intelligence/github-native-native-e2e-repair-test:" + path], { encoding: "utf8" });
      assert.doesNotMatch(committed, /^debugger;?$/m, path);
    }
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
    if (previousGhCapture === undefined) delete process.env.GH_CAPTURE;
    else process.env.GH_CAPTURE = previousGhCapture;
    rmSync(root, { recursive: true, force: true });
  }
});


test("awaiting-merge reconciliation completes only after GitHub confirms merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-reconcile-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const identity = { branch: "intelligence/github-native-merge-confirmed", branch_commit_sha: "a".repeat(40),
      base_ref: "main", head_repository: "Mehranmsh/mehranmsh.github.io", target_paths: ["scripts/fix.js"] };
    const mission = { id: "merge-confirmed", status: "awaiting_merge", outcome: { ...identity, success: true, pr_number: 41, pr_url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/41", repair_status: "awaiting_merge", repair_merged: false } };
    writeFileSync("intelligence/github-native/awaiting_merge/mission.json", JSON.stringify(mission));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => ({ state: "MERGED", merged: true, mergedAt: "2026-12-09T20:00:00Z",
      headRefOid: identity.branch_commit_sha, headRefName: identity.branch, baseRefName: "main", headRepository: { nameWithOwner: identity.head_repository }, files: [{ path: "scripts/fix.js" }] }) });
    assert.deepEqual(result, { checked: 1, completed: 1, failed: 0, still_open: 0, deferred_test_authoring: 0, unavailable: 0 });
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
    const identity = { branch: "intelligence/github-native-open", branch_commit_sha: "b".repeat(40),
      base_ref: "main", head_repository: "Mehranmsh/mehranmsh.github.io", target_paths: ["scripts/open.js"] };
    writeFileSync("intelligence/github-native/awaiting_merge/open.json", JSON.stringify({ id: "open", status: "awaiting_merge", outcome: { ...identity, pr_number: 42 } }));
    writeFileSync("intelligence/github-native/awaiting_merge/unavailable.json", JSON.stringify({ id: "unavailable", status: "awaiting_merge", outcome: { pr_number: 43 } }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: number => {
      if (number === 42) return { state: "OPEN", merged: false, mergedAt: null,
        headRefOid: identity.branch_commit_sha, headRefName: identity.branch, baseRefName: "main", headRepository: { nameWithOwner: identity.head_repository }, files: [{ path: "scripts/open.js" }] };
      throw new Error("temporary api failure");
    } });
    assert.deepEqual(result, { checked: 1, completed: 0, failed: 0, still_open: 1, deferred_test_authoring: 0, unavailable: 1 });
    assert.deepEqual(readdirSync("intelligence/github-native/awaiting_merge").sort(), ["open.json", "unavailable.json"]);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("closed unmerged PRs are failed, never marked completed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-closed-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const identity = { branch: "intelligence/github-native-closed", branch_commit_sha: "c".repeat(40),
      base_ref: "main", head_repository: "Mehranmsh/mehranmsh.github.io", target_paths: ["scripts/closed.js"] };
    writeFileSync("intelligence/github-native/awaiting_merge/closed.json", JSON.stringify({ id: "closed", status: "awaiting_merge", outcome: { ...identity, pr_number: 44 } }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => ({ state: "CLOSED", merged: false, mergedAt: null,
      headRefOid: identity.branch_commit_sha, headRefName: identity.branch, baseRefName: "main", headRepository: { nameWithOwner: identity.head_repository }, files: [{ path: "scripts/closed.js" }] }) });
    assert.equal(result.failed, 1);
    assert.equal(readdirSync("intelligence/github-native/completed").length, 0);
    const saved = JSON.parse(readFileSync("intelligence/github-native/failed/closed.json", "utf8"));
    assert.equal(saved.outcome.repair_status, "closed_unmerged");
    assert.equal(saved.outcome.repair_merged, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});




test("PR reconciliation refuses a changed head SHA or changed target paths", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-identity-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const identity = { branch: "intelligence/github-native-identity", branch_commit_sha: "d".repeat(40),
      base_ref: "main", head_repository: "Mehranmsh/mehranmsh.github.io", target_paths: ["scripts/expected.js"] };
    writeFileSync("intelligence/github-native/awaiting_merge/mismatch.json",
      JSON.stringify({ id: "mismatch", status: "awaiting_merge", outcome: { ...identity, pr_number: 45 } }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => ({
      state: "MERGED", merged: true, mergedAt: "2026-12-10T00:00:00Z",
      headRefOid: "e".repeat(40), headRefName: identity.branch, baseRefName: "main",
      files: [{ path: "scripts/other.js" }]
    }) });
    assert.deepEqual(result, { checked: 0, completed: 0, failed: 0, still_open: 0, deferred_test_authoring: 0, unavailable: 0, manual_review_required: 1 });
    assert.equal(existsSync("intelligence/github-native/awaiting_merge/mismatch.json"), false);
    assert.equal(existsSync("intelligence/github-native/review_required/mismatch.json"), true);
    const saved = JSON.parse(readFileSync("intelligence/github-native/review_required/mismatch.json", "utf8"));
    assert.equal(saved.status, "review_required");
    assert.equal(saved.outcome.manual_review_required, true);
    assert.equal(saved.outcome.error, "pull_request_provenance_mismatch");
    assert.equal(readdirSync("intelligence/github-native/completed").length, 0);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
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




test("GitHub-native AI repair composes independently verified Worker patches for multi-file missions", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /generateGithubNativeAIProposal/);
  assert.match(source, /delete childEnv\.MEHRAN_ORCHESTRATOR_TOKEN/);
  assert.match(source, /user\.name=github-actions\[bot\]/);
  assert.match(source, /41898282\+github-actions\[bot\]@users\.noreply\.github\.com/);
  assert.match(source, /ai_assisted_worker/);
  assert.match(source, /for \(const path of targetPaths\)/);
  assert.match(source, /targetEvidence\?\.finding_code/);
  assert.match(source, /ai_multi_file_artifact_target_mismatch/);
  assert.match(source, /const maxMissionsPerRun = 1/);
  assert.match(source, /hasQueuedGithubNativeRepairMission/);
  assert.match(source, /continuation_required/);
  assert.match(source, /queue_drained/);
  assert.match(source, /multi_file_requires_manual_review/);
  assert.doesNotMatch(source, /ai_patch_provider_not_configured_github_only/);
});

test("multi-file repair missions accept expanded target sets only with independent verification for every target", () => {
  assert.equal(isBoundedGithubNativeRepairMission({
    mode: "bounded_app_repair", base_sha: "a".repeat(40),
    diagnostic_verification: {
      status: "confirmed", base_sha: "a".repeat(40), target_path: "scripts/a.mjs",
      finding_code: "standalone_debugger_statement", digest: "d".repeat(64)
    },
    findings: [
      { code: "standalone_debugger_statement", targetPath: "scripts/a.mjs" },
      { code: "standalone_debugger_statement", targetPath: "scripts/b.mjs" }
    ],
    scope: { allowed_actions: ["propose_code_patch"], patch_target_paths: ["scripts/a.mjs", "scripts/b.mjs"], deterministic_rule_id: "remove-standalone-debugger-v1" }
  }), false);
});

test("accepts bounded deterministic repair only with independent provenance for every file", () => {
  const baseSha = "a".repeat(40);
  const targetPaths = ["scripts/a.js", "scripts/b.js"];
  const targets = targetPaths.map((target_path, index) => ({
    target_path, finding_code: "standalone_debugger_statement",
    rule_id: "remove-standalone-debugger-v1", source_sha256: String(index + 1).repeat(64)
  }));
  const mission = {
    mode: "bounded_app_repair", base_sha: baseSha,
    diagnostic_verification: { status: "confirmed", base_sha: baseSha,
      target_path: targetPaths[0], finding_code: "standalone_debugger_statement",
      digest: "d".repeat(64), targets },
    findings: targetPaths.map(targetPath => ({
      code: "standalone_debugger_statement", targetPath
    })),
    scope: { patch_target_paths: targetPaths,
      deterministic_rule_id: "remove-standalone-debugger-v1",
      allowed_actions: ["propose_code_patch"] }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const missingEvidence = structuredClone(mission);
  missingEvidence.diagnostic_verification.targets.pop();
  assert.equal(isBoundedGithubNativeRepairMission(missingEvidence), false);
  const wrongPath = structuredClone(mission);
  wrongPath.diagnostic_verification.targets[1].target_path = "scripts/outside.js";
  assert.equal(isBoundedGithubNativeRepairMission(wrongPath), false);
  const expanded = structuredClone(mission);
  for (let index = 2; index < 5; index++) {
    const path = `scripts/expanded-${index}.js`;
    expanded.scope.patch_target_paths.push(path);
    expanded.diagnostic_verification.targets.push({
      target_path: path, finding_code: "standalone_debugger_statement",
      rule_id: "remove-standalone-debugger-v1", source_sha256: String(index + 1).repeat(64)
    });
    expanded.findings.push({ code: "standalone_debugger_statement", targetPath: path });
  }
  assert.equal(isBoundedGithubNativeRepairMission(expanded), true);
  const incompleteEvidence = structuredClone(expanded);
  incompleteEvidence.diagnostic_verification.targets.pop();
  assert.equal(isBoundedGithubNativeRepairMission(incompleteEvidence), false);
});

test("admits explicitly authorized multi-file AI repairs with independent evidence for every target", () => {
  const baseSha = "f".repeat(40);
  const targetPaths = ["scripts/feature-a.mjs", "scripts/feature-b.mjs"];
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    ai_required: true,
    objective: "Repair the two independently diagnosed import failures",
    scope: {
      ai_patch_allowed: true,
      patch_target_paths: targetPaths,
      allowed_actions: ["propose_code_patch"]
    },
    diagnostic_verification: {
      status: "confirmed",
      base_sha: baseSha,
      target_path: targetPaths[0],
      finding_code: "relative_import_target_missing",
      digest: "e".repeat(64),
      targets: targetPaths.map((target_path, index) => ({
        target_path,
        finding_code: "relative_import_target_missing",
        source_sha256: String(index + 1).repeat(64)
      }))
    },
    findings: targetPaths.map(targetPath => ({
      code: "relative_import_target_missing", targetPath
    }))
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const unapproved = structuredClone(mission);
  unapproved.scope.ai_patch_allowed = false;
  assert.equal(isBoundedGithubNativeRepairMission(unapproved), false);
  const missingEvidence = structuredClone(mission);
  missingEvidence.diagnostic_verification.targets.pop();
  assert.equal(isBoundedGithubNativeRepairMission(missingEvidence), false);
});

test("repair runner admits only evidence-bound create-file missions for missing local scripts", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "assets/js/missing-entry.js";
  const verification = {
    status: "confirmed",
    base_sha: baseSha,
    target_path: "index.html",
    finding_code: "html_script_target_missing",
    digest: "b".repeat(64),
    referenced_target_path: targetPath,
    reference_source: "./assets/js/missing-entry.js",
    reference_tag: "script",
    reference_attribute: "src",
    reference_index: 2,
    owner_sha256: "c".repeat(64)
  };
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    ai_required: true,
    scope: {
      operation: "create_file",
      patch_target_path: targetPath,
      ai_patch_allowed: true,
      allowed_actions: ["propose_code_patch"],
      create_file_evidence: {
        owner_path: "index.html",
        owner_sha256: verification.owner_sha256,
        reference_source: verification.reference_source,
        reference_tag: "script",
        reference_attribute: "src",
        reference_index: 2
      }
    },
    diagnostic_verification: verification,
    findings: [{
      code: "html_script_target_missing",
      targetPath: "index.html",
      referencedTargetPath: targetPath,
      referenceSource: verification.reference_source,
      referenceTag: "script",
      referenceAttribute: "src",
      referenceIndex: 2
    }]
  };
  assert.equal(isAllowedGithubNativeRepairTarget(targetPath, "html_script_target_missing"), true);
  assert.equal(buildRepairTargetValidationCommand(targetPath, {
    findingCode: "html_script_target_missing"
  }), "node --check " + targetPath);
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const forged = {
    ...mission,
    scope: { ...mission.scope, create_file_evidence: {
      ...mission.scope.create_file_evidence, reference_source: "./assets/js/other.js"
    }}
  };
  assert.equal(isBoundedGithubNativeRepairMission(forged), false);
  assert.equal(isAllowedGithubNativeRepairTarget("assets/css/missing.css", "html_script_target_missing"), false);
});


test("create-file path guard rejects symlinked ancestor components", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-create-path-guard-"));
  const outside = mkdtempSync(join(tmpdir(), "mehran-create-path-outside-"));
  try {
    mkdirSync(join(root, "safe"));
    writeFileSync(join(root, "safe", "owner.html"), "<html></html>");
    symlinkSync(outside, join(root, "linked"), "dir");
    assert.equal(
      assertNoSymlinkPathComponents(root, "safe/new-entry.js", { allowMissingLeaf: true }),
      join(root, "safe", "new-entry.js")
    );
    assert.throws(
      () => assertNoSymlinkPathComponents(root, "linked/new-entry.js", { allowMissingLeaf: true }),
      /create_path_symlink_component/
    );
    assert.throws(
      () => assertNoSymlinkPathComponents(root, "safe/../outside.js", { allowMissingLeaf: true }),
      /create_path_not_canonical/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});


test("create-file parent preparation creates nested missing directories without following symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-create-parent-"));
  const outside = mkdtempSync(join(tmpdir(), "mehran-create-parent-outside-"));
  try {
    const target = ensureSafeCreateFileParentDirectories(root, "assets/generated/js/entry.mjs");
    assert.equal(target, join(root, "assets", "generated", "js", "entry.mjs"));
    assert.equal(lstatSync(join(root, "assets", "generated", "js")).isDirectory(), true);
    symlinkSync(outside, join(root, "linked"), "dir");
    assert.throws(
      () => ensureSafeCreateFileParentDirectories(root, "linked/escape.js"),
      /create_path_symlink_component/
    );
    writeFileSync(join(root, "regular-file"), "not a directory");
    assert.throws(
      () => ensureSafeCreateFileParentDirectories(root, "regular-file/child.js"),
      /create_path_parent_not_directory/
    );
    assert.throws(
      () => ensureSafeCreateFileParentDirectories(root, "assets/../escape.js"),
      /create_path_not_canonical/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});


test("create-file target inspection tolerates missing parent paths but rejects existing symlink components", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-create-inspect-"));
  const outside = mkdtempSync(join(tmpdir(), "mehran-create-inspect-outside-"));
  try {
    assert.equal(
      inspectSafeCreateFileTargetPath(root, "assets/new/js/entry.mjs"),
      join(root, "assets", "new", "js", "entry.mjs")
    );
    symlinkSync(outside, join(root, "linked"), "dir");
    assert.throws(
      () => inspectSafeCreateFileTargetPath(root, "linked/entry.mjs"),
      /create_path_symlink_component/
    );
    writeFileSync(join(root, "not-directory"), "x");
    assert.throws(
      () => inspectSafeCreateFileTargetPath(root, "not-directory/entry.mjs"),
      /create_path_parent_not_directory/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("repair recovery checkpoint is bound to the originating mission base and exact targets",()=>{const source=readFileSync(new URL("./intelligence-github-native-repair-runner.mjs",import.meta.url),"utf8");assert.match(source,/checkpoint\.base_sha !== entry\.mission\.base_sha/);assert.match(source,/checkpoint\.target_paths\.length !== entry\.mission\.scope\.patch_target_paths\.length/);assert.match(source,/checkpoint\.target_paths\[0\] !== entry\.mission\.scope\.patch_target_path/);});


test("remote repair provenance fetch includes the parent tree and rejects rename metadata", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /fetch", "--no-tags", "--depth=2"/);
  assert.match(source, /"--name-status", "--no-renames"/);
  assert.match(source, /changeStatuses, targetPaths: checkpoint\.target_paths/);
});

test("repair recovery requires a single-parent commit directly on the diagnostic base and exact target paths", () => {
  const baseSha = "a".repeat(40);
  const commitSha = "b".repeat(40);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["M"], targetPaths: ["src/repair.mjs"]
  }), true);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: ["c".repeat(40)],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["M"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha, "c".repeat(40)],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["M"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/repair.mjs", "worker.js"], changeStatuses: ["M", "M"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/other.mjs"], changeStatuses: ["M"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha: baseSha, parentShas: [baseSha],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["M"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["D"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/repair.mjs"], changeStatuses: ["T"], targetPaths: ["src/repair.mjs"]
  }), false);
  assert.equal(validateRepairCommitEvidence({
    baseSha, commitSha, parentShas: [baseSha],
    changedPaths: ["src/new-repair.mjs"], changeStatuses: ["A"], targetPaths: ["src/new-repair.mjs"]
  }), true);
});


test("relative import masking remains bounded for long comments and dense declarations", () => {
  const longComment = "/*" + "x".repeat(160000) + "*/";
  const declarations = Array.from({ length: 700 }, (_, index) =>
    "function helper" + index + "(){ const value" + index + " = \"literal" + index + "\"; }\n" +
    "class Helper" + index + " { method" + index + "(){ return \"" + index + "\"; } }"
  ).join("\n");
  const source = "import " + longComment + " \"./existing-module.js\";\n" +
    "const resolved = require " + longComment + ".resolve(\"./existing-require.js\");\n" +
    declarations;
  const existing = new Set([
    "scripts/existing-module.js",
    "scripts/existing-require.js"
  ]);
  const checks = inspectJavaScriptRelativeImports(
    "scripts/worker.js", source, path => existing.has(path)
  );
  assert.deepEqual(checks.map(({ target, present }) => ({ target, present })), [
    { target: "./existing-module.js", present: true },
    { target: "./existing-require.js", present: true }
  ]);
});


test("persists sanitized isolated test failure details in terminal mission outcomes", () => {
  const source = readFileSync(new URL("./intelligence-github-native-repair-runner.mjs", import.meta.url), "utf8");
  assert.match(source, /failureDetails: Array\.isArray\(testEvidence\.failureDetails\)/);
  assert.match(source, /failure_diagnostic: error\.diagnostic/);
});


test("does not count a successful no-op skip as a completed repair mission", () => {
  assert.equal(isCompletedGithubNativeRepairOutcome({
    success: true, skipped: true, reason: "no_bounded_repair_mission"
  }), false);
  assert.equal(isCompletedGithubNativeRepairOutcome({
    success: true, skipped: true, mission_id: "", target_paths: [], pr_url: null
  }), false);
});

test("counts only a completed repair with mission, target, and PR provenance", () => {
  assert.equal(isCompletedGithubNativeRepairOutcome({
    success: true, proposal_created: true, mission_id: "repair-123",
    target_paths: ["scripts/example.mjs"],
    pr_url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/123"
  }), true);
  assert.equal(isCompletedGithubNativeRepairOutcome({
    success: true, proposal_created: true, mission_id: "repair-123",
    target_paths: [], pr_url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/123"
  }), false);
  assert.equal(isCompletedGithubNativeRepairOutcome({
    success: true, proposal_created: true, mission_id: "repair-123",
    target_paths: ["scripts/example.mjs"], pr_url: null
  }), false);
});


test("control-plane recovery missions require one exact allowlisted target and same-SHA source evidence", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const findingCode = "unknown_control_plane_regression";
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    ai_required: true,
    findings: [{ code: findingCode, targetPath, severity: "high" }],
    diagnostic_verification: {
      status: "confirmed",
      verification_method: "same_sha_source_identity",
      base_sha: baseSha,
      target_path: targetPath,
      finding_code: findingCode,
      digest: "b".repeat(64),
      targets: [{ target_path: targetPath, finding_code: findingCode, source_sha256: "c".repeat(64) }]
    },
    scope: {
      patch_lane: "control_plane_recovery",
      patch_target_path: targetPath,
      ai_patch_allowed: true,
      allowed_actions: ["inspect_repository", "propose_code_patch"]
    }
  };
  assert.equal(isAllowedGithubNativeRepairTarget(targetPath), false);
  assert.equal(isAllowedGithubNativeRepairTarget(targetPath, findingCode, "control_plane_recovery"), true);
  assert.equal(buildRepairTargetValidationCommand(targetPath, { findingCode }), null);
  assert.equal(buildRepairTargetValidationCommand(targetPath, { findingCode, lane: "control_plane_recovery" }), "node --check " + targetPath);
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);

  const autonomyDiagnosticTargets = [
    "scripts/intelligence-diagnostic-clustering.mjs",
    "scripts/intelligence-executor-diagnostics.mjs",
    "scripts/intelligence-failure-stage.mjs",
    "scripts/intelligence-github-native-failure-diagnostics.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-scheduler-diagnostics.mjs"
  ];
  for (const autonomyTarget of autonomyDiagnosticTargets) {
    assert.equal(isAllowedGithubNativeRepairTarget(autonomyTarget, findingCode, "control_plane_recovery"), true, autonomyTarget);
    assert.equal(
      buildRepairTargetValidationCommand(autonomyTarget, { findingCode, lane: "control_plane_recovery" }),
      "node --check " + autonomyTarget,
      autonomyTarget
    );
    const expanded = structuredClone(mission);
    expanded.scope.patch_target_path = autonomyTarget;
    expanded.diagnostic_verification.target_path = autonomyTarget;
    expanded.diagnostic_verification.targets[0].target_path = autonomyTarget;
    expanded.findings[0].targetPath = autonomyTarget;
    assert.equal(isBoundedGithubNativeRepairMission(expanded), true, autonomyTarget);
  }

  const multi = structuredClone(mission);
  multi.scope.patch_target_path = undefined;
  multi.scope.patch_target_paths = [targetPath, "scripts/intelligence-github-native-repair-runner.mjs"];
  assert.equal(isBoundedGithubNativeRepairMission(multi), false);
  const weakEvidence = structuredClone(mission);
  weakEvidence.diagnostic_verification.verification_method = "unverified";
  assert.equal(isBoundedGithubNativeRepairMission(weakEvidence), false);
  const wrongTarget = structuredClone(mission);
  wrongTarget.scope.patch_target_path = "scripts/intelligence-patch-policy.mjs";
  wrongTarget.diagnostic_verification.target_path = "scripts/intelligence-patch-policy.mjs";
  wrongTarget.diagnostic_verification.targets[0].target_path = "scripts/intelligence-patch-policy.mjs";
  wrongTarget.findings[0].targetPath = "scripts/intelligence-patch-policy.mjs";
  assert.equal(isBoundedGithubNativeRepairMission(wrongTarget), false);
});


test("accepts generic repair provenance when the confirmed code is carried as failureCode", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/example.mjs";
  const findingCode = "custom_runtime_invariant_failed";
  const mission = {
    mode: "bounded_app_repair",
    base_sha: baseSha,
    ai_required: true,
    findings: [{
      code: "recent_github_native_mission_failure",
      failureCode: findingCode,
      targetPath,
      severity: "high"
    }],
    diagnostic_verification: {
      status: "confirmed",
      verification_method: "same_sha_source_identity",
      base_sha: baseSha,
      target_path: targetPath,
      finding_code: findingCode,
      digest: "b".repeat(64),
      targets: [{
        target_path: targetPath,
        finding_code: findingCode,
        source_sha256: "c".repeat(64)
      }]
    },
    scope: {
      patch_target_path: targetPath,
      ai_patch_allowed: true,
      allowed_actions: ["inspect_repository", "propose_code_patch"]
    }
  };
  assert.equal(isBoundedGithubNativeRepairMission(mission), true);
  const mismatched = structuredClone(mission);
  mismatched.findings[0].failureCode = "different_failure";
  assert.equal(isBoundedGithubNativeRepairMission(mismatched), false);
});

test("continues the durable repair queue after terminal failures but not deferred retries", () => {
  assert.equal(shouldContinueGithubNativeRepairQueue({
    completedCount: 1, maxMissions: 1, hasQueued: true
  }), true);
  assert.equal(shouldContinueGithubNativeRepairQueue({
    completedCount: 0, maxMissions: 1,
    terminalOutcome: { success: false, error: "patch_validation_failed" },
    hasQueued: true
  }), true);
  assert.equal(shouldContinueGithubNativeRepairQueue({
    completedCount: 0, maxMissions: 1,
    terminalOutcome: { success: false, deferred: true, queued: true },
    hasQueued: true
  }), false);
  assert.equal(shouldContinueGithubNativeRepairQueue({
    completedCount: 0, maxMissions: 1,
    terminalOutcome: { success: false, queued: true },
    hasQueued: true
  }), false);
  assert.equal(shouldContinueGithubNativeRepairQueue({
    completedCount: 1, maxMissions: 1, hasQueued: false
  }), false);
});


test("merged test-authoring PRs are reconciled to completed using exact mission provenance", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-merge-authoring-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed", "review_required"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const id = "evolution-authoring";
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const branch = "intelligence/github-native-evolution-authoring";
    const url = "https://github.com/Mehranmsh/mehranmsh.github.io/pull/1283";
    const sourcePath = "ai-singer/server.py";
    const targetPath = "ai-singer/test_server.py";
    writeFileSync("intelligence/github-native/awaiting_merge/authoring.json", JSON.stringify({
      id, source: "github_native_self_evolution_test_authoring", base_sha: baseSha,
      mode: "bounded_test_authoring", status: "awaiting_merge",
      scope: { lane: "test_authoring", source_target_path: sourcePath, test_target_path: targetPath },
      outcome: {
        success: true, proposal_created: true, mission_id: id, base_sha: baseSha,
        source_path: sourcePath, target_path: targetPath, pr_number: 1283, pr_url: url,
        authoring_mode: "deterministic_no_ai_static_contract", ai_required: false
      }
    }));
    const result = reconcileAwaitingMergeMissions({
      lookupPullRequest: () => ({
        state: "MERGED", mergedAt: "2026-12-30T20:00:00Z", url,
        headRefOid: headSha, headRefName: branch, baseRefName: "main", baseRefOid: baseSha,
        headRepository: { nameWithOwner: "Mehranmsh/mehranmsh.github.io" },
        author: { login: "Mehranmsh" }, files: [{ path: targetPath }]
      })
    });
    assert.deepEqual(result, {
      checked: 1, completed: 1, failed: 0, still_open: 0,
      deferred_test_authoring: 0, unavailable: 0,
      test_authoring_checked: 1, test_authoring_completed: 1,
      test_authoring_failed: 0, test_authoring_still_open: 0
    });
    const saved = JSON.parse(readFileSync("intelligence/github-native/completed/authoring.json", "utf8"));
    assert.equal(saved.status, "completed");
    assert.equal(saved.outcome.authoring_status, "merged");
    assert.equal(saved.outcome.authoring_merged, true);
    assert.equal(saved.outcome.branch_commit_sha, headSha);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("open test-authoring PRs bind their first observed head SHA and remain awaiting merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-open-authoring-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed", "review_required"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const id = "evolution-open-authoring";
    const baseSha = "c".repeat(40);
    const headSha = "d".repeat(40);
    const branch = "intelligence/github-native-evolution-open-authoring";
    const url = "https://github.com/Mehranmsh/mehranmsh.github.io/pull/1285";
    const sourcePath = "ai-singer/batch_collator.py";
    const targetPath = "ai-singer/test_batch_collator.py";
    writeFileSync("intelligence/github-native/awaiting_merge/open-authoring.json", JSON.stringify({
      id, source: "github_native_self_evolution_test_authoring", base_sha: baseSha,
      mode: "bounded_test_authoring", status: "awaiting_merge",
      scope: { lane: "test_authoring", source_target_path: sourcePath, test_target_path: targetPath },
      outcome: { mission_id: id, base_sha: baseSha, source_path: sourcePath, target_path: targetPath, pr_number: 1285, pr_url: url }
    }));
    const result = reconcileAwaitingMergeMissions({
      lookupPullRequest: () => ({
        state: "OPEN", mergedAt: null, url,
        headRefOid: headSha, headRefName: branch, baseRefName: "main", baseRefOid: baseSha,
        headRepository: { nameWithOwner: "Mehranmsh/mehranmsh.github.io" },
        author: { login: "Mehranmsh" }, files: [{ path: targetPath }]
      })
    });
    assert.deepEqual(result, {
      checked: 1, completed: 0, failed: 0, still_open: 1,
      deferred_test_authoring: 0, unavailable: 0,
      test_authoring_checked: 1, test_authoring_completed: 0,
      test_authoring_failed: 0, test_authoring_still_open: 1
    });
    const saved = JSON.parse(readFileSync("intelligence/github-native/awaiting_merge/open-authoring.json", "utf8"));
    assert.equal(saved.outcome.branch_commit_sha, headSha);
    assert.equal(saved.outcome.branch, branch);
    assert.equal(saved.outcome.target_paths[0], targetPath);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("test-authoring PR provenance mismatches are routed to manual review", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-native-authoring-mismatch-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed", "review_required"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const id = "evolution-authoring-mismatch";
    const baseSha = "e".repeat(40);
    const url = "https://github.com/Mehranmsh/mehranmsh.github.io/pull/1290";
    const sourcePath = "ai-singer/server.py";
    const targetPath = "ai-singer/test_server.py";
    writeFileSync("intelligence/github-native/awaiting_merge/mismatch.json", JSON.stringify({
      id, source: "github_native_self_evolution_test_authoring", base_sha: baseSha,
      mode: "bounded_test_authoring", status: "awaiting_merge",
      scope: { lane: "test_authoring", source_target_path: sourcePath, test_target_path: targetPath },
      outcome: { mission_id: id, base_sha: baseSha, source_path: sourcePath, target_path: targetPath, pr_number: 1290, pr_url: url }
    }));
    const result = reconcileAwaitingMergeMissions({
      lookupPullRequest: () => ({
        state: "MERGED", mergedAt: "2026-12-30T20:00:00Z", url,
        headRefOid: "f".repeat(40), headRefName: "intelligence/github-native-evolution-authoring-mismatch",
        baseRefName: "main", baseRefOid: baseSha,
        headRepository: { nameWithOwner: "Mehranmsh/mehranmsh.github.io" },
        author: { login: "Mehranmsh" }, files: [{ path: "ai-singer/server.py" }]
      })
    });
    assert.equal(result.manual_review_required, 1);
    assert.equal(existsSync("intelligence/github-native/review_required/mismatch.json"), true);
    assert.equal(existsSync("intelligence/github-native/completed/mismatch.json"), false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("missing PR identity is moved to the dedicated review queue and releases the merge gate", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-review-required-pr-"));
  try {
    process.chdir(root);
    const identity = {
      branch: "intelligence/github-native-review-check",
      branch_commit_sha: "a".repeat(40), base_ref: "main",
      head_repository: "Mehranmsh/mehranmsh.github.io",
      target_paths: ["scripts/fix.js"]
    };
    mkdirSync("intelligence/github-native/awaiting_merge", { recursive: true });
    writeFileSync("intelligence/github-native/awaiting_merge/missing.json", JSON.stringify({
      id: "missing", status: "awaiting_merge", outcome: { ...identity, pr_url: null }
    }));
    const result = reconcileAwaitingMergeMissions({ lookupPullRequest: () => {
      throw new Error("must not lookup an invalid PR number");
    } });
    assert.equal(result.manual_review_required, 1);
    assert.equal(existsSync("intelligence/github-native/awaiting_merge/missing.json"), false);
    assert.equal(existsSync("intelligence/github-native/review_required/missing.json"), true);
    const saved = JSON.parse(readFileSync("intelligence/github-native/review_required/missing.json", "utf8"));
    assert.equal(saved.outcome.error, "pull_request_number_missing_or_invalid");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("repeated transient PR lookup failures eventually release the merge gate into manual review", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-review-required-retries-"));
  try {
    process.chdir(root);
    const identity = {
      branch: "intelligence/github-native-review-check",
      branch_commit_sha: "a".repeat(40), base_ref: "main",
      head_repository: "Mehranmsh/mehranmsh.github.io",
      target_paths: ["scripts/fix.js"]
    };
    mkdirSync("intelligence/github-native/awaiting_merge", { recursive: true });
    writeFileSync("intelligence/github-native/awaiting_merge/retry.json", JSON.stringify({
      id: "retry", status: "awaiting_merge", outcome: { ...identity, pr_number: 77 }
    }));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      reconcileAwaitingMergeMissions({ lookupPullRequest: () => { throw new Error("temporary API failure"); } });
    }
    assert.equal(existsSync("intelligence/github-native/awaiting_merge/retry.json"), false);
    assert.equal(existsSync("intelligence/github-native/review_required/retry.json"), true);
    const saved = JSON.parse(readFileSync("intelligence/github-native/review_required/retry.json", "utf8"));
    assert.equal(saved.outcome.error, "pull_request_lookup_repeatedly_unavailable");
    assert.equal(saved.outcome.pr_lookup_failures, 3);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("deferred AI missions back off without blocking new intake or deterministic repairs", async () => {
  const previous = process.cwd();
  const previousBase = process.env.MEHRAN_WORKER_BASE_URL;
  const previousToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN;
  const root = mkdtempSync(join(tmpdir(), "mehran-native-ai-backoff-"));
  try {
    delete process.env.MEHRAN_WORKER_BASE_URL;
    delete process.env.MEHRAN_ORCHESTRATOR_TOKEN;
    process.chdir(root);
    for (const dir of ["queue", "completed", "awaiting_merge", "failed", "review_required"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/example.js", "export const value = 1;\n");
    const baseSha = "a".repeat(40);
    writeFileSync("intelligence/github-native/queue/mission.json", JSON.stringify({
      id: "legacy-ai-mission", mode: "bounded_app_repair", base_sha: baseSha,
      objective: "Repair a complex source issue", ai_required: true,
      diagnostic_verification: { status: "confirmed", base_sha: baseSha,
        target_path: "scripts/example.js", finding_code: "critical_source_syntax_invalid",
        digest: "d".repeat(64) },
      findings: [{ code: "critical_source_syntax_invalid", targetPath: "scripts/example.js" }],
      scope: { ai_patch_allowed: true, patch_target_path: "scripts/example.js",
        allowed_actions: ["propose_code_patch"] }
    }));
    const first = await executeNextGithubNativeRepair({ baseSha });
    assert.equal(first.deferred, true);
    assert.equal(first.retry, "after_backoff");
    const queued = JSON.parse(readFileSync("intelligence/github-native/queue/mission.json", "utf8"));
    assert.equal(queued.deferred_attempts, 1);
    assert.ok(Date.parse(queued.retry_after) > Date.now());
    assert.equal(isGithubNativeRepairMissionDue(queued), false);
    assert.equal(hasQueuedGithubNativeRepairMission(), false);
    const second = await executeNextGithubNativeRepair({ baseSha });
    assert.equal(second.reason, "all_bounded_repair_missions_deferred");
    assert.equal(second.deferred_missions, 1);
  } finally {
    if (previousBase === undefined) delete process.env.MEHRAN_WORKER_BASE_URL; else process.env.MEHRAN_WORKER_BASE_URL = previousBase;
    if (previousToken === undefined) delete process.env.MEHRAN_ORCHESTRATOR_TOKEN; else process.env.MEHRAN_ORCHESTRATOR_TOKEN = previousToken;
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("due deterministic repair candidates are prioritized ahead of AI-dependent candidates", () => {
  const now = Date.now();
  const ai = { mission: { id: "ai", ai_required: true, created_at: "2026-01-01T00:00:00.000Z" } };
  const deterministic = { mission: { id: "deterministic", ai_required: false, created_at: "2026-12-01T00:00:00.000Z" } };
  const deferred = { mission: { id: "deferred", ai_required: false, retry_after: new Date(now + 60_000).toISOString() } };
  const selected = prioritizeGithubNativeRepairCandidates([ai, deferred, deterministic], now);
  assert.deepEqual(selected.map(item => item.mission.id), ["deterministic", "ai"]);
  assert.equal(isGithubNativeRepairMissionDue(deferred.mission, now), false);
});


test("CSS structural repair is limited to explicitly allowlisted stylesheet targets and receives a syntax validator", () => {
  assert.equal(isAllowedGithubNativeRepairTarget("assets/css/site.css", "css_structure_invalid"), true);
  assert.equal(isAllowedGithubNativeRepairTarget("public/css/theme.css", "css_structure_invalid"), true);
  assert.equal(isAllowedGithubNativeRepairTarget("styles/site.css", "css_structure_invalid"), false);
  assert.equal(isAllowedGithubNativeRepairTarget("assets/js/site.js", "css_structure_invalid"), false);
  assert.equal(
    buildRepairTargetValidationCommand("assets/css/site.css", { findingCode: "css_structure_invalid" }),
    "node scripts/intelligence-css-structure-validator.mjs 'assets/css/site.css'"
  );
  assert.equal(
    buildRepairTargetValidationCommand("public/css/theme.css", { findingCode: "css_structure_invalid" }),
    "node scripts/intelligence-css-structure-validator.mjs 'public/css/theme.css'"
  );
});


test("a deferred remote-branch checkpoint does not block new diagnostic intake", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-checkpoint-backoff-"));
  try {
    process.chdir(root);
    mkdirSync("intelligence/github-native/queue", { recursive: true });
    const future = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    writeFileSync("intelligence/github-native/queue/checkpoint.json", JSON.stringify({
      id: "checkpoint", status: "queued", base_sha: "a".repeat(40),
      retry_after: future,
      repair_checkpoint: { status: "branch_pushed", branch: "intelligence/github-native-checkpoint" }
    }));
    assert.equal(hasQueuedGithubNativeRepairMission(), false);
    assert.equal(isGithubNativeRepairMissionDue({
      repair_checkpoint: { status: "branch_pushed" }, retry_after: future
    }), false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("independent PR verifier dispatch accepts the full 40-target repair batch without weakening exact-SHA checks", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-github-native-bounded-repair.yml", import.meta.url), "utf8");
  const dispatchStart = workflow.indexOf("Dispatch independent verifier for the exact repair PR SHA");
  const dispatchEnd = workflow.indexOf("Dispatch independent verifier for the exact test-authoring PR SHA", dispatchStart);
  assert.ok(dispatchStart >= 0 && dispatchEnd > dispatchStart);
  const dispatch = workflow.slice(dispatchStart, dispatchEnd);
  assert.match(dispatch, /paths\.length < 1 \|\| paths\.length > 40/);
  assert.doesNotMatch(dispatch, /paths\.length < 1 \|\| paths\.length > 4\s*\|\|/);
  assert.match(dispatch, /EXPECTED_HEAD_SHA/);
  assert.match(dispatch, /p\.headRefOid !== process\.env\.EXPECTED_HEAD_SHA/);
  assert.match(dispatch, /actualPaths\.length !== expectedPaths\.length/);
});
