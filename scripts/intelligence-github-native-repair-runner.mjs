/**
 * GitHub-native bounded repair executor.
 * Deterministic repairs bypass AI; eligible complex single-file repairs request a
 * quota-guarded Worker proposal. Every accepted patch is tested offline before PR creation.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";
import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";
import { buildDeterministicRepairBatch } from "./intelligence-deterministic-repair-batch.mjs";
import { applyValidatedPatchInMemory, applyValidatedPatchesInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { generateGithubNativeAIProposal, safeWorkerDiagnostic } from "./intelligence-github-native-ai-transport.mjs";
import {
  GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR,
  listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";

const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "public.ecr.aws/docker/library/node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const DOCKER = process.env.MEHRAN_REPAIR_DOCKER_BIN || "docker";

function run(command, args, { cwd, timeout = 120000, allowFailure = false } = {}) {
  const childEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // The orchestration bearer token is used only by the in-process HTTPS transport.
  // Never inherit it into Git, Docker, gh, or other child processes.
  delete childEnv.MEHRAN_ORCHESTRATOR_TOKEN;
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024,
    env: childEnv
  });
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(String(result.error?.message || result.stderr || result.stdout || command + "_failed").slice(-1800));
  }
  return result;
}

export function isAllowedGithubNativeRepairTarget(path) {
  // Repair execution accepts supported source/configuration files anywhere in
  // the repository, using the same path policy as mission admission. Directory
  // prefixes are not used as an artificial restriction.
  return typeof path === "string" &&
    /\.(?:mjs|js|cjs|py|json|html|css)$/i.test(path) &&
    isAllowedPatchPath(path) &&
    !isTestSourcePath(path);
}

function shellQuote(value) {
  // All repository paths are passed as one literal shell argument, including
  // spaces, Unicode, quotes, and leading dashes.
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

export function buildRepairTargetValidationCommand(targetPath) {
  if (!isAllowedGithubNativeRepairTarget(targetPath)) return null;
  const extension = targetPath.slice(targetPath.lastIndexOf(".")).toLowerCase();
  const quotedPath = shellQuote(targetPath);
  if ([".mjs", ".js", ".cjs"].includes(extension)) return "node --check -- " + quotedPath;
  if (extension === ".py") {
    return "python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); compile(p.read_text(encoding=\"utf-8\"), str(p), \"exec\")' " + quotedPath;
  }
  if (extension === ".json") {
    return "node -e 'JSON.parse(require(\"node:fs\").readFileSync(process.argv[1], \"utf8\"))' " + quotedPath;
  }
  if (extension === ".html") {
    return "python3 -c 'import pathlib,sys; from html.parser import HTMLParser; p=HTMLParser(convert_charrefs=True); p.feed(pathlib.Path(sys.argv[1]).read_text(encoding=\"utf-8\")); p.close()' " + quotedPath;
  }
  if (extension === ".css") {
    return "node -e 'const s=require(\"node:fs\").readFileSync(process.argv[1],\"utf8\");let n=0;for(const x of s){if(x===\"{\")n++;else if(x===\"}\"&&--n<0)process.exit(1)}if(n!==0)process.exit(1)' " + quotedPath;
  }
  return null;
}

export function isBoundedGithubNativeRepairMission(mission) {
  const verification = mission?.diagnostic_verification;
  const targetPath = mission?.scope?.patch_target_path;
  const targetPaths = Array.isArray(mission?.scope?.patch_target_paths)
    ? mission.scope.patch_target_paths : (typeof targetPath === "string" ? [targetPath] : []);
  const verifiedTargets = Array.isArray(verification?.targets) ? verification.targets : [{
    target_path: verification?.target_path, finding_code: verification?.finding_code
  }];
  const singleEvidenceValid = targetPaths.length === 1 &&
    verifiedTargets.length === 1 &&
    verifiedTargets[0]?.target_path === targetPaths[0] &&
    typeof verifiedTargets[0]?.finding_code === "string" &&
    /^[a-f0-9]{64}$/.test(String(verifiedTargets[0]?.source_sha256 || "")) &&
    mission?.findings?.some(finding =>
      (finding?.code === verifiedTargets[0].finding_code ||
        finding?.failureCode === verifiedTargets[0].finding_code) &&
      finding?.targetPath === verifiedTargets[0].target_path
    );
  const batchEvidenceValid = singleEvidenceValid || (
    targetPaths.length >= 2 && verifiedTargets.length === targetPaths.length &&
    targetPaths.length <= 4 &&
    verifiedTargets.every((target, index) =>
      target?.target_path === targetPaths[index] &&
      typeof target?.finding_code === "string" &&
      typeof target?.rule_id === "string" &&
      /^[a-f0-9]{64}$/.test(String(target?.source_sha256 || "")) &&
      mission?.findings?.some(finding =>
        (finding?.code === target.finding_code || finding?.failureCode === target.finding_code) &&
        finding?.targetPath === target.target_path
      )
    )
  );
  return Boolean(mission && mission.status === "queued" &&
    ["bounded_app_repair", "auto_classify"].includes(mission.mode) &&
    Array.isArray(mission.scope?.allowed_actions) &&
    mission.scope.allowed_actions.includes("propose_code_patch") &&
    verification?.status === "confirmed" &&
    /^[a-f0-9]{40}$/.test(String(mission.base_sha || "")) &&
    verification.base_sha === mission.base_sha &&
    /^[a-f0-9]{64}$/.test(String(verification.digest || "")) &&
    Array.isArray(targetPaths) && targetPaths.length >= 1 && targetPaths.length <= 4 &&
    new Set(targetPaths).size === targetPaths.length &&
    targetPaths.every(isAllowedGithubNativeRepairTarget) &&
    batchEvidenceValid &&
    (targetPaths.length === 1 || typeof mission.scope?.deterministic_rule_id === "string"));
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

function canonicalMissionIntent(mission) {
  const normalize = value => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  };
  const { status, outcome, ...intent } = mission || {};
  return JSON.stringify(normalize(intent));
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
  const destination = join(targetDir, entry.name);
  if (entry.path === destination) throw new Error("mission_state_transition_same_directory");
  if (existsSync(destination)) {
    let existing = null;
    try { existing = JSON.parse(readFileSync(destination, "utf8")); } catch {}
    if (existing?.id === entry.mission?.id && existing?.status === status &&
        canonicalMissionIntent(existing) === canonicalMissionIntent(entry.mission)) {
      // A prior attempt already committed this exact transition. Retire only
      // the duplicate source record; never overwrite the authoritative state.
      // The terminal destination is already authoritative. If source
      // retirement fails, leave the duplicate for queue reconciliation; do
      // not turn a committed success into a contradictory failed transition.
      try { unlinkSync(entry.path); } catch (error) {
        if (error?.code !== "ENOENT") return { persisted: true, source_retirement_pending: true };
      }
      return { persisted: true, source_retirement_pending: false };
    }
    // A filename collision must not abort the entire repair pass. Preserve the
    // source record under a unique marker for later inspection.
    renameSync(entry.path, entry.path + ".collision." + randomUUID());
    return { persisted: false, conflict: true };
  }

  // Commit the complete destination record first. Source retirement is a
  // separate best-effort step: after the rename, the terminal record is
  // durable and the queue reader can reconcile any surviving source copy.
  const temporary = join(targetDir, "." + entry.name + "." + process.pid + "." + Date.now() + ".tmp");
  try {
    writeFileSync(temporary, JSON.stringify({
      ...entry.mission, status, outcome
    }, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  try { unlinkSync(entry.path); } catch (error) {
    if (error?.code !== "ENOENT") return { persisted: true, source_retirement_pending: true };
  }
  return { persisted: true, source_retirement_pending: false };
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
    return moveMissionState(entry, "awaiting_merge", outcome);
  }
  return moveMissionState(entry, outcome.success === true ? "completed" : "failed", outcome);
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
      const pullRequestState = String(pr?.state || "").toLowerCase();
      if (!pr || !["open", "closed", "merged"].includes(pullRequestState)) {
        throw new Error("invalid_pull_request_state");
      }
    } catch {
      summary.unavailable += 1;
      continue;
    }
    summary.checked += 1;
    const pullRequestState = String(pr.state || "").toLowerCase();
    if (pullRequestState === "merged" || pr.merged === true ||
        (typeof pr.mergedAt === "string" && pr.mergedAt.length > 0)) {
      const mergedOutcome = {
        ...outcome, success: true, repair_status: "merged", repair_merged: true,
        merged_at: pr.mergedAt || new Date().toISOString()
      };
      const transition = moveMissionState(entry, "completed", mergedOutcome);
      if (transition.persisted) summary.completed += 1;
      else summary.unavailable += 1;
    } else if (pullRequestState === "closed") {
      const failedOutcome = {
        ...outcome, success: false, repair_status: "closed_unmerged",
        repair_merged: false, error: "pull_request_closed_without_merge"
      };
      const transition = moveMissionState(entry, "failed", failedOutcome);
      if (transition.persisted) summary.failed += 1;
      else summary.unavailable += 1;
    } else {
      summary.still_open += 1;
    }
  }
  return summary;
}

export async function executeNextGithubNativeRepair({ baseSha, runId = "" } = {}) {
  const queuedMissions = listGithubNativeMissions("queued");
  const isRepairIntent = entry => {
    const mission = entry?.mission || {};
    const scope = mission.scope || {};
    // Test-authoring is a separate maintenance lane. It also proposes a patch,
    // but its mission contract is not the application-repair contract and must
    // never be quarantined by this runner as an invalid repair mission.
    if (mission.mode === "bounded_test_authoring" || scope.lane === "test_authoring") return false;
    const actions = Array.isArray(scope.allowed_actions) ? scope.allowed_actions : [];
    return ["bounded_app_repair", "auto_classify"].includes(mission.mode) ||
      ["bounded_app_repair", "auto_classify"].includes(scope.mode) ||
      actions.includes("propose_code_patch");
  };
  // Invalid patch-intent records must not remain invisible in the queue forever.
  // Quarantine them with evidence instead of letting them block all future intake.
  const invalidRepairMissions = queuedMissions.filter(entry =>
    isRepairIntent(entry) && !isBoundedGithubNativeRepairMission(entry.mission));
  for (const entry of invalidRepairMissions) {
    moveMissionState(entry, "failed", {
      success: false, error_code: "invalid_bounded_repair_mission",
      reason: "queued_patch_mission_failed_bounded_policy_validation",
      mission_id: entry.mission?.id || null, base_sha: entry.mission?.base_sha || null,
      finished_at: new Date().toISOString()
    });
  }
  const boundedCandidates = queuedMissions.filter(entry => {
    const mission = entry?.mission || {};
    if (!isBoundedGithubNativeRepairMission(mission)) return false;
    // Keep candidate selection consistent with mission validation: both a
    // single target and a 2–4 file deterministic batch may be represented as
    // patch_target_paths. Previously the array form accidentally required at
    // least two paths, stranding otherwise-valid one-file missions forever.
    const targetPaths = Array.isArray(mission.scope?.patch_target_paths)
      ? mission.scope.patch_target_paths : [mission.scope?.patch_target_path];
    return targetPaths.length >= 1 && targetPaths.length <= 4 &&
      targetPaths.every(isAllowedGithubNativeRepairTarget);
  });
  // Drain every stale base-SHA mission in this pass. A single stale item must
  // not occupy one workflow run per tick ahead of current, executable work.
  const staleCandidates = boundedCandidates.filter(entry => entry.mission.base_sha !== baseSha);
  for (const entry of staleCandidates) {
    moveMissionState(entry, "failed", {
      success: false, error_code: "stale_mission_base_sha",
      reason: "mission_base_sha_does_not_match_checked_out_commit",
      mission_id: entry.mission?.id || null, base_sha: entry.mission?.base_sha || null,
      checked_out_base_sha: baseSha || null, finished_at: new Date().toISOString()
    });
  }
  const nowMs = Date.now();
  // A temporarily unavailable AI provider must not monopolize the FIFO repair
  // queue. Deferred missions remain durable, but are skipped until retry time.
  const candidates = boundedCandidates.filter(entry => {
    if (entry.mission.base_sha !== baseSha) return false;
    const retryAfter = Date.parse(entry.mission.ai_retry_after || "");
    return !Number.isFinite(retryAfter) || retryAfter <= nowMs;
  }).sort((a, b) => {
    // Deterministic work has priority over quota-consuming AI work. Within
    // each lane use the persisted creation time, with mission ID as a stable
    // tie-breaker; filesystem enumeration order is not a queue contract.
    const aNeedsAI = a.mission.ai_required === true || a.mission.scope?.ai_patch_allowed === true;
    const bNeedsAI = b.mission.ai_required === true || b.mission.scope?.ai_patch_allowed === true;
    const laneOrder = Number(aNeedsAI) - Number(bNeedsAI);
    if (laneOrder) return laneOrder;
    const aCreated = Date.parse(a.mission.created_at || a.mission.createdAt || "");
    const bCreated = Date.parse(b.mission.created_at || b.mission.createdAt || "");
    const aTime = Number.isFinite(aCreated) ? aCreated : Number.MAX_SAFE_INTEGER;
    const bTime = Number.isFinite(bCreated) ? bCreated : Number.MAX_SAFE_INTEGER;
    return aTime - bTime || String(a.mission.id || "").localeCompare(String(b.mission.id || ""));
  });
  const deferredCandidates = boundedCandidates.filter(entry =>
    entry.mission.base_sha === baseSha &&
    Number.isFinite(Date.parse(entry.mission.ai_retry_after || "")) &&
    Date.parse(entry.mission.ai_retry_after) > nowMs
  );
  if (!candidates.length) return {
    success: true, skipped: true, reason: "no_current_bounded_repair_mission",
    quarantinedInvalidRepairMissions: invalidRepairMissions.length,
    quarantinedStaleRepairMissions: staleCandidates.length,
    deferredRepairMissions: deferredCandidates.length
  };

  const entry = candidates[0];
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  let workspace = "";
  let tempRoot = "";
  let providerDiagnostic = null;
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
    const currentSourceBytes = new Map();
    for (const path of targetPaths) {
      const checkoutPath = join(checkoutRoot, path);
      const checkoutRealPath = realpathSync(checkoutPath);
      const checkoutStat = lstatSync(checkoutPath);
      if (!checkoutRealPath.startsWith(checkoutRoot + sep) || !checkoutStat.isFile() || checkoutStat.isSymbolicLink()) {
        throw new Error("target_must_be_regular_file_inside_checkout");
      }
      const raw = readFileSync(checkoutRealPath);
      currentSourceBytes.set(path, raw);
      currentSources.set(path, raw.toString("utf8"));
    }
    const currentSource = currentSources.get(targetPath);
    const verifiedTargets = mission.diagnostic_verification?.targets;
    if (!Array.isArray(verifiedTargets) || verifiedTargets.length !== targetPaths.length ||
        verifiedTargets.some(target => {
          const source = currentSourceBytes.get(target?.target_path);
          const digest = source === undefined ? "" : createHash("sha256").update(source).digest("hex");
          return target?.target_path === undefined ||
            target.source_sha256 !== digest;
        })) {
      throw new Error("repair_source_provenance_sha256_mismatch");
    }
    const batchRuleId = mission.scope?.deterministic_rule_id;
    const aiRequired = mission.ai_required === true || mission.scope?.ai_patch_allowed === true;
    if (aiRequired && !targetPaths.every(isAllowedAIPatchTarget)) {
      throw new Error("ai_repair_target_format_not_supported");
    }
    const route = aiRequired
      ? { mode: "ai_assisted_worker", reason: "complex_finding_requires_quota_guarded_worker_proposal" }
      : (targetPaths.length === 1
        ? planIntelligenceRepairRoute({ baseSha, targetPath, source: currentSource, objective: mission.objective })
        : (typeof batchRuleId === "string"
          ? { mode: "deterministic_no_ai_batch", repairRuleId: batchRuleId }
          : { mode: "manual_review_required", reason: "multi_file_requires_manual_review" }));
    let proposal;
    if (aiRequired) {
      if (mission.scope?.ai_patch_allowed !== true || targetPaths.length !== 1) {
        throw new Error("ai_repair_scope_not_approved");
      }
      const generated = await generateGithubNativeAIProposal({
        baseSha, objective: mission.objective, targetPaths,
        attempt: Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0
      });
      if (!generated.ok) {
        providerDiagnostic = safeWorkerDiagnostic(generated.diagnostic);
        const error = new Error(generated.code);
        error.code = generated.code;
        error.deferred = generated.deferred === true;
        error.advanceRequestId = generated.advanceRequestId === true;
        error.diagnostic = providerDiagnostic;
        throw error;
      }
      proposal = {
        ok: true,
        summary: generated.artifact.summary,
        diff: generated.artifact.diff,
        artifact_sha256: generated.artifactSha256,
        artifact_path: generated.artifactPath,
        request_id: generated.requestId
      };
    } else if (route.mode === "deterministic_no_ai_batch" && route.repairRuleId) {
      proposal = buildDeterministicRepairBatch({
        ruleId: route.repairRuleId, baseSha,
        files: targetPaths.map(path => ({ targetPath: path, source: currentSources.get(path) }))
      });
      if (!proposal.ok) throw new Error("deterministic_batch_rejected:" + proposal.code);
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
    run("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-m", "INTELLIGENCE: " + proposal.summary.slice(0, 100)], { cwd: workspace });
    // Reconcile an already-created PR before pushing. A prior run may have
    // pushed the mission branch and created its PR, then crashed before the
    // durable queue transition. Rebuilding a fresh commit and pushing first
    // would be non-fast-forward and incorrectly terminally fail that mission.
    // Search every PR state, not only open PRs. A previous run may have
    // created the PR and then stopped after it was merged or closed but before
    // the durable mission transition. Reusing that PR lets the normal
    // reconciliation path record the authoritative terminal state.
    const existing = run("gh", ["pr", "list", "--repo", REPOSITORY, "--head", branch, "--state", "all",
      "--json", "url,number,headRefName,baseRefName,body,state,mergedAt"], { allowFailure: true });
    if (existing.error || existing.status !== 0) {
      const error = new Error("repair_pr_lookup_unavailable");
      error.code = "repair_pr_lookup_unavailable";
      error.deferred = true;
      throw error;
    }
    let existingPr = null;
    try {
      existingPr = JSON.parse(existing.stdout || "[]").find(pr =>
        ["OPEN", "CLOSED", "MERGED"].includes(pr?.state) &&
        pr?.headRefName === branch &&
        pr?.baseRefName === "main" &&
        typeof pr?.body === "string" &&
        pr.body.includes("- Mission: \`" + mission.id + "\`")
      ) || null;
    } catch {}
    let prUrl = existingPr?.url || "";
    if (!prUrl) {
      run("git", ["push", "origin", "HEAD:refs/heads/" + branch], { cwd: workspace, timeout: 120000 });
      const body = [
        "## GitHub-native " + (aiRequired ? "AI-assisted bounded repair" : "deterministic repair"),
        "",
        proposal.summary,
        "",
        "- Mission: `" + mission.id + "`",
        "- Immutable base: `" + baseSha + "`",
        "- Targets: " + targetPaths.map(path => "`" + path + "`").join(", "),
        "- Repair route: `" + (aiRequired ? "worker_ai_assisted_quota_gated" : "deterministic_no_ai") + "`",
        "- Isolated validation: " + testEvidence.summary.passed + " passed, 0 failed",
        "- D1: not used; AI: " + (aiRequired ? "used for a complex bounded patch" : "not used"),
        "",
        "This PR was generated from a validated, allowlisted patch. Auto-merge is disabled; merge requires independent review and required GitHub checks."
      ].join("\n");
      const created = run("gh", ["pr", "create", "--repo", REPOSITORY, "--base", "main",
        "--head", branch, "--title", "[INTELLIGENCE] " + proposal.summary.slice(0, 110),
        "--body", body], { timeout: 60000 });
      prUrl = String(created.stdout || "").trim();
    }
    if (!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\//.test(prUrl)) {
      throw new Error("pull_request_url_unverified");
    }

    // Automatic merge is prohibited; every repair PR requires human review.
    const autoMergeQueued = false;
    const outcome = {
      success: true, proposal_created: true,
      ...(!autoMergeQueued ? { error: "auto_merge_disabled_by_policy" } : {}),
      mission_id: mission.id, mode: aiRequired ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: aiRequired, repair_rule: route.repairRuleId || null,
      ...(aiRequired ? {
        ai_request_id: proposal.request_id,
        ai_artifact_sha256: proposal.artifact_sha256,
        ai_artifact_path: proposal.artifact_path
      } : {}),
      target_path: targetPath, target_paths: targetPaths, base_sha: baseSha, pr_url: prUrl,
      pr_number: Number(prUrl.match(/\/pull\/(\d+)/)?.[1] || 0),
      isolated_tests: { passed: testEvidence.summary.passed, failed: testEvidence.summary.failed },
      auto_merge_queued: autoMergeQueued,
      repair_status: "pr_created_pending_merge",
      repair_merged: false,
      run_id: String(runId).slice(0, 40), started_at: startedAt, finished_at: new Date().toISOString()
    };
    const transition = finishMission(entry, outcome);
    return {
      ...outcome,
      mission_state_persisted: transition.persisted === true,
      ...(transition.persisted === true ? {} : {
        success: false,
        error: "repair_outcome_created_but_mission_state_transition_conflicted"
      })
    };
  } catch (error) {
    const deferred = error?.deferred === true || [
      "ai_worker_not_configured", "ai_worker_unreachable", "ai_budget_exhausted",
      "ai_worker_http_401", "ai_worker_http_403", "ai_worker_http_408",
      "ai_worker_http_425", "ai_worker_http_429", "ai_worker_http_500",
      "ai_worker_http_502", "ai_worker_http_503", "ai_worker_http_504",
      "private_reports_store_unavailable", "ai_patch_generation_disabled_by_owner_policy",
      // GitHub Contents API contention/outages are transient infrastructure
      // failures. Keep the mission queued instead of terminally failing repair.
      "request_ledger_read_failed", "request_ledger_write_failed",
      "request_ledger_conflict", "request_finalization_failed",
      "private_artifact_store_temporarily_unavailable",
      "repair_pr_lookup_unavailable"
    ].includes(String(error?.code || ""));
    if (deferred) {
      if (error?.advanceRequestId === true) {
        const previousAttempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
        mission.ai_request_attempt = Math.min(10000, previousAttempt + 1);
      }
      mission.ai_last_retry_reason = String(error?.code || "worker_request_failed").slice(0, 80);
      mission.ai_retry_after = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      if (providerDiagnostic) mission.ai_last_provider_diagnostic = providerDiagnostic;
      const retryTemp = entry.path + "." + process.pid + "." + Date.now() + ".tmp";
      try {
        writeFileSync(retryTemp, JSON.stringify({ ...mission, status: "queued" }, null, 2) + "\n", { flag: "wx" });
        renameSync(retryTemp, entry.path);
      } catch (writeError) {
        rmSync(retryTemp, { force: true });
        throw writeError;
      }
      return {
        success: false, skipped: true, deferred: true, queued: true,
        mission_id: mission.id, mode: "github_native_ai_repair",
        d1_required: false, ai_required: true,
        reason: String(error?.code || error?.message || "ai_repair_temporarily_unavailable").slice(0, 100),
        request_attempt: Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0,
        retry: "next_bounded_repair_run",
        ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {})
      };
    }
    const outcome = {
      success: false, mission_id: mission.id, mode: mission.ai_required === true ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: mission.ai_required === true,
      error: String(error?.message || error).slice(0, 1000),
      ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {}),
      started_at: startedAt, finished_at: new Date().toISOString()
    };
    const transition = finishMission(entry, outcome);
    return { ...outcome, mission_state_persisted: transition.persisted === true };
  } finally {
    if (workspace) {
      try { run("git", ["worktree", "remove", "--force", workspace], { allowFailure: true }); } catch {}
    }
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function buildGithubNativeRepairRunnerResult(reconciliation = {}, outcome = {}) {
  const safeReconciliation = reconciliation && typeof reconciliation === "object" && !Array.isArray(reconciliation)
    ? reconciliation : {};
  const safeOutcome = outcome && typeof outcome === "object" && !Array.isArray(outcome)
    ? outcome : {};
  return { ...safeOutcome, reconciliation: safeReconciliation };
}

if (process.argv[1]?.endsWith("intelligence-github-native-repair-runner.mjs")) {
  const baseSha = run("git", ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  const reconciliation = reconcileAwaitingMergeMissions();
  const outcome = await executeNextGithubNativeRepair({
    baseSha, runId: process.env.GITHUB_RUN_ID || "",
  });
  // Emit one parseable JSON document for the workflow gate; preserve reconciliation alongside the mission result.
  console.log(JSON.stringify(buildGithubNativeRepairRunnerResult(reconciliation, outcome), null, 2));
}
