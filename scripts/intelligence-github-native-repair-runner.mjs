/**
 * GitHub-native bounded repair executor.
 * Deterministic-only: no Worker API, D1, or AI fallback.
 * A validated patch is tested in a network-disabled container before a PR is opened.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";
import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";
import { applyValidatedPatchInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";
import {
  GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR,
  listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";

const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const IMAGE = "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";

function run(command, args, { cwd, timeout = 120000, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
  });
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(String(result.error?.message || result.stderr || result.stdout || command + "_failed").slice(-1800));
  }
  return result;
}

export function isBoundedGithubNativeRepairMission(mission) {
  return Boolean(mission && ["bounded_app_repair", "auto_classify"].includes(mission.mode) &&
    Array.isArray(mission.scope?.allowed_actions) &&
    mission.scope.allowed_actions.includes("propose_code_patch"));
}

function safeTargetSource(workspace, targetPath) {
  if (!isAllowedPatchPath(targetPath)) throw new Error("target_path_not_allowlisted");
  const absolute = join(workspace, targetPath);
  const real = realpathSync(absolute);
  const stat = lstatSync(absolute);
  const root = realpathSync(workspace);
  if (!real.startsWith(root + sep) || !stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("target_must_be_regular_file_inside_worktree");
  }
  return readFileSync(real, "utf8");
}

function finishMission(entry, outcome) {
  mkdirSync(GITHUB_NATIVE_COMPLETED_DIR, { recursive: true });
  mkdirSync(GITHUB_NATIVE_FAILED_DIR, { recursive: true });
  const succeeded = outcome.success === true;
  const destination = join(succeeded ? GITHUB_NATIVE_COMPLETED_DIR : GITHUB_NATIVE_FAILED_DIR, entry.name);
  writeFileSync(entry.path, JSON.stringify({
    ...entry.mission,
    status: succeeded ? "completed" : "failed",
    outcome
  }, null, 2) + "\n");
  renameSync(entry.path, destination);
}

export async function executeNextGithubNativeRepair({ baseSha, runId = "" } = {}) {
  const candidates = listGithubNativeMissions("queued")
    .filter(entry => isBoundedGithubNativeRepairMission(entry.mission));
  if (!candidates.length) return { success: true, skipped: true, reason: "no_bounded_repair_mission" };

  const entry = candidates[0];
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  let workspace = "";
  let tempRoot = "";
  try {
    if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) throw new Error("invalid_checked_out_base_sha");
    if (mission.base_sha !== baseSha) throw new Error("stale_mission_base_sha");
    const targetPath = mission.scope?.patch_target_path;
    if (typeof targetPath !== "string" || !isAllowedPatchPath(targetPath)) {
      throw new Error("repair_requires_one_allowlisted_target_path");
    }
    const checkoutRoot = realpathSync(process.cwd());
    const checkoutPath = join(checkoutRoot, targetPath);
    const checkoutRealPath = realpathSync(checkoutPath);
    const checkoutStat = lstatSync(checkoutPath);
    if (!checkoutRealPath.startsWith(checkoutRoot + sep) || !checkoutStat.isFile() || checkoutStat.isSymbolicLink()) {
      throw new Error("target_must_be_regular_file_inside_checkout");
    }
    const currentSource = readFileSync(checkoutRealPath, "utf8");
    const route = planIntelligenceRepairRoute({
      baseSha, targetPath, source: currentSource, objective: mission.objective
    });
    if (route.mode !== "deterministic_no_ai" || !route.repairRuleId) {
      throw new Error(route.mode === "manual_review_required" ? "repair_requires_manual_review:" + String(route.reason || "unsupported_deterministic_change") : "deterministic_only_route_rejected:" + String(route.reason || route.mode));
    }
    const proposal = buildDeterministicRepairPatch({
      ruleId: route.repairRuleId, baseSha, targetPath, source: currentSource
    });
    if (!proposal.ok) throw new Error("deterministic_patch_rejected:" + proposal.code);
    const applied = applyValidatedPatchInMemory({
      baseSha, expectedBaseSha: baseSha, source: currentSource, targetPath,
      summary: proposal.summary, diff: proposal.diff
    });
    if (!applied.ok || typeof applied.content !== "string") {
      throw new Error("validated_patch_application_rejected:" + String(applied.code || "unknown"));
    }

    tempRoot = mkdtempSync(join(tmpdir(), "mehran-github-native-repair-"));
    workspace = join(tempRoot, "repo");
    run("git", ["worktree", "add", "--detach", workspace, baseSha]);
    const original = safeTargetSource(workspace, targetPath);
    if (original !== currentSource) throw new Error("worktree_source_mismatch");
    writeFileSync(join(workspace, targetPath), applied.content, "utf8");

    const dockerArgs = [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
      "--cpus", "1", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
      "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
      "--workdir", "/workspace", IMAGE, "sh", "-c",
      "node --check worker.js && node --test --test-reporter=tap"
    ];
    const test = run("docker", dockerArgs, { timeout: 240000, allowFailure: true });
    const testEvidence = summarizeIntelligenceTestOutput({
      stdout: String(test.stdout || ""),
      stderr: String(test.stderr || test.error?.message || ""),
      exitCode: Number.isInteger(test.status) ? test.status : 1
    });
    if (!testEvidence.valid || !testEvidence.passed || !testEvidence.summary?.total) {
      throw new Error("isolated_repository_tests_not_verified_pass");
    }

    const safeId = String(mission.id).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    const branch = "intelligence/github-native-" + safeId;
    run("git", ["switch", "-c", branch], { cwd: workspace });
    run("git", ["add", "--", targetPath], { cwd: workspace });
    run("git", ["-c", "user.name=Mehranmsh Intelligence", "-c", "user.email=actions@users.noreply.github.com",
      "commit", "-m", "INTELLIGENCE: " + proposal.summary.slice(0, 100)], { cwd: workspace });
    run("git", ["push", "origin", "HEAD:refs/heads/" + branch], { cwd: workspace, timeout: 120000 });

    const existing = run("gh", ["pr", "list", "--repo", REPOSITORY, "--head", branch, "--state", "open", "--json", "url,number"], { allowFailure: true });
    let prUrl = "";
    if (existing.status === 0) {
      try { prUrl = JSON.parse(existing.stdout || "[]")[0]?.url || ""; } catch {}
    }
    if (!prUrl) {
      const body = [
        "## GitHub-native deterministic repair",
        "",
        proposal.summary,
        "",
        "- Mission: `" + mission.id + "`",
        "- Immutable base: `" + baseSha + "`",
        "- Target: `" + targetPath + "`",
        "- Repair route: `deterministic_no_ai`",
        "- Isolated validation: " + testEvidence.summary.passed + " passed, 0 failed",
        "- D1: not used; AI: not used",
        "",
        "This PR was generated from a validated, allowlisted patch. Auto-merge is queued only after GitHub required checks pass."
      ].join("\n");
      const created = run("gh", ["pr", "create", "--repo", REPOSITORY, "--base", "main",
        "--head", branch, "--title", "[INTELLIGENCE] " + proposal.summary.slice(0, 110),
        "--body", body], { timeout: 60000 });
      prUrl = String(created.stdout || "").trim();
    }
    if (!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\//.test(prUrl)) {
      throw new Error("pull_request_url_unverified");
    }

    const autoMerge = run("gh", ["pr", "merge", prUrl, "--auto", "--squash", "--delete-branch"], {
      timeout: 60000, allowFailure: true
    });
    const outcome = {
      success: true, mission_id: mission.id, mode: "github_native_deterministic_repair",
      d1_required: false, ai_required: false, repair_rule: route.repairRuleId,
      target_path: targetPath, base_sha: baseSha, pr_url: prUrl,
      isolated_tests: { passed: testEvidence.summary.passed, failed: testEvidence.summary.failed },
      auto_merge_queued: autoMerge.status === 0,
      auto_merge_detail: String(autoMerge.stdout || autoMerge.stderr || "").slice(0, 400),
      run_id: String(runId).slice(0, 40), started_at: startedAt, finished_at: new Date().toISOString()
    };
    finishMission(entry, outcome);
    return outcome;
  } catch (error) {
    const outcome = {
      success: false, mission_id: mission.id, mode: "github_native_deterministic_repair",
      d1_required: false, ai_required: false,
      error: String(error?.message || error).slice(0, 1000),
      started_at: startedAt, finished_at: new Date().toISOString()
    };
    finishMission(entry, outcome);
    return outcome;
  } finally {
    if (workspace) {
      try { run("git", ["worktree", "remove", "--force", workspace], { allowFailure: true }); } catch {}
    }
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("intelligence-github-native-repair-runner.mjs")) {
  const baseSha = run("git", ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  const outcome = await executeNextGithubNativeRepair({
    baseSha, runId: process.env.GITHUB_RUN_ID || ""
  });
  // Persist failed mission outcomes in the later queue-state step; do not abort the workflow here.
  console.log(JSON.stringify(outcome, null, 2));
}
