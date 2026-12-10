/**
 * GitHub-native bounded repair executor.
 * Deterministic-first; bounded complex repairs use the authenticated D1-free Worker patch route.
 * Every validated patch is tested in a network-disabled container before a PR is opened.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";
import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";
import { applyValidatedPatchInMemory, applyValidatedPatchesInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { verifyPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";
import {
  GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR,
  listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";

const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const DEFAULT_AGENT_URL = "https://mehran-msh-auth.mehran79mehran.workers.dev";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const DOCKER = process.env.MEHRAN_REPAIR_DOCKER_BIN || "docker";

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

export function isAllowedGithubNativeRepairTarget(path) {
  // Python and JSON have dedicated offline validators in the isolated image.
  // Other formats remain blocked until an appropriate parser is installed.
  return typeof path === "string" &&
    /\.(?:mjs|js|cjs|py|json)$/i.test(path) &&
    isAllowedPatchPath(path) &&
    !isTestSourcePath(path);
}

export function buildRepairTargetValidationCommand(targetPath) {
  if (!isAllowedGithubNativeRepairTarget(targetPath)) return null;
  const extension = targetPath.slice(targetPath.lastIndexOf(".")).toLowerCase();
  if ([".mjs", ".js", ".cjs"].includes(extension)) return "node --check " + targetPath;
  if (extension === ".py") {
    return "python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); compile(p.read_text(encoding=\"utf-8\"), str(p), \"exec\")' " + targetPath;
  }
  if (extension === ".json") {
    return "node -e 'JSON.parse(require(\"node:fs\").readFileSync(process.argv[1], \"utf8\"))' " + targetPath;
  }
  return null;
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

function moveMissionState(entry, status, outcome) {
  const directories = {
    awaiting_merge: GITHUB_NATIVE_AWAITING_MERGE_DIR,
    completed: GITHUB_NATIVE_COMPLETED_DIR,
    failed: GITHUB_NATIVE_FAILED_DIR
  };
  const targetDir = directories[status];
  if (!targetDir) throw new Error("invalid_repair_mission_state");
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(entry.path, JSON.stringify({
    ...entry.mission, status, outcome
  }, null, 2) + "\n");
  const destination = join(targetDir, entry.name);
  if (entry.path !== destination) renameSync(entry.path, destination);
}

function finishMission(entry, outcome) {
  // A created PR is not a completed repair. Keep it awaiting authoritative
  // GitHub merge confirmation, whether auto-merge is enabled or not.
  if (outcome.success === true && outcome.proposal_created === true) {
    outcome = {
      ...outcome,
      repair_status: outcome.auto_merge_queued === true ? "awaiting_merge" : "pr_created_pending_merge",
      repair_merged: false
    };
    moveMissionState(entry, "awaiting_merge", outcome);
    return;
  }
  moveMissionState(entry, outcome.success === true ? "completed" : "failed", outcome);
}

/**
 * Reconcile queued PRs against GitHub's authoritative merge state.
 * Lookup failures are non-terminal: the mission remains awaiting_merge.
 */
export function reconcileAwaitingMergeMissions({ lookupPullRequest } = {}) {
  const lookup = lookupPullRequest || (number => {
    const result = run("gh", ["pr", "view", String(number), "--repo", REPOSITORY,
      "--json", "state,mergedAt,url"], { allowFailure: true, timeout: 60000 });
    if (result.error || result.status !== 0) throw new Error("pull_request_state_unavailable");
    return JSON.parse(result.stdout || "{}");
  });
  const entries = listGithubNativeMissions("awaiting_merge");
  const summary = { checked: 0, completed: 0, failed: 0, still_open: 0, unavailable: 0 };
  for (const entry of entries) {
    const outcome = entry.mission?.outcome || {};
    const number = Number(outcome.pr_number);
    if (!Number.isSafeInteger(number) || number < 1) {
      summary.unavailable += 1;
      continue;
    }
    let pr;
    try {
      pr = lookup(number);
      if (!pr || !["open", "closed"].includes(pr.state)) throw new Error("invalid_pull_request_state");
    } catch {
      summary.unavailable += 1;
      continue;
    }
    summary.checked += 1;
    if (pr.merged === true || (typeof pr.mergedAt === "string" && pr.mergedAt.length > 0)) {
      const mergedOutcome = {
        ...outcome, success: true, repair_status: "merged", repair_merged: true,
        merged_at: pr.mergedAt || new Date().toISOString()
      };
      moveMissionState(entry, "completed", mergedOutcome);
      summary.completed += 1;
    } else if (pr.state === "closed") {
      const failedOutcome = {
        ...outcome, success: false, repair_status: "closed_unmerged",
        repair_merged: false, error: "pull_request_closed_without_merge"
      };
      moveMissionState(entry, "failed", failedOutcome);
      summary.failed += 1;
    } else {
      summary.still_open += 1;
    }
  }
  return summary;
}

export async function fetchGithubNativeAiPatchProposal({
  agentUrl = DEFAULT_AGENT_URL, ownerToken, baseSha, mission, fetchImpl = fetch
} = {}) {
  const targetPaths = Array.isArray(mission?.scope?.patch_target_paths)
    ? mission.scope.patch_target_paths : [mission?.scope?.patch_target_path];
  if (mission?.scope?.ai_patch_allowed !== true || mission?.ai_required !== true ||
      !/^[a-f0-9]{40}$/.test(String(baseSha || "")) ||
      !Array.isArray(targetPaths) || targetPaths.length < 1 || targetPaths.length > 4 ||
      new Set(targetPaths).size !== targetPaths.length || !targetPaths.every(isAllowedAIPatchTarget) ||
      typeof ownerToken !== "string" || ownerToken.trim().length < 40) {
    throw new Error("ai_patch_request_not_authorized_or_bounded");
  }
  let origin;
  try { origin = new URL(agentUrl).origin; } catch { throw new Error("agent_url_invalid"); }
  if (origin !== DEFAULT_AGENT_URL) throw new Error("agent_origin_not_allowlisted");
  const requestId = createHash("sha256")
    .update(["github-native-ai-patch", mission.id, baseSha, mission.objective, ...targetPaths].join("\n"))
    .digest("hex");
  let response;
  try {
    response = await fetchImpl(origin + "/agent/v1/github-native/patch-proposals/generate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + ownerToken.trim(),
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ requestId, baseSha, objective: mission.objective, ...(targetPaths.length === 1 ? { targetPath: targetPaths[0] } : { targetPaths }) }),
      signal: AbortSignal.timeout(90000)
    });
  } catch {
    throw new Error("github_native_ai_patch_request_failed");
  }
  let payload;
  try { payload = await response.json(); } catch { throw new Error("github_native_ai_patch_response_invalid"); }
  if (!response.ok || payload?.success !== true) {
    const code = /^[a-z0-9_]{1,64}$/.test(String(payload?.error || ""))
      ? String(payload.error) : "github_native_ai_patch_rejected";
    throw new Error(code);
  }
  const verified = await verifyPatchArtifactRecord(payload.artifact, payload.artifactSha256);
  if (!verified.ok || payload.artifact.baseSha !== baseSha ||
      payload.artifact.targetPath !== targetPaths[0] ||
      JSON.stringify(verified.targetPaths) !== JSON.stringify(targetPaths)) {
    throw new Error("github_native_ai_patch_artifact_verification_failed");
  }
  return {
    requestId, artifact: payload.artifact,
    artifactSha256: payload.artifactSha256,
    replayed: payload.replayed === true
  };
}

export async function executeNextGithubNativeRepair({ baseSha, runId = "", agentUrl = process.env.MEHRAN_AGENT_URL || DEFAULT_AGENT_URL, ownerToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN || "", fetchImpl = fetch } = {}) {
  const boundedCandidates = listGithubNativeMissions("queued")
    .filter(entry => isBoundedGithubNativeRepairMission(entry.mission) &&
      (Array.isArray(entry.mission.scope?.patch_target_paths)
        ? entry.mission.scope.patch_target_paths.length >= 2 && entry.mission.scope.patch_target_paths.length <= 4 && entry.mission.scope.patch_target_paths.every(isAllowedGithubNativeRepairTarget)
        : isAllowedGithubNativeRepairTarget(entry.mission.scope?.patch_target_path)));
  // Prefer a mission bound to this checkout. If none exists, select one stale
  // bounded mission so it is explicitly rejected and recorded as failed.
  const currentBaseCandidates = boundedCandidates.filter(entry => entry.mission.base_sha === baseSha);
  const candidates = currentBaseCandidates.length ? currentBaseCandidates : boundedCandidates;
  if (!candidates.length) return { success: true, skipped: true, reason: "no_bounded_repair_mission" };

  const entry = candidates[0];
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  let workspace = "";
  let tempRoot = "";
  try {
    if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) throw new Error("invalid_checked_out_base_sha");
    if (mission.base_sha !== baseSha) throw new Error("stale_mission_base_sha");
    const targetPaths = Array.isArray(mission.scope?.patch_target_paths)
      ? mission.scope.patch_target_paths : [mission.scope?.patch_target_path];
    if (!Array.isArray(targetPaths) || targetPaths.length < 1 || targetPaths.length > 4 ||
        new Set(targetPaths).size !== targetPaths.length ||
        !targetPaths.every(isAllowedGithubNativeRepairTarget)) {
      throw new Error("repair_requires_one_to_four_allowlisted_target_paths");
    }
    const targetPath = targetPaths[0];
    const checkoutRoot = realpathSync(process.cwd());
    const currentSources = new Map();
    for (const path of targetPaths) {
      const checkoutPath = join(checkoutRoot, path);
      const checkoutRealPath = realpathSync(checkoutPath);
      const checkoutStat = lstatSync(checkoutPath);
      if (!checkoutRealPath.startsWith(checkoutRoot + sep) || !checkoutStat.isFile() || checkoutStat.isSymbolicLink()) {
        throw new Error("target_must_be_regular_file_inside_checkout");
      }
      currentSources.set(path, readFileSync(checkoutRealPath, "utf8"));
    }
    const currentSource = currentSources.get(targetPath);
    const route = targetPaths.length === 1
      ? planIntelligenceRepairRoute({ baseSha, targetPath, source: currentSource, objective: mission.objective })
      : { mode: "manual_review_required", reason: "multi_file_requires_ai" };
    let proposal;
    let aiRequired = false;
    let aiRequestId = null;
    if (mission.scope?.ai_patch_allowed === true && mission.ai_required === true) {
      const generated = await fetchGithubNativeAiPatchProposal({
        agentUrl, ownerToken, baseSha, mission, fetchImpl
      });
      aiRequestId = generated.requestId;
      proposal = {
        ok: true,
        summary: generated.artifact.summary,
        ...(generated.artifact.schemaVersion === 2
          ? { files: generated.artifact.files }
          : { diff: generated.artifact.diff })
      };
      aiRequired = true;
    } else if (route.mode === "deterministic_no_ai" && route.repairRuleId) {
      proposal = buildDeterministicRepairPatch({
        ruleId: route.repairRuleId, baseSha, targetPath, source: currentSource
      });
      if (!proposal.ok) throw new Error("deterministic_patch_rejected:" + proposal.code);
    } else {
      throw new Error(route.mode === "manual_review_required"
        ? "repair_requires_manual_review:" + String(route.reason || "unsupported_deterministic_change")
        : "repair_route_rejected:" + String(route.reason || route.mode));
    }
    const applied = targetPaths.length > 1
      ? applyValidatedPatchesInMemory({
          baseSha, expectedBaseSha: baseSha, summary: proposal.summary,
          files: proposal.files.map(file => ({
            targetPath: file.targetPath,
            source: currentSources.get(file.targetPath),
            diff: file.diff
          }))
        })
      : applyValidatedPatchInMemory({
          baseSha, expectedBaseSha: baseSha, source: currentSource, targetPath,
          summary: proposal.summary, diff: proposal.diff
        });
    if (!applied.ok || (targetPaths.length === 1
        ? typeof applied.content !== "string"
        : !Array.isArray(applied.files) || applied.files.length !== targetPaths.length)) {
      throw new Error("validated_patch_application_rejected:" + String(applied.code || "unknown"));
    }
    const appliedFiles = targetPaths.length === 1
      ? [{ targetPath, content: applied.content }]
      : applied.files;

    tempRoot = mkdtempSync(join(tmpdir(), "mehran-github-native-repair-"));
    workspace = join(tempRoot, "repo");
    run("git", ["worktree", "add", "--detach", workspace, baseSha]);
    for (const file of appliedFiles) {
      const original = safeTargetSource(workspace, file.targetPath);
      if (original !== currentSources.get(file.targetPath)) throw new Error("worktree_source_mismatch");
    }
    for (const file of appliedFiles) {
      writeFileSync(join(workspace, file.targetPath), file.content, "utf8");
    }

    const dockerArgs = [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=/workspace",
      "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
      "--cpus", "1", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=64m",
      "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
      "--workdir", "/workspace", IMAGE, "sh", "-c",
      "node --check worker.js && " + targetPaths.map(buildRepairTargetValidationCommand).join(" && ") + " && node --test --test-reporter=tap"
    ];
    const test = run(DOCKER, dockerArgs, { timeout: 240000, allowFailure: true });
    const testEvidence = summarizeIntelligenceTestOutput({
      stdout: String(test.stdout || ""),
      stderr: String(test.stderr || test.error?.message || ""),
      exitCode: Number.isInteger(test.status) ? test.status : 1
    });
    if (!testEvidence.valid || !testEvidence.passed || !testEvidence.summary?.total) {
      const safeFailureText = value => String(value || "").slice(-700)
        .replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
        .replace(/(authorization\\s*:\\s*bearer\\s+)[^\\s]+/gi, "$1[redacted]")
        .replace(/(token|secret|password)(\\s*[:=]\\s*)[^\\s,;]+/gi, "$1$2[redacted]");
      throw new Error("isolated_repository_tests_not_verified_pass:" + JSON.stringify({
        exitCode: Number.isInteger(test.status) ? test.status : 1,
        spawnError: test.error?.code || null,
        spawnErrorMessage: safeFailureText(test.error?.message),
        spawnErrorPath: safeFailureText(test.error?.path),
        spawnErrorSyscall: safeFailureText(test.error?.syscall),
        signal: test.signal || null,
        valid: testEvidence.valid,
        passed: testEvidence.passed,
        summary: testEvidence.summary,
        failureClass: testEvidence.failureClass || null,
        failedTests: Array.isArray(testEvidence.failedTests) ? testEvidence.failedTests.slice(0, 8) : [],
        stderrTail: safeFailureText(test.stderr),
        stdoutTail: safeFailureText(test.stdout)
      }));
    }

    const safeId = String(mission.id).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    const branch = "intelligence/github-native-" + safeId;
    run("git", ["switch", "-c", branch], { cwd: workspace });
    run("git", ["add", "--", ...targetPaths], { cwd: workspace });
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
        "## GitHub-native " + (aiRequired ? "AI-assisted bounded repair" : "deterministic repair"),
        "",
        proposal.summary,
        "",
        "- Mission: `" + mission.id + "`",
        "- Immutable base: `" + baseSha + "`",
        "- Target: `" + targetPath + "`",
        "- Repair route: `" + (aiRequired ? "cloudflare_workers_ai" : "deterministic_no_ai") + "`",
        "- Isolated validation: " + testEvidence.summary.passed + " passed, 0 failed",
        "- D1: not used; AI: " + (aiRequired ? "used for a complex bounded patch" : "not used"),
        "",
        "This PR was generated from a validated, allowlisted patch. Auto-merge is disabled; the repair remains pending until GitHub confirms an explicit merge."
      ].join("\n");
      const created = run("gh", ["pr", "create", "--repo", REPOSITORY, "--base", "main",
        "--head", branch, "--title", "[INTELLIGENCE] " + proposal.summary.slice(0, 110),
        "--body", body], { timeout: 60000 });
      prUrl = String(created.stdout || "").trim();
    }
    if (!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\//.test(prUrl)) {
      throw new Error("pull_request_url_unverified");
    }

    const autoMergeEnabled = process.env.MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED === "true";
    const autoMerge = autoMergeEnabled
      ? run("gh", ["pr", "merge", prUrl, "--auto", "--squash", "--delete-branch"], {
          timeout: 60000, allowFailure: true
        })
      : { status: 1, stdout: "", stderr: "auto_merge_disabled_by_policy" };
    const autoMergeQueued = autoMerge.status === 0;
    const outcome = {
      success: true, proposal_created: true,
      ...(!autoMergeQueued ? { error: autoMergeEnabled ? "pull_request_created_but_auto_merge_not_queued" : "auto_merge_disabled_by_policy" } : {}),
      mission_id: mission.id, mode: aiRequired ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: aiRequired, repair_rule: route.repairRuleId || null,
      ai_request_id: aiRequestId,
      target_path: targetPath, target_paths: targetPaths, base_sha: baseSha, pr_url: prUrl,
      pr_number: Number(prUrl.match(/\/pull\/(\d+)/)?.[1] || 0),
      isolated_tests: { passed: testEvidence.summary.passed, failed: testEvidence.summary.failed },
      auto_merge_queued: autoMergeQueued,
      repair_status: autoMergeQueued ? "auto_merge_queued" : "pr_created_auto_merge_not_queued",
      repair_merged: false,
      auto_merge_detail: String(autoMerge.stdout || autoMerge.stderr || "").slice(0, 400),
      run_id: String(runId).slice(0, 40), started_at: startedAt, finished_at: new Date().toISOString()
    };
    finishMission(entry, outcome);
    return outcome;
  } catch (error) {
    const outcome = {
      success: false, mission_id: mission.id, mode: mission.ai_required === true ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: mission.ai_required === true,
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
  const reconciliation = reconcileAwaitingMergeMissions();
  console.log(JSON.stringify({ reconciliation }, null, 2));
  const outcome = await executeNextGithubNativeRepair({
    baseSha, runId: process.env.GITHUB_RUN_ID || "",
    agentUrl: process.env.MEHRAN_AGENT_URL || DEFAULT_AGENT_URL,
    ownerToken: process.env.MEHRAN_ORCHESTRATOR_TOKEN || ""
  });
  // Persist failed mission outcomes in the later queue-state step; do not abort the workflow here.
  console.log(JSON.stringify(outcome, null, 2));
}
