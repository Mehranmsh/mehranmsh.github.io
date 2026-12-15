import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGithubNativeTask, enqueueGithubNativeTask, githubNativeTaskQueueSummary } from "./intelligence-github-native-task-queue.mjs";
import { executeGithubNativeTask, runOneGithubNativeTask } from "./intelligence-github-native-task-executor.mjs";

const sha = "a".repeat(40);
function isolated(run) {
  const cwd = process.cwd();
  const oldSha = process.env.GITHUB_SHA;
  const root = mkdtempSync(join(tmpdir(), "mehran-task-executor-"));
  try {
    process.chdir(root);
    process.env.GITHUB_SHA = sha;
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/sample.mjs", "export const ok = true;\n");
    return run();
  } finally {
    process.chdir(cwd);
    if (oldSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = oldSha;
    rmSync(root, { recursive: true, force: true });
  }
}
function makeTask(overrides = {}) {
  return createGithubNativeTask({
    id: "exec-task-1", idempotency_key: "exec-idem-1", title: "Inspect safe source",
    objective: "Inspect allowlisted source and save verified evidence.",
    action_type: "inspect_repository", payload: { paths: ["scripts/sample.mjs"] },
    base_sha: sha, ...overrides
  });
}

test("executor inspects only allowlisted source and returns SHA-bound evidence", () => isolated(() => {
  const result = executeGithubNativeTask(makeTask());
  assert.equal(result.success, true);
  assert.equal(result.evidence.verified, true);
  assert.equal(result.evidence.baseSha, sha);
  assert.equal(result.evidence.total_files, 1);
  assert.equal(result.evidence.files[0].path, "scripts/sample.mjs");
}));

test("executor rejects a task pinned to a different checked-out SHA", () => isolated(() => {
  assert.throws(() => executeGithubNativeTask(makeTask({ base_sha: "b".repeat(40), payload: { paths: ["scripts/sample.mjs"] } })), /task_base_sha_mismatch/);
}));

test("executor rejects arbitrary actions and quota-enabled tasks", () => isolated(() => {
  assert.throws(() => executeGithubNativeTask({ ...makeTask(), action_type: "arbitrary_shell" }), /task_quota_policy_violation|action_not_allowlisted/);
  assert.throws(() => executeGithubNativeTask({ ...makeTask(), requires_ai: true }), /task_quota_policy_violation/);
}));

test("one queued task is claimed, executed, and persisted as completed", () => isolated(() => {
  enqueueGithubNativeTask(makeTask());
  const result = runOneGithubNativeTask();
  assert.equal(result.executed, true);
  assert.equal(result.status, "completed");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 1, failed: 0 });
}));

test("empty queue exits without attempting execution", () => isolated(() => {
  const result = runOneGithubNativeTask();
  assert.equal(result.executed, false);
  assert.equal(result.reason, "queue_empty");
}));
