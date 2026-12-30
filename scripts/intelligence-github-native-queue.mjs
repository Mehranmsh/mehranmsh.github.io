/**
 * GitHub-native mission queue (no Cloudflare D1).
 *
 * Missions and outcomes are plain JSON files under intelligence/github-native/.
 * The Actions runner is the executor; Git is the durable store.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { join, relative, sep } from "node:path";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedUIAIPatchTarget, isAllowedControlPlaneRecoveryTarget, isTestSourcePath, isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";
import { validateRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";
import { isSupportedGithubNativeRootCauseTestPath } from "./intelligence-github-native-root-cause-analysis.mjs";
import { MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE, createGithubNativeTask, enqueueGithubNativeTask } from "./intelligence-github-native-task-queue.mjs";

export const GITHUB_NATIVE_ROOT = "intelligence/github-native";
export const GITHUB_NATIVE_QUEUE_DIR = join(GITHUB_NATIVE_ROOT, "queue");
export const GITHUB_NATIVE_COMPLETED_DIR = join(GITHUB_NATIVE_ROOT, "completed");
export const GITHUB_NATIVE_AWAITING_MERGE_DIR = join(GITHUB_NATIVE_ROOT, "awaiting_merge");
export const GITHUB_NATIVE_FAILED_DIR = join(GITHUB_NATIVE_ROOT, "failed");
export const GITHUB_NATIVE_REVIEW_REQUIRED_DIR = join(GITHUB_NATIVE_ROOT, "review_required");

const OPERATIONAL_FAILURE_CODES = new Set([
  "ai_model_request_failed", "ai_model_output_invalid", "ai_provider_daily_quota",
  "ai_provider_authentication_failed", "ai_provider_rate_limited",
  "ai_budget_reservation_failed", "ai_patch_request_failed",
  "ai_patch_response_invalid", "ai_patch_artifact_verification_failed",
  "repair_branch_integrity_conflict", "repair_pull_request_closed_unmerged",
  "repair_pull_request_unverified", "unclassified_repair_failure",
  "repository_tests_failed", "isolated_test_authoring_failed",
  "isolated_repair_tests_failed", "task_checks_failed", "executor_error", "recent_github_native_mission_failure"
]);
const BLOCKED_REPAIR_CODES = new Set(["queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable", "queue_scan_limit_exceeded", "queue_json_corrupt", "queue_status_mismatch", "failed_mission_inventory_truncated", "failed_mission_inventory_unreadable", "source_scan_limit_exceeded", "repository_scan_incomplete", "repair_isolation_contract_broken", "ai_budget_policy_invalid", "github_native_workflow_invalid", "workflow_yaml_invalid", "wrangler_config_invalid", "high_frequency_worker_cron", "critical_path_missing"]);

/** Explicit repairability gate: unsupported findings never enter an automatic patch lane. */
export function classifyGithubNativeFinding(finding = {}, { baseSha = "", diagnosticVerification = null } = {}) {
  // Preserve the concrete cause carried by recent-mission findings. The outer
  // diagnostic code remains a grouping label, not the underlying failure type.
  const code = String(finding?.failureCode || finding?.code || "unknown");
  const targetPath = typeof finding?.targetPath === "string" ? finding.targetPath : "";
  const allowed = isAllowedPatchPath(targetPath) && !isTestSourcePath(targetPath);
  const verifiedRecoveryTarget = Array.isArray(diagnosticVerification?.targets)
    ? diagnosticVerification.targets.find(item => item?.target_path === targetPath && item?.finding_code === code)
    : null;
  const recoveryEvidenceValid = diagnosticVerification?.status === "confirmed" &&
    diagnosticVerification?.verification_method === "same_sha_source_identity" &&
    diagnosticVerification?.base_sha === String(baseSha || "").toLowerCase() &&
    diagnosticVerification?.target_path === targetPath &&
    diagnosticVerification?.finding_code === code &&
    Array.isArray(diagnosticVerification?.targets) && diagnosticVerification.targets.length === 1 &&
    /^[a-f0-9]{64}$/.test(String(diagnosticVerification?.digest || "")) &&
    /^[a-f0-9]{64}$/.test(String(verifiedRecoveryTarget?.source_sha256 || "")) &&
    ["critical", "high", "medium", "low"].includes(String(finding?.severity || "").toLowerCase());
  if (isAllowedControlPlaneRecoveryTarget(targetPath) && recoveryEvidenceValid) {
    return { code, lane: "control_plane_recovery", automated: true,
      reason: "exact_allowlisted_control_plane_target_with_same_sha_source_identity" };
  }
  if (BLOCKED_REPAIR_CODES.has(code)) return { code, lane: "blocked", automated: false, reason: "integrity_or_infrastructure_recovery_required" };
  // Operational, provider, quota, test and PR failures are not source-code
  // findings. A stale patch_target_path must never turn them into AI repairs.
  if (OPERATIONAL_FAILURE_CODES.has(code) || /^ai_/.test(code) ||
      /^repair_(?:branch|pull_request)_/.test(code)) {
    return { code, lane: "manual_review", automated: false,
      reason: "operational_failure_requires_retry_or_manual_review_not_source_patch" };
  }
  if (["standalone_debugger_statement", "single_trailing_whitespace_line", "single_standalone_console_debug", "single_standalone_console_log", "single_standalone_console_info", "single_standalone_console_warn", "single_standalone_console_error"].includes(code) && allowed) return { code, lane: "deterministic", automated: true, reason: "allowlisted_single_source_cleanup" };
  if (["critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid"].includes(code) && isAllowedAIPatchTarget(targetPath)) return { code, lane: "ai_assisted", automated: true, reason: "bounded_worker_ai_patch_with_cloudflare_quota_gate" };
  if (code === "embedded_html_script_syntax_invalid" && /\.html$/i.test(targetPath) && isAllowedUIAIPatchTarget(targetPath)) return { code, lane: "ai_assisted", automated: true, reason: "verified_embedded_script_syntax_repair_with_quota_gate" };
  if (code === "html_control_accessible_name_missing" && /\.html?$/i.test(targetPath) &&
      isAllowedUIAIPatchTarget(targetPath) &&
      Array.isArray(finding?.controlEvidence) &&
      finding.controlEvidence.some(control =>
        Number.isSafeInteger(control?.controlIndex) && control.controlIndex >= 1 &&
        ["input", "select", "textarea"].includes(control?.tag) &&
        /^[a-f0-9]{64}$/.test(String(control?.sourceSha256 || "")) &&
        (control?.id === null || typeof control?.id === "string"))) {
    return { code, lane: "ai_assisted", automated: true, reason: "exact_control_identity_and_post_patch_semantic_validation_with_quota_gate" };
  }
  if (code === "html_script_target_missing" && allowed && /\.html?$/i.test(targetPath) &&
      finding?.referenceTag === "script" && finding?.referenceAttribute === "src" &&
      Number.isSafeInteger(finding?.referenceIndex) && finding.referenceIndex >= 1 &&
      typeof finding?.referenceSource === "string" &&
      typeof finding?.referencedTargetPath === "string" &&
      /\.(?:mjs|js)$/i.test(finding.referencedTargetPath) &&
      isAllowedAIPatchTarget(finding.referencedTargetPath) &&
      !isTestSourcePath(finding.referencedTargetPath)) {
    return { code, lane: "create_file", automated: true, reason: "confirmed_local_script_reference_create_only" };
  }
  if (code === "css_asset_target_missing" && allowed &&
      /\.(?:css|html?)$/i.test(targetPath) &&
      finding?.referenceKind === "import" &&
      finding?.referenceTag === undefined && finding?.referenceAttribute === undefined &&
      Number.isSafeInteger(finding?.referenceIndex) && finding.referenceIndex >= 1 &&
      typeof finding?.referenceSource === "string" && /\.css$/i.test(finding.referenceSource) &&
      !finding.referenceSource.startsWith("/") && !/[\u0000-\u0020?#%\\]/.test(finding.referenceSource) &&
      typeof finding?.referencedTargetPath === "string" && /\.css$/i.test(finding.referencedTargetPath) &&
      isAllowedPatchPath(finding.referencedTargetPath) && !isTestSourcePath(finding.referencedTargetPath) &&
      (/\.css$/i.test(targetPath)
        ? finding?.inlineStyleIndex == null
        : Number.isSafeInteger(finding?.inlineStyleIndex) && finding.inlineStyleIndex >= 1)) {
    return { code, lane: "create_file", automated: true, reason: "confirmed_local_css_import_create_only" };
  }
  // Unsupported HTML/CSS references and media remain manual-review. CSS auto-create
  // is limited to local @import with owner hash, exact index, and dedicated validation.
  if (["critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid"].includes(code) && allowed) return { code, lane: "manual_review", automated: false, reason: "complex_patch_target_not_approved_for_worker_ai" };
  if (["standalone_debugger_statement", "critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid", "protected_source_syntax_invalid"].includes(code)) return { code, lane: "manual_review", automated: false, reason: "target_missing_or_disallowed" };
  // Unknown, path-scoped findings may use the quota-gated general repair worker.
  // Same-SHA independent confirmation is still mandatory before patch eligibility.
  if (/^[a-z0-9_:-]{1,100}$/.test(code) && code !== "unknown" &&
      isAllowedAIPatchTarget(targetPath) && allowed) {
    return { code, lane: "generic_ai_assisted", automated: true,
      reason: "unknown_finding_requires_same_sha_generic_confirmation_and_quota_gated_worker" };
  }
  return { code, lane: "manual_review", automated: false, reason: "no_approved_repair_rule" };
}

export function summarizeGithubNativeRepairability(findings = [], options = {}) {
  const classified = findings.map(item => classifyGithubNativeFinding(item, options));
  return { total: classified.length, deterministic: classified.filter(x => x.lane === "deterministic").length, ai_assisted: classified.filter(x => x.lane === "ai_assisted").length, generic_ai_assisted: classified.filter(x => x.lane === "generic_ai_assisted").length, control_plane_recovery: classified.filter(x => x.lane === "control_plane_recovery").length, create_file: classified.filter(x => x.lane === "create_file").length, manual_review: classified.filter(x => x.lane === "manual_review").length, blocked: classified.filter(x => x.lane === "blocked").length, findings: classified };
}
const ALLOWED_ACTIONS = Object.freeze([
  "inspect_repository",
  "repository_quality_check",
  "source_security_audit",
  // Repository tests are dispatched only by the isolated repair runner after a real test run.
]);

function ensureDirs() {
  const root = realpathSync(process.cwd());
  for (const dir of [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR, GITHUB_NATIVE_REVIEW_REQUIRED_DIR]) {
    const relativeDir = relative(root, dir);
    if (!relativeDir || relativeDir.startsWith("..") || relativeDir.includes("\\\\")) {
      throw new Error("queue_directory_outside_workspace");
    }
    let current = root;
    for (const segment of relativeDir.split(sep)) {
      if (!segment || segment === "." || segment === "..") throw new Error("queue_directory_not_canonical");
      current = join(current, segment);
      let stat;
      try { stat = lstatSync(current); }
      catch (error) {
        if (error?.code !== "ENOENT") throw error;
        try { mkdirSync(current, { mode: 0o755 }); }
        catch (createError) { if (createError?.code !== "EEXIST") throw createError; }
        stat = lstatSync(current);
      }
      if (stat.isSymbolicLink()) throw new Error("queue_directory_symlink");
      if (!stat.isDirectory()) throw new Error("queue_parent_not_directory");
      const resolved = realpathSync(current);
      if (resolved !== root && !resolved.startsWith(root + sep)) throw new Error("queue_directory_escapes_workspace");
    }
  }
}

function readJson(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("queue_mission_not_regular_file");
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  const temporaryPath = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporaryPath, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, path);
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
}

function scanGithubNativeMissions(status = "queued") {
  ensureDirs();
  const dir =
    status === "completed" ? GITHUB_NATIVE_COMPLETED_DIR :
    status === "awaiting_merge" ? GITHUB_NATIVE_AWAITING_MERGE_DIR :
    status === "failed" ? GITHUB_NATIVE_FAILED_DIR :
    status === "review_required" ? GITHUB_NATIVE_REVIEW_REQUIRED_DIR :
    GITHUB_NATIVE_QUEUE_DIR;
  const entries = [];
  const errors = [];
  for (const name of readdirSync(dir).filter(name => name.endsWith(".json")).sort()) {
    const path = join(dir, name);
    try {
      // A terminal record wins if a process stopped after writing it but before
      // retiring the original queued file. Isolate a bad record to this file.
      if (status === "queued") {
        let terminal = false;
        for (const terminalDir of [GITHUB_NATIVE_AWAITING_MERGE_DIR,
          GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR, GITHUB_NATIVE_REVIEW_REQUIRED_DIR]) {
          try {
            const stat = lstatSync(join(terminalDir, name));
            if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("queue_terminal_not_regular_file");
            terminal = true;
            break;
          } catch (error) {
            if (error?.code !== "ENOENT") throw error;
          }
        }
        if (terminal) continue;
      }
      const mission = readJson(path);
      if (!mission || typeof mission !== "object" || Array.isArray(mission) ||
          typeof mission.id !== "string" || !mission.id) {
        throw new Error("queue_mission_schema_invalid");
      }
      entries.push({ path, name, mission });
    } catch (error) {
      errors.push({ status, name, reason: String(error?.message || error).slice(0, 160) });
    }
  }
  return { entries, errors };
}

export function listGithubNativeMissions(status = "queued") {
  return scanGithubNativeMissions(status).entries;
}

export function inspectGithubNativeQueueIntegrity() {
  const scans = ["queued", "awaiting_merge", "completed", "failed", "review_required"]
    .map(status => scanGithubNativeMissions(status));
  return {
    checked: scans.reduce((total, scan) => total + scan.entries.length + scan.errors.length, 0),
    valid: scans.reduce((total, scan) => total + scan.entries.length, 0),
    errors: scans.flatMap(scan => scan.errors)
  };
}

export function buildGithubNativeSelfRepairMission({ baseSha, findings = [], runId = "", diagnosticVerification = null } = {}) {
  const actionable = findings.filter(item => ["critical", "high", "medium", "low"].includes(String(item?.severity || "").toLowerCase()));
  if (!actionable.length) return { skipped: true, reason: "no_actionable_findings" };

  const classificationOptions = { baseSha, diagnosticVerification };
  const effectiveFindingCode = item => typeof item?.failureCode === "string" ? item.failureCode : item?.code;
  const repairability = summarizeGithubNativeRepairability(actionable, classificationOptions);
  const single = actionable.length === 1 ? actionable[0] : null;
  const verifiedGenericTargets = Array.isArray(diagnosticVerification?.targets)
    ? diagnosticVerification.targets : [];
  const genericBatchCode = diagnosticVerification?.finding_code;
  const genericBatchFindings = diagnosticVerification?.status === "confirmed" &&
    diagnosticVerification?.verification_method === "same_sha_source_identity" &&
    verifiedGenericTargets.length >= 2 && verifiedGenericTargets.length <= MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE &&
    verifiedGenericTargets.every(target => target?.finding_code === genericBatchCode &&
      typeof target?.target_path === "string")
    ? verifiedGenericTargets.map(target => actionable.find(item =>
        effectiveFindingCode(item) === genericBatchCode && item.targetPath === target.target_path &&
        classifyGithubNativeFinding(item, classificationOptions).lane === "generic_ai_assisted"))
    : [];
  const genericBatchValid = genericBatchFindings.length === verifiedGenericTargets.length &&
    genericBatchFindings.every(Boolean) &&
    new Set(genericBatchFindings.map(item => item.targetPath)).size === genericBatchFindings.length;
  const selectedGenericBatch = genericBatchValid ? genericBatchFindings : [];
  const ruleByCode = {
    standalone_debugger_statement: "remove-standalone-debugger-v1",
    single_trailing_whitespace_line: "trim-single-line-trailing-whitespace-v1",
    single_standalone_console_debug: "remove-standalone-console-debug-v1",
    single_standalone_console_log: "remove-standalone-console-log-v1",
    single_standalone_console_info: "remove-standalone-console-info-v1",
    single_standalone_console_warn: "remove-standalone-console-warn-v1",
    single_standalone_console_error: "remove-standalone-console-error-v1"
  };
  const batchCode = actionable.length >= 2 && actionable.length <= 240 &&
    actionable.every(item => effectiveFindingCode(item) === effectiveFindingCode(actionable[0])) &&
    new Set(actionable.map(item => item.targetPath)).size === actionable.length &&
    actionable.every(item => classifyGithubNativeFinding(item).lane === "deterministic" &&
      typeof item.targetPath === "string") ? effectiveFindingCode(actionable[0]) : null;
  const batchRuleId = batchCode ? ruleByCode[batchCode] : null;
  // One tick must still make progress when the diagnostic scan finds many
  // unrelated issues. Prefer deterministic work (zero AI quota), then select
  // exactly one allowlisted AI-assisted finding. Homogeneous deterministic
  // batches retain their existing all-or-nothing path.
  const selected = batchRuleId ? null : (selectedGenericBatch[0] || single ||
    actionable.find(item => classifyGithubNativeFinding(item, classificationOptions).lane === "deterministic") ||
    actionable.find(item => classifyGithubNativeFinding(item, classificationOptions).lane === "ai_assisted") ||
    actionable.find(item => classifyGithubNativeFinding(item, classificationOptions).lane === "generic_ai_assisted") ||
    actionable.find(item => classifyGithubNativeFinding(item, classificationOptions).lane === "control_plane_recovery") ||
    actionable.find(item => classifyGithubNativeFinding(item, classificationOptions).lane === "create_file") || null);
  const selectedCode = effectiveFindingCode(selected);
  const classification = selected ? classifyGithubNativeFinding(selected, classificationOptions) : null;
  const deterministicTarget = classification?.lane === "deterministic" ? selected.targetPath : null;
  const aiTargetAllowed = classification?.lane === "control_plane_recovery"
    ? isAllowedControlPlaneRecoveryTarget(selected?.targetPath)
    : ["ai_assisted", "generic_ai_assisted"].includes(classification?.lane) && (isAllowedAIPatchTarget(selected?.targetPath) ||
    (["embedded_html_script_syntax_invalid", "html_control_accessible_name_missing"].includes(selectedCode) &&
      /\.html?$/i.test(String(selected?.targetPath || "")) && isAllowedUIAIPatchTarget(selected?.targetPath)));
  const aiTarget = aiTargetAllowed ? selected.targetPath : null;
  const createFileEvidenceValid = classification?.lane === "create_file" &&
    diagnosticVerification?.status === "confirmed" &&
    diagnosticVerification?.base_sha === String(baseSha || "").toLowerCase() &&
    /^[a-f0-9]{64}$/.test(String(diagnosticVerification?.digest || "")) &&
    diagnosticVerification?.finding_code === selectedCode &&
    diagnosticVerification?.target_path === selected?.targetPath &&
    diagnosticVerification?.referenced_target_path === selected?.referencedTargetPath &&
    diagnosticVerification?.reference_source === selected?.referenceSource &&
    diagnosticVerification?.reference_index === selected?.referenceIndex &&
    /^[a-f0-9]{64}$/.test(String(diagnosticVerification?.owner_sha256 || "")) &&
    (selectedCode === "html_script_target_missing"
      ? diagnosticVerification?.reference_tag === "script" &&
        diagnosticVerification?.reference_attribute === "src" &&
        diagnosticVerification?.reference_kind === undefined
      : selectedCode === "css_asset_target_missing" &&
        diagnosticVerification?.reference_kind === "import" &&
        selected?.referenceKind === "import" &&
        diagnosticVerification?.inline_style_index === (selected?.inlineStyleIndex || undefined) &&
        /\.css$/i.test(String(selected?.referencedTargetPath || "")));
  const createFileTarget = createFileEvidenceValid ? selected.referencedTargetPath : null;
  const repairTargetPaths = batchRuleId ? actionable.map(item => item.targetPath).sort() :
    (selectedGenericBatch.length > 1 ? selectedGenericBatch.map(item => item.targetPath).sort() :
      (deterministicTarget ? [deterministicTarget] : (aiTarget ? [aiTarget] : (createFileTarget ? [createFileTarget] : []))));
  const repairTarget = repairTargetPaths[0] || null;
  const repairable = repairTargetPaths.length > 0 &&
    /^[a-f0-9]{40}$/.test(String(baseSha || ""));
  const aiRequired = Boolean(aiTarget || createFileTarget);
  const id = randomUUID();

  let repairObjective = "";
  if (createFileTarget) {
    repairObjective = selectedCode === "css_asset_target_missing"
      ? ("Create the missing local CSS stylesheet " + createFileTarget +
        " referenced by " + selected.targetPath + " through the exact local @import at reference index " +
        selected.referenceIndex + (selected.inlineStyleIndex ? " in inline style block " + selected.inlineStyleIndex : "") +
        ". Preserve the owner file unchanged. Add real CSS rules, not a placeholder; do not add url(), remote imports, or binary assets.").slice(0, 780)
      : ("Create the missing local JavaScript entry file " + createFileTarget +
        " referenced by " + selected.targetPath + " using the exact script src " +
        selected.referenceSource + " at script tag index " + selected.referenceIndex +
        ". Preserve the owner HTML unchanged and implement the required entry point; do not create a placeholder.").slice(0, 780);
  } else if (aiTarget) {
    const specifier = String(selected.missingSpecifier || "").replace(/[^a-zA-Z0-9._/@+-]/g, "").slice(0, 120);
    if (selectedGenericBatch.length > 1) {
      repairObjective = ("Investigate and repair the same independently confirmed finding " +
        selectedCode + " across these exact source files: " + repairTargetPaths.join(", ") +
        ". Preserve unrelated behavior in every file, make the smallest safe change per file, and add or update focused regression tests.").slice(0, 780);
    } else if (classification?.lane === "generic_ai_assisted" || classification?.lane === "control_plane_recovery") {
      repairObjective = ("Investigate and repair the independently confirmed repository finding " +
        selectedCode + " in " + aiTarget + ". Root cause evidence: " +
        String(selected.detail || selected.evidenceSummary || "See verified diagnostic evidence.") +
        ". Make the smallest correct change, preserve unrelated behavior, and add or update a focused regression test.").slice(0, 780);
    } else if (selectedCode === "html_control_accessible_name_missing") {
      const control = Array.isArray(selected.controlEvidence)
        ? selected.controlEvidence.find(item => item?.controlIndex === diagnosticVerification?.control_index)
        : null;
      repairObjective = ("Repair exactly the diagnosed HTML form control in " + aiTarget +
        ": control index " + String(diagnosticVerification?.control_index) +
        ", tag " + String(diagnosticVerification?.control_tag) +
        ", id " + String(control?.id ?? "(no id)") +
        ", type " + String(control?.type ?? "(unspecified)") +
        ", name " + String(control?.name ?? "(unspecified)") +
        ", placeholder " + String(control?.placeholder ?? "(unspecified)") +
        ". Preserve the control's identity and behavior. Add a meaningful accessible name using an appropriate label, aria-label, or aria-labelledby. Do not alter unrelated controls or page content. Original control opening-tag SHA-256: " +
        String(diagnosticVerification?.control_source_sha256 || "")).slice(0, 780);
    } else {
      repairObjective = ("Repair the confirmed " + selectedCode + " finding in " + aiTarget +
        (selectedCode === "embedded_html_script_syntax_invalid"
          ? ". Edit only inline script number " + String(selected.inlineScriptIndex) +
            "; preserve its " + (selected.scriptModule === true ? "JavaScript module" : "classic JavaScript") +
            " type and all surrounding HTML and other scripts. Original inline-script SHA-256: " +
            String(selected.inlineScriptSha256 || "")
          : (specifier ? ". Missing import: " + specifier : ""))).slice(0, 780);
    }
  } else if (deterministicTarget && selectedCode === "standalone_debugger_statement") {
    repairObjective = "Remove the single confirmed standalone debugger statement.";
  } else if (deterministicTarget && selectedCode === "single_trailing_whitespace_line") {
    repairObjective = "Remove trailing whitespace from the single confirmed source line.";
  } else if (batchRuleId) {
    repairObjective = "Apply the same confirmed deterministic cleanup to " + repairTargetPaths.length + " source files.";
  } else if (deterministicTarget && /^single_standalone_console_(?:debug|log|info|warn|error)$/.test(selectedCode)) {
    const method = selectedCode.slice("single_standalone_console_".length);
    repairObjective = "Remove the single confirmed standalone console." + method + " statement.";
  }

  const forbidden = [
    "direct_source_writes","production_patch_application","unisolated_branch_creation",
    "unverified_pull_request_creation","merge","deployment","secret_access",
    "credential_or_token_output","wallet_data_access","wallet_operations",
    "financial_operations","arbitrary_shell","changes_to_production_state"
  ];
  if (!aiRequired) forbidden.push("ai_inference");

  // Keep the selected repair finding inside the bounded mission evidence even
  // when earlier, non-repairable findings precede it in the diagnostic list.
  const missionFindingItems = selectedGenericBatch.length > 1
    ? [...selectedGenericBatch, ...actionable.filter(item => !selectedGenericBatch.includes(item)).slice(0, 4)]
    : selected
      ? [selected, ...actionable.filter(item => item !== selected).slice(0, 4)]
      : actionable.slice(0, batchRuleId ? 240 : 5);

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
      ...(repairable ? {
        ...(classification?.lane === "control_plane_recovery" ? { patch_lane: "control_plane_recovery" } : {}),
        ...(repairTargetPaths.length > 1
        ? { patch_target_paths: repairTargetPaths, ...(batchRuleId ? { deterministic_rule_id: batchRuleId } : {}) }
        : {
            patch_target_path: repairTarget,
            ...(deterministicTarget && ruleByCode[selectedCode]
              ? { deterministic_rule_id: ruleByCode[selectedCode] } : {})
          })
      } : {}),
      ...(createFileTarget ? {
        operation: "create_file",
        create_file_evidence: {
          owner_path: selected.targetPath,
          owner_sha256: diagnosticVerification.owner_sha256,
          reference_source: selected.referenceSource,
          reference_tag: selectedCode === "css_asset_target_missing" ? "css" : "script",
          reference_attribute: selectedCode === "css_asset_target_missing" ? "import" : "src",
          reference_index: selected.referenceIndex,
          ...(selectedCode === "css_asset_target_missing" ? {
            reference_kind: "import",
            ...(Number.isSafeInteger(selected.inlineStyleIndex) ? { inline_style_index: selected.inlineStyleIndex } : {})
          } : {})
        }
      } : {}),
      ...(aiRequired ? { ai_patch_allowed: true } : {}),
      forbidden: repairable
        ? forbidden
        : ["source_changes","patch_application","branch_creation","pull_request_creation",
            "merge","deployment","secret_access","arbitrary_shell","changes_to_production_state",
            "wallet_operations","ai_inference"],
      inspect_paths: repairable ? (createFileTarget ? [selected.targetPath, ...repairTargetPaths] : repairTargetPaths) : ["@app-inventory"]
    },
    repairability,
    ...(diagnosticVerification && typeof diagnosticVerification === "object" ? {
      diagnostic_verification: {
        status: diagnosticVerification.status,
        base_sha: diagnosticVerification.base_sha,
        target_path: diagnosticVerification.target_path,
        finding_code: diagnosticVerification.finding_code,
        verification_method: diagnosticVerification.verification_method,
        digest: diagnosticVerification.digest,
        ...(typeof diagnosticVerification.referenced_target_path === "string" ? { referenced_target_path: diagnosticVerification.referenced_target_path } : {}),
        ...(typeof diagnosticVerification.reference_source === "string" ? { reference_source: diagnosticVerification.reference_source } : {}),
        ...(diagnosticVerification.reference_kind === "import" || diagnosticVerification.reference_kind === "url" ? { reference_kind: diagnosticVerification.reference_kind } : {}),
        ...(typeof diagnosticVerification.reference_tag === "string" ? { reference_tag: diagnosticVerification.reference_tag } : {}),
        ...(typeof diagnosticVerification.reference_attribute === "string" ? { reference_attribute: diagnosticVerification.reference_attribute } : {}),
        ...(Number.isSafeInteger(diagnosticVerification.reference_index) ? { reference_index: diagnosticVerification.reference_index } : {}),
        ...(Number.isSafeInteger(diagnosticVerification.inline_style_index) ? { inline_style_index: diagnosticVerification.inline_style_index } : {}),
        ...(typeof diagnosticVerification.owner_sha256 === "string" ? { owner_sha256: diagnosticVerification.owner_sha256 } : {}),
        ...(Number.isSafeInteger(diagnosticVerification.control_index) ? { control_index: diagnosticVerification.control_index } : {}),
        ...(typeof diagnosticVerification.control_tag === "string" ? { control_tag: diagnosticVerification.control_tag } : {}),
        ...(typeof diagnosticVerification.control_id === "string" ? { control_id: diagnosticVerification.control_id } : {}),
        ...(typeof diagnosticVerification.control_source_sha256 === "string" ? { control_source_sha256: diagnosticVerification.control_source_sha256 } : {}),
        ...(typeof diagnosticVerification.control_type === "string" ? { control_type: diagnosticVerification.control_type } : {}),
        ...(typeof diagnosticVerification.control_name === "string" ? { control_name: diagnosticVerification.control_name } : {}),
        ...(typeof diagnosticVerification.control_placeholder === "string" ? { control_placeholder: diagnosticVerification.control_placeholder } : {}),
        ...(Number.isSafeInteger(diagnosticVerification.inline_script_index) ? { inline_script_index: diagnosticVerification.inline_script_index } : {}),
        ...(typeof diagnosticVerification.inline_script_sha256 === "string" ? { inline_script_sha256: diagnosticVerification.inline_script_sha256 } : {}),
        ...(typeof diagnosticVerification.script_module === "boolean" ? { script_module: diagnosticVerification.script_module } : {}),
        ...(Array.isArray(diagnosticVerification.targets) ? {
          // Keep immutable evidence in the same canonical order as
          // scope.patch_target_paths; the repair runner validates by index.
          targets: [...diagnosticVerification.targets]
            .sort((left, right) => {
              const leftPath = String(left?.target_path || "");
              const rightPath = String(right?.target_path || "");
              return leftPath < rightPath ? -1 : (leftPath > rightPath ? 1 : 0);
            })
            .map(target => ({
              target_path: target.target_path,
              finding_code: target.finding_code,
              rule_id: target.rule_id,
              source_sha256: target.source_sha256
            }))
        } : {})
      }
    } : {}),
    findings: missionFindingItems.map(item => ({
      repairability: classifyGithubNativeFinding(item, classificationOptions),
      severity: ["high", "critical"].includes(String(item.severity || "").toLowerCase()) ? "high" : "medium",
      code: String(item.code || "unknown").slice(0, 64),
      ...(typeof item.failureCode === "string" && /^[a-z0-9_]{1,80}$/.test(item.failureCode)
        ? { failureCode: item.failureCode } : {}),
      detail: String(item.detail || "").slice(0, 240),
      ...(typeof item.targetPath === "string" ? { targetPath: item.targetPath } : {}),
      ...(typeof item.missingSpecifier === "string" ? { missingSpecifier: item.missingSpecifier.slice(0, 180) } : {}),
      ...(typeof item.referencedTargetPath === "string" ? { referencedTargetPath: item.referencedTargetPath.slice(0, 240) } : {}),
      ...(typeof item.referenceSource === "string" ? { referenceSource: item.referenceSource.slice(0, 240) } : {}),
      ...(item.referenceKind === "import" || item.referenceKind === "url" ? { referenceKind: item.referenceKind } : {}),
      ...(typeof item.referenceTag === "string" ? { referenceTag: item.referenceTag.slice(0, 32) } : {}),
      ...(typeof item.referenceAttribute === "string" ? { referenceAttribute: item.referenceAttribute.slice(0, 32) } : {}),
      ...(Number.isSafeInteger(item.referenceIndex) && item.referenceIndex >= 0 ? { referenceIndex: item.referenceIndex } : {}),
      ...(Number.isSafeInteger(item.inlineStyleIndex) && item.inlineStyleIndex >= 0 ? { inlineStyleIndex: item.inlineStyleIndex } : {}),
      ...(Array.isArray(item.controlEvidence) ? {
        controlEvidence: item.controlEvidence.slice(0, 40).map(control => ({
          controlIndex: control.controlIndex, tag: control.tag,
          ...(control.id === null || typeof control.id === "string" ? { id: control.id } : {}),
          ...(typeof control.type === "string" ? { type: control.type } : {}),
          ...(typeof control.name === "string" ? { name: control.name } : {}),
          ...(typeof control.placeholder === "string" ? { placeholder: control.placeholder } : {}),
          sourceSha256: control.sourceSha256
        }))
      } : {})
    })),
    status: "queued",
    d1_required: false,
    ai_required: aiRequired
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

/**
 * Enqueue one full repository test run per immutable main SHA.
 * Terminal records are retained so unchanged commits do not repeatedly
 * consume runner time; a new commit receives a new test mission.
 */
export function enqueueRepositoryTestMission({ baseSha } = {}) {
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    throw new TypeError("invalid_repository_test_base_sha");
  }
  const id = "repository-tests-" + baseSha;
  for (const status of ["queued", "completed", "failed", "awaiting_merge"]) {
    const existing = listGithubNativeMissions(status).find(entry =>
      entry.mission?.id === id &&
      entry.mission?.source === "github_native_repository_test_suite" &&
      entry.mission?.base_sha === baseSha
    );
    if (existing) return { created: false, status, missionId: id };
  }
  const mission = {
    id,
    source: "github_native_repository_test_suite",
    mode: "read_only_diagnostic",
    objective: "Run the complete allowlisted Node.js and first-party Python repository test suites against this exact commit and persist bounded failure evidence.",
    base_sha: baseSha,
    created_at: new Date().toISOString(),
    scope: {
      allowed_actions: ["run_repository_tests"],
      inspect_paths: ["@app-inventory"],
      forbidden: ["source_changes", "patch_application", "branch_creation", "pull_request_creation", "merge", "deployment", "secret_access", "arbitrary_shell", "ai_inference"]
    },
    d1_required: false,
    ai_required: false
  };
  const queued = enqueueGithubNativeMission(mission);
  return { created: true, status: "queued", missionId: id, path: queued.path };
}

/**
 * Persist a root-cause candidate as a non-executable human-review record.
 * The record is idempotent for the same immutable analysis request and never
 * grants patch authority.
 */
export function persistGithubNativeRootCauseReview({
  baseSha, requestId, failureCode, testTargetPath, analysis, failureEvidence,
  observedAt = new Date().toISOString()
} = {}) {
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    throw new TypeError("invalid_root_cause_review_base_sha");
  }
  if (!/^[a-f0-9]{64}$/.test(String(requestId || ""))) {
    throw new TypeError("invalid_root_cause_review_request_id");
  }
  if (!["repository_tests_failed", "isolated_repair_tests_failed"].includes(failureCode)) {
    throw new TypeError("invalid_root_cause_review_failure_code");
  }
  if (typeof testTargetPath !== "string" ||
      !isSupportedGithubNativeRootCauseTestPath(testTargetPath)) {
    throw new TypeError("invalid_root_cause_review_test_target");
  }
  if (!validateRootCauseFailureEvidence(failureEvidence)) throw new TypeError("invalid_root_cause_review_failure_evidence");
  if (!Number.isFinite(Date.parse(observedAt)) || !analysis || typeof analysis !== "object" ||
      Array.isArray(analysis) ||
      !["source_defect", "test_defect", "environmental", "inconclusive"].includes(analysis.classification) ||
      typeof analysis.confidence !== "number" || analysis.confidence < 0 || analysis.confidence > 1 ||
      typeof analysis.summary !== "string" || analysis.summary.length < 12 || analysis.summary.length > 600 ||
      !Array.isArray(analysis.causalChain) || analysis.causalChain.length < 1 || analysis.causalChain.length > 16 ||
      !analysis.causalChain.every(item => typeof item === "string" && item.length >= 8 && item.length <= 300) ||
      !Array.isArray(analysis.candidateTargets) || analysis.candidateTargets.length > 40 ||
      !Array.isArray(analysis.missingEvidence) || analysis.missingEvidence.length > 16 ||
      !analysis.missingEvidence.every(item => typeof item === "string" && item.length >= 4 && item.length <= 240) ||
      !["separate_source_verification_required", "manual_review", "no_repair"].includes(analysis.repairDisposition)) {
    throw new TypeError("invalid_root_cause_review_analysis");
  }
  const seenTargets = new Set();
  const candidates = analysis.candidateTargets.map(target => {
    if (!target || typeof target !== "object" || Array.isArray(target) ||
        typeof target.path !== "string" || target.path === testTargetPath ||
        !isAllowedInspectionPath(target.path) ||
        !/^[a-f0-9]{64}$/.test(String(target.sourceSha256 || "")) ||
        typeof target.rationale !== "string" || target.rationale.length < 8 || target.rationale.length > 300 ||
        !Array.isArray(target.evidenceLines) || target.evidenceLines.length > 20 ||
        !target.evidenceLines.every(line => Number.isSafeInteger(line) && line >= 1) ||
        seenTargets.has(target.path)) {
      throw new TypeError("invalid_root_cause_review_candidate");
    }
    seenTargets.add(target.path);
    return {
      path: target.path, source_sha256: target.sourceSha256,
      rationale: target.rationale, evidence_lines: [...target.evidenceLines]
    };
  });
  const id = "root-cause-" + createHash("sha256")
    .update(baseSha + "\n" + requestId).digest("hex").slice(0, 40);
  for (const status of ["queued", "awaiting_merge", "completed", "failed", "review_required"]) {
    const existing = listGithubNativeMissions(status).find(entry => entry.mission?.id === id);
    if (existing) return {
      created: false, status: existing.mission?.status || status, missionId: id,
      path: existing.path,
      ...(Array.isArray(existing.mission?.verification_tasks) ? {
      verificationTasks: existing.mission.verification_tasks,
      verificationTask: (() => {
        const item = existing.mission.verification_tasks.find(candidate => ["queued", "leased"].includes(candidate.status)) ||
          existing.mission.verification_tasks[0];
        return item ? { id: item.task_id, status: item.status,
          requires_ai: false, requires_d1: false, action_type: item.action_type } : null;
      })()
    } : existing.mission?.verification_task_id &&
          ["queued", "leased"].includes(existing.mission.verification_task_enqueue_status) ? {
      verificationTask: {
        id: existing.mission.verification_task_id,
        status: existing.mission.verification_task_enqueue_status,
        requires_ai: false, requires_d1: false,
        action_type: "verify_root_cause_candidate"
      }
    } : {})
    };
  }
  ensureDirs();
  const record = {
    schema_version: 1, id, status: "review_required",
    source: "github_native_root_cause_analysis",
    mode: "manual_review",
    base_sha: baseSha, request_id: requestId,
    failure_code: failureCode, test_target_path: testTargetPath,
    failure_evidence: failureEvidence,
    observed_at: observedAt,
    analysis: {
      classification: analysis.classification, confidence: analysis.confidence,
      summary: analysis.summary, causal_chain: [...analysis.causalChain],
      candidate_targets: candidates, missing_evidence: [...analysis.missingEvidence],
      repair_disposition: analysis.repairDisposition
    },
    patch_authorized: false,
    scope: {
      allowed_actions: [],
      forbidden: ["source_changes", "patch_application", "branch_creation",
        "pull_request_creation", "merge", "deployment", "secret_access",
        "arbitrary_shell", "ai_inference"]
    },
    d1_required: false, ai_required: false
  };
  let verificationTask = null;
  const verificationTasks = [];
  const automaticCandidates = analysis.classification === "source_defect" &&
    analysis.confidence >= 0.8 &&
    analysis.repairDisposition === "separate_source_verification_required"
    ? candidates.filter(candidate => /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/i.test(candidate.path) &&
        candidate.evidence_lines.length > 0)
    : [];
  for (const automaticCandidate of automaticCandidates) {
    const taskDigest = createHash("sha256").update(
      baseSha + "\n" + requestId + "\n" + automaticCandidate.path
    ).digest("hex");
    const task = createGithubNativeTask({
      id: "root-cause-verify-" + taskDigest.slice(0, 40),
      idempotency_key: "root-cause-verification-auto:" + taskDigest,
      title: "Automatically verify high-confidence root-cause candidate",
      objective: "Verify exact source hash and evidence lines, rerun the original failing test, and compare the reproduced failure signature. This task is read-only and cannot authorize a patch.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: id,
        candidatePath: automaticCandidate.path,
        sourceSha256: automaticCandidate.source_sha256,
        evidenceLines: [...automaticCandidate.evidence_lines],
        testTargetPath,
        failureCode,
        baselineFailureEvidence: failureEvidence
      },
      base_sha: baseSha,
      max_attempts: 1
    });
    let queued = null;
    let enqueueError = null;
    try { queued = enqueueGithubNativeTask(task); }
    catch (error) {
      enqueueError = String(error?.message || error).slice(0, 160);
    }
    const taskStatus = queued?.status || "enqueue_failed";
    const taskIsPending = ["queued", "leased"].includes(taskStatus);
    verificationTasks.push({
      candidate_path: automaticCandidate.path,
      task_id: task.id,
      status: taskStatus,
      ...(enqueueError ? { reason: enqueueError } : {}),
      requires_ai: false, requires_d1: false,
      action_type: task.action_type
    });
    if (!verificationTask && taskIsPending) {
      verificationTask = { id: task.id, status: taskStatus,
        requires_ai: false, requires_d1: false, action_type: task.action_type };
    }
  }
  if (verificationTasks.length) {
    const pending = verificationTasks.filter(item => ["queued", "leased"].includes(item.status));
    record.status = pending.length ? "automatic_verification_pending" : "review_required";
    record.mode = pending.length ? "automatic_read_only_verification" : "manual_review";
    record.automatic_candidate_paths = verificationTasks.map(item => item.candidate_path);
    record.verification_tasks = verificationTasks;
    // Keep the first task fields for older readers; new consumers use the
    // candidate-scoped verification_tasks collection.
    record.automatic_candidate_path = verificationTasks[0].candidate_path;
    record.verification_task_id = verificationTasks[0].task_id;
    record.verification_task_enqueue_status = verificationTasks[0].status;
    record.automatic_verification = {
      policy: "high_confidence_source_defect_v1",
      confidence: analysis.confidence,
      candidates: verificationTasks.map(item => ({ ...item })),
      status: pending.length ? "queued" : "enqueue_failed",
      enqueued_at: observedAt
    };
  }
  const path = join(GITHUB_NATIVE_REVIEW_REQUIRED_DIR, id + ".json");
  writeJson(path, record);
  return {
    created: true, status: record.status, missionId: id, path,
    ...(verificationTasks.length ? { verificationTasks } : {}),
    ...(verificationTask ? { verificationTask } : {})
  };
}

export function claimNextGithubNativeMission() {
  const queued = listGithubNativeMissions("queued");
  // A full same-SHA repository test run is the first diagnostic mission.
  const repositoryTest = queued.find(entry =>
    entry.mission?.source === "github_native_repository_test_suite");
  if (repositoryTest) return repositoryTest;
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
      failure_details: Array.isArray(tests?.failureDetails) ? tests.failureDetails.slice(0, 8) : [],
      python_test_file_count: Number.isSafeInteger(tests?.pythonTestFileCount) ? tests.pythonTestFileCount : 0,
      python_test_files: Array.isArray(tests?.pythonTestFiles) ? tests.pythonTestFiles.slice(0, 100) : [],
      python_test_total: Number.isSafeInteger(tests?.pythonTestTotal) ? tests.pythonTestTotal : 0,
      python_tests_passed: Number.isSafeInteger(tests?.pythonTestsPassed) ? tests.pythonTestsPassed : 0,
      python_tests_failed: Number.isSafeInteger(tests?.pythonTestsFailed) ? tests.pythonTestsFailed : 0,
      python_test_roots_checked: Array.isArray(tests?.pythonTestRootsChecked) ? tests.pythonTestRootsChecked : [],
      python_test_suites: Array.isArray(tests?.pythonTestSuites) ? tests.pythonTestSuites.slice(0, 3) : [],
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
  const queuedScan = scanGithubNativeMissions("queued");
  const completedScan = scanGithubNativeMissions("completed");
  const awaitingMergeScan = scanGithubNativeMissions("awaiting_merge");
  const failedScan = scanGithubNativeMissions("failed");
  const reviewRequiredScan = scanGithubNativeMissions("review_required");
  const queued = queuedScan.entries;
  const integrityErrors = [
    ...queuedScan.errors, ...completedScan.errors,
    ...awaitingMergeScan.errors, ...failedScan.errors, ...reviewRequiredScan.errors
  ];
  return {
    queued: queued.length,
    awaiting_merge: awaitingMergeScan.entries.length,
    completed: completedScan.entries.length,
    failed: failedScan.entries.length,
    review_required: reviewRequiredScan.entries.length,
    nextMissionId: queued[0]?.mission?.id || null,
    ...(integrityErrors.length ? { integrity_errors: integrityErrors } : {})
  };
}
