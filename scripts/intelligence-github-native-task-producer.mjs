/**
 * Deterministic producer for the D1/AI-free GitHub task queue.
 * One bounded repository-quality task is created per workflow run.
 */
import { createGithubNativeTask, enqueueGithubNativeTask } from "./intelligence-github-native-task-queue.mjs";

export function enqueueScheduledGithubNativeTask({ baseSha, runId } = {}) {
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) return { queued: false, reason: "invalid_base_sha" };
  if (!/^[0-9]{1,24}$/.test(String(runId || ""))) return { queued: false, reason: "invalid_run_id" };
  const task = createGithubNativeTask({
    id: "quality-" + runId,
    idempotency_key: "scheduled-quality:" + runId,
    title: "Scheduled repository quality check",
    objective: "Validate the repository package manifest and script inventory without AI or D1.",
    action_type: "repository_quality_check",
    payload: {},
    base_sha: baseSha,
    requires_ai: false,
    requires_d1: false,
    max_attempts: 2
  });
  const result = enqueueGithubNativeTask(task);
  return { queued: result.created, duplicate: result.duplicate, task_id: result.taskId, status: result.status };
}

if (process.argv[1]?.endsWith("intelligence-github-native-task-producer.mjs")) {
  const { execFileSync } = await import("node:child_process");
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
  const runId = process.env.GITHUB_RUN_ID;
  if (!runId) throw new Error("github_run_id_required");
  process.stdout.write(JSON.stringify(enqueueScheduledGithubNativeTask({ baseSha, runId }), null, 2) + "\\n");
}
