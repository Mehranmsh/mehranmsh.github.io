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
import { isAllowedPatchPath, isAllowedAIPatchTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";

export const GITHUB_NATIVE_ROOT = "intelligence/github-native";
export const GITHUB_NATIVE_QUEUE_DIR = join(GITHUB_NATIVE_ROOT, "queue");
export const GITHUB_NATIVE_COMPLETED_DIR = join(GITHUB_NATIVE_ROOT, "completed");
export const GITHUB_NATIVE_AWAITING_MERGE_DIR = join(GITHUB_NATIVE_ROOT, "awaiting_merge");
export const GITHUB_NATIVE_FAILED_DIR = join(GITHUB_NATIVE_ROOT, "failed");

const BLOCKED_REPAIR_CODES = new Set(["queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable", "queue_scan_limit_exceeded", "queue_json_corrupt", "queue_status_mismatch", "failed_mission_inventory_truncated", "failed_mission_inventory_unreadable", "source_scan_limit_exceeded", "repository_scan_incomplete", "repair_isolation_contract_broken", "ai_budget_policy_invalid", "github_native_workflow_invalid", "workflow_yaml_invalid", "wrangler_config_invalid", "high_frequency_worker_cron", "critical_path_missing"]);

/** Explicit repairability gate: unsupported findings never enter an automatic patch lane. */
export function classifyGithubNativeFinding(finding = {}) {
  const code = String(finding?.code || "unknown");
  const targetPath = typeof finding?.targetPath === "string" ? finding.targetPath : "";
  const allowed = isAllowedPatchPath(targetPath) && !isTestSourcePath(targetPath);
  const aiTarget = isAllowedAIPatchTarget(targetPath);
  if (BLOCKED_REPAIR_CODES.has(code)) return { code, lane: "blocked", automated: false, reason: "integrity_or_infrastructure_recovery_required" };
  if (["standalone_debugger_statement", "single_trailing_whitespace_line", "single_standalone_console_debug", "single_standalone_console_log", "single_standalone_console_info", "single_standalone_console_warn", "single_standalone_console_error"].includes(code) && allowed) return { code, lane: "deterministic", automated: true, reason: "allowlisted_single_source_cleanup" };
  if (["critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid"].includes(code) && aiTarget) return { code, lane: "manual_review", automated: false, reason: "complex_patch_requires_ai_provider_not_configured_on_github_only_route" };
  if (["standalone_debugger_statement", "critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid", "protected_source_syntax_invalid"].includes(code)) return { code, lane: "manual_review", automated: false, reason: "target_missing_or_disallowed" };
  return { code, lane: "manual_review", automated: false, reason: "no_approved_repair_rule" };
}

export function summarizeGithubNativeRepairability(findings = []) {
  const classified = findings.map(classifyGithubNativeFinding);
  return { total: classified.length, deterministic: classified.filter(x => x.lane === "deterministic").length, ai_assisted: classified.filter(x => x.lane === "ai_assisted").length, manual_review: classified.filter(x => x.lane === "manual_review").length, blocked: classified.filter(x => x.lane === "blocked").length, findings: classified };
}
const ALLOWED_ACTIONS = Object.freeze([
  "inspect_repository",
  "repository_quality_check",
  "source_security_audit",
  // Repository tests are dispatched only by the isolated repair runner after a real test run.
]);

function ensureDirs() {
  for (const dir of [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR]) {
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
    status === "awaiting_merge" ? GITHUB_NATIVE_AWAITING_MERGE_DIR :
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

  // Automatic repair accepts either one deterministic finding, one AI finding,
  // or 2–4 independently classified AI findings with explicit, unique targets.
  // Paths are never inferred from diagnostic prose.
  const repairability = summarizeGithubNativeRepairability(actionable);
  const single = actionable.length === 1 ? actionable[0] : null;
  const singleClassification = single ? classifyGithubNativeFinding(single) : null;
  const deterministicTarget = singleClassification?.lane === "deterministic" ? single.targetPath : null;
  const multiAiFindings = actionable.length >= 2 && actionable.length <= 4 &&
    actionable.every(item => classifyGithubNativeFinding(item).lane === "ai_assisted");
  const candidateFindings = multiAiFindings ? actionable : single ? [single] : [];
  const aiTargetPaths = candidateFindings.map(item => item.targetPath);
  const uniqueAiTargets = new Set(aiTargetPaths).size === aiTargetPaths.length;
  const aiRepairable = candidateFindings.length > 0 &&
    candidateFindings.every(item => classifyGithubNativeFinding(item).lane === "ai_assisted" &&
      isAllowedAIPatchTarget(item.targetPath)) &&
    uniqueAiTargets;
  const aiRepair = Boolean(aiRepairable && !deterministicTarget &&
    /^[a-f0-9]{40}$/.test(String(baseSha || "")));
  const repairTargetPaths = deterministicTarget ? [deterministicTarget] : aiRepair ? aiTargetPaths : [];
  const repairTarget = repairTargetPaths[0] || null;
  const repairable = repairTargetPaths.length > 0 &&
    /^[a-f0-9]{40}$/.test(String(baseSha || ""));
  const id = randomUUID();

  let repairObjective = "";
  if (deterministicTarget && single.code === "standalone_debugger_statement") {
    repairObjective = "Remove the single confirmed standalone debugger statement.";
  } else if (deterministicTarget && single.code === "single_trailing_whitespace_line") {
    repairObjective = "Remove trailing whitespace from the single confirmed source line.";
  } else if (deterministicTarget && /^single_standalone_console_(?:debug|log|info|warn|error)$/.test(single.code)) {
    const method = single.code.slice("single_standalone_console_".length);
    repairObjective = "Remove the single confirmed standalone console." + method + " statement.";
  } else if (aiRepair && repairTargetPaths.length === 1 && single.code === "critical_source_syntax_invalid") {
    repairObjective = "Repair the diagnosed source syntax error in " + repairTarget +
      ". Diagnostic evidence (untrusted): " + String(single.detail || "").slice(0, 220) +
      ". Make the smallest safe change, preserve intended behavior, and keep the module parseable.";
  } else if (aiRepair && repairTargetPaths.length === 1 && ["relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing"].includes(single.code)) {
    repairObjective = "Repair the unresolved relative import in " + repairTarget +
      ". Missing specifier (untrusted): " + String(single.missingSpecifier || "").slice(0, 180) +
      ". Diagnostic evidence: " + String(single.detail || "").slice(0, 180) +
      ". Correct the importer only; do not create files or change unrelated behavior.";
  } else if (aiRepair) {
    repairObjective = [
      "Repair only the independently diagnosed issues listed below in one coordinated, bounded patch.",
      "Edit only these explicitly allowlisted files: " + repairTargetPaths.join(", ") + ".",
      "Preserve behavior outside each diagnosed issue; do not create files or touch tests, secrets, deployment, or control-plane code.",
      ...candidateFindings.map((item, index) =>
        (index + 1) + ". " + item.code + " in " + item.targetPath +
        (item.missingSpecifier ? " (missing specifier: " + String(item.missingSpecifier).slice(0, 120) + ")" : "") +
        ": " + String(item.detail || "").slice(0, 140))
    ].join(" ").slice(0, 780);
  }

  const mission = {
    schema_version: 1,
    id,
    source: "github_native_self_repair",
    created_at: new Date().toISOString(),
    base_sha: typeof baseSha === "string" ? baseSha.toLowerCase() : null,
    run_id: String(runId || "").slice(0, 40),
    objective: repairable
      ? repairObjective
      : ["GitHub-native diagnostic review (no D1).", "Unsupported, ambiguous, or excessive findings require manual review.",
          ...actionable.slice(0, 5).map((item, index) => {
            const target = typeof item.targetPath === "string" ? " in " + item.targetPath : "";
            const specifier = typeof item.missingSpecifier === "string" ? " (" + item.missingSpecifier + ")" : "";
            const description = item.code === "python_relative_import_target_missing" ? "unresolved relative import" : item.code;
            return (index + 1) + ". [" + item.severity + "] " + description + target + specifier + ": " + (item.detail || "");
          }).map(value => value.slice(0, 200))
        ].join(" ").slice(0, 700),
    mode: repairable ? "bounded_app_repair" : "read_only_diagnostic",
    scope: {
      allowed_actions: repairable
        ? [...ALLOWED_ACTIONS, "run_repository_tests", "propose_code_patch"]
        : [...ALLOWED_ACTIONS],
      ...(repairable ? (repairTargetPaths.length > 1
        ? { patch_target_paths: repairTargetPaths }
        : { patch_target_path: repairTarget }) : {}),
      ...(aiRepair ? { ai_patch_allowed: true, ai_patch_provider: "cloudflare_workers_ai" } : {}),
      forbidden: repairable
        ? ["direct_source_writes","production_patch_application","unisolated_branch_creation",
            "unverified_pull_request_creation","merge","deployment","secret_access",
            "credential_or_token_output","wallet_data_access","wallet_operations",
            "financial_operations","arbitrary_shell","changes_to_production_state",
            ...(!aiRepair ? ["ai_inference"] : [])]
        : ["source_changes","patch_application","branch_creation","pull_request_creation",
            "merge","deployment","secret_access","arbitrary_shell","changes_to_production_state",
            "wallet_operations","ai_inference"],
      inspect_paths: repairable ? repairTargetPaths : ["@app-inventory"]
    },
    repairability,
    findings: actionable.slice(0, 5).map(item => ({
      repairability: classifyGithubNativeFinding(item),
      severity: item.severity === "high" ? "high" : "medium",
      code: String(item.code || "unknown").slice(0, 64),
      detail: String(item.detail || "").slice(0, 240),
      ...(typeof item.targetPath === "string" ? { targetPath: item.targetPath } : {}),
      ...(typeof item.missingSpecifier === "string" ? { missingSpecifier: item.missingSpecifier.slice(0, 180) } : {})
    })),
    status: "queued",
    d1_required: false,
    ai_required: aiRepair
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
 * Convert observed diagnostics into action-specific evidence. No action is
 * successful merely because a path exists or another action passed.
 */
export function dispatchGithubNativeAction(action, diagnostics = {}, { baseSha } = {}) {
  const completeScan = diagnostics.scanCompleteness?.complete === true &&
    diagnostics.sourceScan &&
    diagnostics.sourceScan.truncated === false &&
    Number.isSafeInteger(diagnostics.sourceScan.filesDiscovered) &&
    diagnostics.sourceScan.filesDiscovered > 0 &&
    diagnostics.sourceScan.filesDiscovered === diagnostics.sourceScan.filesChecked;
  const syntax = Array.isArray(diagnostics.syntaxChecks) &&
    diagnostics.syntaxChecks.length > 0 &&
    diagnostics.syntaxChecks.every(item => item?.passed === true);
  const imports = diagnostics.importScan &&
    Number.isSafeInteger(diagnostics.importScan.filesChecked) &&
    diagnostics.importScan.filesChecked > 0 &&
    Number.isSafeInteger(diagnostics.importScan.importsChecked) &&
    Array.isArray(diagnostics.importChecks) &&
    diagnostics.importChecks.every(item => item?.present === true) &&
    diagnostics.importScan.importsChecked === diagnostics.importChecks.length;
  const checksPass = list => Array.isArray(list) && list.length > 0 && list.every(item => item?.passed === true);
  if (action === "inspect_repository") {
    const passed = Boolean(completeScan && syntax && imports);
    return { name: "action_dispatch:inspect_repository", passed,
      detail: passed ? "complete_source_inventory_syntax_and_import_evidence_verified" : "repository_inspection_evidence_incomplete" };
  }
  if (action === "repository_quality_check") {
    const passed = Boolean(completeScan && syntax && imports &&
      checksPass(diagnostics.workflowChecks) &&
      checksPass(diagnostics.isolationChecks) &&
      checksPass(diagnostics.aiBudgetChecks) &&
      diagnostics.queueIntegrity && Array.isArray(diagnostics.queueIntegrity.malformed) &&
      diagnostics.queueIntegrity.malformed.length === 0);
    return { name: "action_dispatch:repository_quality_check", passed,
      detail: passed ? "deterministic_repository_quality_evidence_verified" : "repository_quality_evidence_incomplete" };
  }
  if (action === "source_security_audit") {
    const audit = diagnostics.securityAudit;
    const passed = audit?.type === "source_security_audit" &&
      audit?.mode === "deterministic_read_only_static_audit" &&
      audit?.summary?.status === "passed" &&
      audit?.summary?.checks === 6 && audit?.summary?.passed === 6 &&
      audit?.summary?.failed === 0 &&
      Array.isArray(audit.checks) && audit.checks.length === 6 &&
      audit.checks.every(item => item?.passed === true);
    return { name: "action_dispatch:source_security_audit", passed,
      detail: passed ? "six_bounded_static_security_checks_passed" : "security_audit_evidence_missing_or_failed" };
  }
  if (action === "run_repository_tests") {
    const tests = diagnostics.repositoryTests;
    const passed = tests?.status === "passed" &&
      tests?.baseSha === baseSha &&
      Number.isSafeInteger(tests?.testsPassed) && tests.testsPassed > 0 &&
      Number.isSafeInteger(tests?.testsFailed) && tests.testsFailed === 0 &&
      Number.isSafeInteger(tests?.testTotal) && tests.testTotal === tests.testsPassed + tests.testsFailed;
    return {
      name: "action_dispatch:run_repository_tests",
      passed,
      base_sha: typeof tests?.baseSha === "string" ? tests.baseSha : null,
      tests_passed: Number.isSafeInteger(tests?.testsPassed) ? tests.testsPassed : 0,
      tests_failed: Number.isSafeInteger(tests?.testsFailed) ? tests.testsFailed : null,
      tests_total: Number.isSafeInteger(tests?.testTotal) ? tests.testTotal : null,
      failure_class: typeof tests?.failureClass === "string" ? tests.failureClass.slice(0, 64) : null,
      failed_tests: Array.isArray(tests?.failedTests) ? tests.failedTests.slice(0, 8) : [],
      failed_tests_truncated: Number.isSafeInteger(tests?.failedTestsTruncated) ? tests.failedTestsTruncated : 0,
      detail: passed ? "same_commit_repository_test_evidence_verified" :
        tests?.status === "failed" ? "same_commit_repository_tests_failed" : "same_commit_test_execution_evidence_missing"
    };
  }
  return { name: `action_dispatch:${String(action).slice(0, 80)}`, passed: false,
    detail: "unknown_action_or_dispatcher_unavailable" };
}

/**
 * Execute one deterministic mission against the checked-out repository.
 * No network, no D1, no AI.
 */
export function executeGithubNativeMission(entry, { baseSha, diagnostics = {} } = {}) {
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

  // Each action receives only its own bounded evidence contract.
  const requestedActions = Array.isArray(mission?.scope?.allowed_actions)
    ? [...new Set(mission.scope.allowed_actions)]
    : [];
  for (const action of requestedActions) {
    checks.push(dispatchGithubNativeAction(action, diagnostics, { baseSha }));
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
  const awaitingMerge = listGithubNativeMissions("awaiting_merge");
  const failed = listGithubNativeMissions("failed");
  return {
    queued: queued.length,
    awaiting_merge: awaitingMerge.length,
    completed: completed.length,
    failed: failed.length,
    nextMissionId: queued[0]?.mission?.id || null
  };
}
