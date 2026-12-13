/**
 * Queue one allowlisted self-evolution test-authoring candidate.
 * Durable deduplication spans queued, awaiting_merge, completed, and failed.
 */
import { readFileSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";
import { enqueueGithubNativeMission, GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR } from "./intelligence-github-native-queue.mjs";
import { isAllowedPatchPath, isAllowedTestAuthoringTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const STATE_DIRS = [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR];

function persistedBacklogIds() {
  const ids = new Set();
  for (const directory of STATE_DIRS) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory).filter(value => value.endsWith(".json"))) {
      try {
        const path = join(directory, name);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) continue;
        const mission = JSON.parse(readFileSync(path, "utf8"));
        if (typeof mission?.backlog_id === "string") {
          const staleBaseFailure = directory === GITHUB_NATIVE_FAILED_DIR &&
            ["stale_mission_base_sha", "invalid_checked_out_base_sha"].includes(String(mission?.outcome?.error || ""));
          if (!staleBaseFailure) ids.add(mission.backlog_id);
        }
      } catch {}
    }
  }
  return ids;
}

export function enqueueNextSelfEvolutionTestMission({ assessment, baseSha } = {}) {
  if (!assessment || assessment.mode !== "read_only_self_evolution_assessment" ||
      !Array.isArray(assessment.backlog) || !/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    return { queued: false, reason: "assessment_or_base_sha_invalid" };
  }
  const eligible = assessment.backlog.filter(item =>
    /^test_coverage_[a-f0-9]{12}$/.test(String(item?.id || "")) &&
    isAllowedTestAuthoringTarget(item?.targetPath) &&
    isAllowedPatchPath(item?.sourcePath) && !isTestSourcePath(item?.sourcePath));
  const plan = planNextSelfEvolutionMission(eligible, {
    assessmentDigest: String(assessment.digest || ""), baseSha,
    excludedBacklogIds: [...persistedBacklogIds()]
  });
  const selected = plan.selected;
  if (!selected || selected.lane !== "ai_assisted" || selected.requiresAI !== true ||
      selected.executable !== true || !isAllowedTestAuthoringTarget(selected.targetPath) ||
      !isAllowedPatchPath(selected.sourcePath) || isTestSourcePath(selected.sourcePath)) {
    return { queued: false, reason: selected?.reason || "no_eligible_test_authoring_candidate", plan_status: plan.status };
  }
  const mission = {
    schema_version: 1, id: selected.id, backlog_id: selected.backlogId,
    source: "github_native_self_evolution_test_authoring", created_at: new Date().toISOString(),
    base_sha: baseSha, objective: selected.objective, mode: "bounded_test_authoring",
    ai_required: true, d1_required: false,
    scope: {
      lane: "test_authoring", source_target_path: selected.sourcePath,
      test_target_path: selected.targetPath,
      allowed_actions: ["inspect_repository", "propose_code_patch", "run_repository_tests"],
      forbidden: ["existing_source_file_changes", "arbitrary_file_writes", "merge", "deployment", "secret_access", "arbitrary_shell", "d1_access"]
    },
    status: "queued"
  };
  const queued = enqueueGithubNativeMission(mission);
  return { queued: true, mission_id: mission.id, backlog_id: mission.backlog_id,
    target_path: selected.targetPath, queue_path: queued.path };
}

if (process.argv[1]?.endsWith("intelligence-self-evolution-queue-bridge.mjs")) {
  const assessmentPath = process.argv[2];
  if (!assessmentPath) throw new Error("assessment_path_required");
  const assessment = JSON.parse(readFileSync(assessmentPath, "utf8"));
  const { execFileSync } = await import("node:child_process");
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
  process.stdout.write(JSON.stringify(enqueueNextSelfEvolutionTestMission({ assessment, baseSha }), null, 2) + "\n");
}
