import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueScheduledGithubNativeTask } from "./intelligence-github-native-task-producer.mjs";

test("produces one deterministic D1-free and AI-free quality task per workflow run", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-task-producer-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const first = enqueueScheduledGithubNativeTask({ baseSha, runId: "123456" });
    assert.equal(first.queued, true);
    assert.equal(first.status, "queued");
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.equal(saved.action_type, "repository_quality_check");
    assert.equal(saved.requires_ai, false);
    assert.equal(saved.requires_d1, false);
    assert.equal(saved.base_sha, baseSha);
    assert.equal(enqueueScheduledGithubNativeTask({ baseSha, runId: "123456" }).duplicate, true);
    assert.equal(readdirSync("intelligence/github-native/tasks/queued").length, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("rejects malformed SHA and workflow run identifiers", () => {
  assert.equal(enqueueScheduledGithubNativeTask({ baseSha: "bad", runId: "1" }).reason, "invalid_base_sha");
  assert.equal(enqueueScheduledGithubNativeTask({ baseSha: "a".repeat(40), runId: "../bad" }).reason, "invalid_run_id");
});
