/**
 * GitHub-native mission queue (no Cloudflare D1).
 *
 * Missions and outcomes are plain JSON files under intelligence/github-native/.
 * The Actions runner is the executor; Git is the durable store.
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";
import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

export const GITHUB_NATIVE_ROOT = "intelligence/github-native";
export const GITHUB_NATIVE_QUEUE_DIR = join(GITHUB_NATIVE_ROOT, "queue");
export const GITHUB_NATIVE_COMPLETED_DIR = join(GITHUB_NATIVE_ROOT, "completed");
export const GITHUB_NATIVE_FAILED_DIR = join(GITHUB_NATIVE_ROOT, "failed");

const ALLOWED_ACTIONS = Object.freeze([
  "inspect_repository",
  "repository_quality_check",
  "source_security_audit",
  "run_repository_tests"
]);

function ensureDirs() {
  for (const dir of [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR]) {
    mkdirSync(dir, { recursive: true });
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

export function listGithubNativeMissions(status = "queued") {
  ensureDirs();
  const dir =
    status === "completed" ? GITHUB_NATIVE_COMPLETED_DIR :
    status === "failed" ? GITHUB_NATIVE_FAILED_DIR :
    GITHUB_NATIVE_QUEUE_DIR;
  return readdirSync(dir)
    .filter(name => name.endsWith(".json"))
    .sort()
    .map(name => {
      const path = join(dir, name);
      const mission = readJson(path);
      return { path, name, mission };
    });
}

export function buildGithubNativeSelfRepairMission({ baseSha, findings = [], runId = "" } = {}) {
  const actionable = findings.filter(item => item?.severity === "high" || item?.severity === "medium");
  if (!actionable.length) return { skipped: true, reason: "no_actionable_findings" };

  // Only this exact, deterministic diagnostic can enter the code-repair lane.
  // Never infer a target from free-form detail text.
  const repairFinding = actionable.length === 1 ? actionable[0] : null;
  const repairTarget = repairFinding?.code === "standalone_debugger_statement" &&
    typeof repairFinding.targetPath === "string" && isAllowedPatchPath(repairFinding.targetPath)
      ? repairFinding.targetPath : null;
  const repairable = Boolean(repairTarget && /^[a-f0-9]{40}$/.test(String(baseSha || "")));
  const id = randomUUID();
  const mission = {
    schema_version: 1,
    id,
    source: "github_native_self_repair",
    created_at: new Date().toISOString(),
    base_sha: typeof baseSha === "string" ? baseSha.toLowerCase() : null,
    run_id: String(runId || "").slice(0, 40),
    objective: repairable
      ? "Remove the single confirmed standalone debugger statement."
      : ["GitHub-native diagnostic review (no D1).", "Unsupported or multiple findings require manual review.",
          ...actionable.slice(0, 5).map((item, index) => `${index + 1}. [${item.severity}] ${item.code}: ${item.detail || ""}`.slice(0, 200))
        ].join(" ").slice(0, 700),
    mode: repairable ? "bounded_app_repair" : "read_only_diagnostic",
    scope: {
      allowed_actions: repairable
        ? [...ALLOWED_ACTIONS, "run_repository_tests", "propose_code_patch"]
        : [...ALLOWED_ACTIONS],
      ...(repairable ? { patch_target_path: repairTarget } : {}),
      forbidden: repairable
        ? ["direct_source_writes","production_patch_application","unisolated_branch_creation",
            "unverified_pull_request_creation","merge","deployment","secret_access",
            "credential_or_token_output","wallet_data_access","wallet_operations",
            "financial_operations","arbitrary_shell","changes_to_production_state"]
        : ["source_changes","patch_application","branch_creation","pull_request_creation",
            "merge","deployment","secret_access","arbitrary_shell","changes_to_production_state",
            "wallet_operations","ai_inference"],
      inspect_paths: repairable ? [repairTarget] : ["@app-inventory"]
    },
    findings: actionable.slice(0, 5).map(item => ({
      severity: item.severity === "high" ? "high" : "medium",
      code: String(item.code || "unknown").slice(0, 64),
      detail: String(item.detail || "").slice(0, 240)
    })),
    status: "queued",
    d1_required: false,
    ai_required: false
  };
  return { skipped: false, mission };
}

export function enqueueGithubNativeMission(mission) {
  ensureDirs();
  if (!mission?.id || typeof mission.id !== "string") {
    throw new TypeError("mission.id is required");
  }
  const stamp = (mission.created_at || new Date().toISOString())
    .slice(0, 19)
    .replace(/[-:T]/g, "");
  const name = `${stamp}_${mission.id.slice(0, 8)}.json`;
  const path = join(GITHUB_NATIVE_QUEUE_DIR, name);
  writeJson(path, { ...mission, status: "queued" });
  return { path, name, missionId: mission.id };
}

export function claimNextGithubNativeMission() {
  const queued = listGithubNativeMissions("queued");
  // Bounded code-repair missions belong exclusively to the isolated repair
  // runner. The routine diagnostic executor must never claim or fail them.
  const diagnostic = queued.find(entry => {
    const mission = entry.mission;
    const requestsPatch = mission?.mode === "bounded_app_repair" ||
      mission?.mode === "auto_classify" ||
      mission?.scope?.mode === "bounded_app_repair" ||
      mission?.scope?.mode === "auto_classify" ||
      (Array.isArray(mission?.scope?.allowed_actions) &&
        mission.scope.allowed_actions.includes("propose_code_patch"));
    return !requestsPatch;
  });
  return diagnostic || null;
}

/**
 * Execute one deterministic mission against the checked-out repository.
 * No network, no D1, no AI.
 */
export function executeGithubNativeMission(entry, { baseSha } = {}) {
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  const checks = [];
  const repairRequested = mission?.mode === "bounded_app_repair" ||
    mission?.mode === "auto_classify" ||
    mission?.scope?.mode === "bounded_app_repair" ||
    mission?.scope?.mode === "auto_classify" ||
    (Array.isArray(mission?.scope?.allowed_actions) &&
      mission.scope.allowed_actions.includes("propose_code_patch"));
  if (repairRequested) {
    checks.push({
      name: "bounded_repair_executor",
      passed: false,
      detail: "proposal_generation_and_isolated_pr_execution_not_implemented"
    });
  }

  // Never equate repository path probes with execution of a requested capability.
  // Until a dedicated dispatcher exists for an action, fail it closed and retain
  // an explicit outcome instead of completing the mission on unrelated checks.
  const requestedActions = Array.isArray(mission?.scope?.allowed_actions)
    ? [...new Set(mission.scope.allowed_actions)]
    : [];
  for (const action of requestedActions) {
    checks.push({
      name: `action_dispatch:${String(action).slice(0, 80)}`,
      passed: false,
      detail: "action_dispatch_not_implemented"
    });
  }
  if (!requestedActions.length) {
    checks.push({
      name: "action_contract",
      passed: false,
      detail: "requested_actions_missing"
    });
  }

  const criticalPaths = [
    "worker.js",
    "wrangler.jsonc",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-github-native-queue.mjs",
    ".github/workflows/intelligence-github-native.yml"
  ];

  for (const rel of criticalPaths) {
    const present = existsSync(rel);
    checks.push({
      name: `path_exists:${rel}`,
      passed: present,
      detail: present ? "present" : "missing"
    });
  }

  let minuteCron = false;
  if (existsSync("wrangler.jsonc")) {
    try {
      const wrangler = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
      const crons = Array.isArray(wrangler?.triggers?.crons) ? wrangler.triggers.crons : [];
      minuteCron = crons.some(value => value === "* * * * *");
      checks.push({
        name: "no_minute_level_cron",
        passed: !minuteCron,
        detail: minuteCron ? "minute_cron_present" : "ok"
      });
    } catch (error) {
      checks.push({
        name: "wrangler_parse",
        passed: false,
        detail: String(error?.message || error).slice(0, 120)
      });
    }
  }

  const failed = checks.filter(item => item.passed !== true);
  const outcome = {
    mission_id: mission.id,
    mode: "github_native",
    d1_required: false,
    ai_required: false,
    base_sha: baseSha || mission.base_sha || null,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    success: failed.length === 0,
    checks,
    failed_checks: failed.map(item => item.name),
    objective: mission.objective
  };

  ensureDirs();
  const targetDir = outcome.success ? GITHUB_NATIVE_COMPLETED_DIR : GITHUB_NATIVE_FAILED_DIR;
  const targetPath = join(targetDir, entry.name);
  writeJson(targetPath, {
    ...mission,
    status: outcome.success ? "completed" : "failed",
    outcome
  });
  if (existsSync(entry.path)) {
    unlinkSync(entry.path);
  }

  return outcome;
}

export function githubNativeQueueDigest() {
  ensureDirs();
  const queued = listGithubNativeMissions("queued");
  const completed = listGithubNativeMissions("completed");
  const failed = listGithubNativeMissions("failed");
  return {
    queued: queued.length,
    completed: completed.length,
    failed: failed.length,
    nextMissionId: queued[0]?.mission?.id || null
  };
}
