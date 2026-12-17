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
  renameSync,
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

const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const BLOCKED_REPAIR_CODES = new Set(["queue_directory_unreadable", "queue_read_failed", "queue_mission_unreadable", "queue_scan_limit_exceeded", "queue_json_corrupt", "queue_status_mismatch", "failed_mission_inventory_truncated", "failed_mission_inventory_unreadable", "source_scan_limit_exceeded", "repository_scan_incomplete", "repair_isolation_contract_broken", "ai_budget_policy_invalid", "github_native_workflow_invalid", "workflow_yaml_invalid", "wrangler_config_invalid", "high_frequency_worker_cron", "critical_path_missing"]);

/** Explicit repairability gate: unsupported findings never enter an automatic patch lane. */
export function classifyGithubNativeFinding(finding = {}) {
  // Preserve the concrete cause carried by recent-mission findings. The outer
  // diagnostic code remains a grouping label, not the underlying failure type.
  const code = String(finding?.failureCode || finding?.code || "unknown");
  const targetPath = typeof finding?.targetPath === "string" ? finding.targetPath : "";
  const allowed = isAllowedPatchPath(targetPath) && !isTestSourcePath(targetPath);
  if (BLOCKED_REPAIR_CODES.has(code)) return { code, lane: "blocked", automated: false, reason: "integrity_or_infrastructure_recovery_required" };
  if (["standalone_debugger_statement", "single_trailing_whitespace_line", "single_standalone_console_debug", "single_standalone_console_log", "single_standalone_console_info", "single_standalone_console_warn", "single_standalone_console_error"].includes(code) && allowed) return { code, lane: "deterministic", automated: true, reason: "allowlisted_single_source_cleanup" };
  if (["critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid"].includes(code) && isAllowedAIPatchTarget(targetPath)) return { code, lane: "ai_assisted", automated: true, reason: "bounded_worker_ai_patch_with_cloudflare_quota_gate" };
  if (["critical_source_syntax_invalid", "relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing", "repository_json_invalid"].includes(code) && allowed) return { code, lane: "manual_review", automated: false, reason: "complex_patch_target_not_approved_for_worker_ai" };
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
  const directories = [GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR];
  for (const dir of directories) mkdirSync(dir, { recursive: true });
  // Atomic writers can be killed after creating a sibling temp file but before
  // rename. Preserve those bytes as quarantined evidence instead of allowing
  // an unexpected *.tmp path to break durable-state persistence.
  for (const dir of directories) {
    for (const name of readdirSync(dir)) {
      const match = name.match(/^(\.?(\d{14}_[A-Za-z0-9][A-Za-z0-9._:-]{0,7}\.json))\.(?:[0-9a-f-]{36}|\d+\.\d+)\.tmp$/);
      if (!match) continue;
      const source = join(dir, name);
      // Drop the leading dot used by repair-runner's atomic transition temp
      // name. GitHub Actions pathspecs do not include hidden files by default.
      const destination = join(dir, match[2] + ".corrupt.tmp." + randomUUID());
      try { renameSync(source, destination); } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }
}

function quarantineCorruptMissionJson(path, raw, reason) {
  const marker = path + ".corrupt";
  const evidence = {
    schema_version: 1, kind: "corrupt_mission_json", original_path: path,
    quarantined_at: new Date().toISOString(),
    parse_error: String(reason || "invalid_json").slice(0, 240),
    original_bytes: Buffer.byteLength(raw),
    original_content_truncated: Buffer.byteLength(raw) > 500_000,
    original_content_base64: Buffer.from(raw).subarray(0, 500_000).toString("base64")
  };
  const destination = existsSync(marker) ? marker + "." + randomUUID() : marker;
  writeJson(destination, evidence);
  try { unlinkSync(path); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  return destination;
}
function readJson(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      quarantineCorruptMissionJson(path, raw, "mission_json_must_be_object");
      return null;
    }
    return value;
  } catch (error) {
    if (error instanceof SyntaxError) {
      quarantineCorruptMissionJson(path, raw, error.message);
      return null;
    }
    throw error;
  }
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

function writeJson(path, value) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
}
function quarantineInvalidMissionRecord(path, reason) {
  const marker = path + ".rejected";
  const destination = existsSync(marker) ? marker + "." + randomUUID() : marker;
  renameSync(path, destination);
  return { path: destination, reason: String(reason || "invalid_mission_record").slice(0, 120) };
}

export function listGithubNativeMissions(status = "queued") {
  ensureDirs();
  const dir =
    status === "completed" ? GITHUB_NATIVE_COMPLETED_DIR :
    status === "awaiting_merge" ? GITHUB_NATIVE_AWAITING_MERGE_DIR :
    status === "failed" ? GITHUB_NATIVE_FAILED_DIR :
    GITHUB_NATIVE_QUEUE_DIR;
  const entries = [];
  for (const name of readdirSync(dir).filter(item => item.endsWith(".json"))) {
    const path = join(dir, name);
    if (status === "queued") {
      const terminalDirs = [GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR];
      const terminalPath = terminalDirs.map(folder => join(folder, name)).find(existsSync);
      if (terminalPath) {
        const terminal = readJson(terminalPath);
        const queued = readJson(path);
        if (terminal && queued && terminal.id === queued.id &&
            ["awaiting_merge", "completed", "failed"].includes(terminal.status) &&
            canonicalMissionIntent(terminal) === canonicalMissionIntent(queued)) {
          const marker = path + ".terminal-reconciled";
          renameSync(path, existsSync(marker) ? marker + "." + randomUUID() : marker);
        } else {
          // A same-name terminal record that cannot be trusted is a hard
          // ambiguity. Quarantine the queued copy instead of risking replay.
          renameSync(path, path + ".collision." + randomUUID());
        }
        continue;
      }
    }
    const mission = readJson(path);
    if (!mission) continue;
    const filenamePrefix = name.match(/^\d{14}_([A-Za-z0-9][A-Za-z0-9._:-]{0,7})\.json$/)?.[1];
    const validIdentity = typeof mission.id === "string" && MISSION_ID.test(mission.id) &&
      filenamePrefix === mission.id.slice(0, 8);
    const validSchema = mission.schema_version === 1;
    const validCreatedAt = typeof mission.created_at === "string" &&
      Number.isFinite(Date.parse(mission.created_at));
    const validStatus = mission.status === status;
    const validObjective = typeof mission.objective === "string" &&
      mission.objective.trim().length >= 8 && mission.objective.length <= 800;
    if (!validSchema || !validIdentity || !validCreatedAt || !validStatus || !validObjective) {
      quarantineInvalidMissionRecord(path, !validSchema ? "mission_schema_version_invalid" :
        !validIdentity ? "mission_identity_filename_mismatch" :
        !validCreatedAt ? "mission_created_at_invalid" :
        !validStatus ? "mission_status_directory_mismatch" : "mission_objective_invalid");
      continue;
    }
    entries.push({ path, name, mission });
  }
  // Validate and quarantine before sorting so malformed records cannot block valid work.
  return entries.sort((a, b) => {
    const aTime = Date.parse(a.mission?.created_at || "");
    const bTime = Date.parse(b.mission?.created_at || "");
    const aOrder = Number.isFinite(aTime) ? aTime : Number.MAX_SAFE_INTEGER;
    const bOrder = Number.isFinite(bTime) ? bTime : Number.MAX_SAFE_INTEGER;
    return aOrder - bOrder || a.name.localeCompare(b.name);
  });
}

export function buildGithubNativeSelfRepairMission({ baseSha, findings = [], runId = "", diagnosticVerification = null } = {}) {
  // Critical findings are repair candidates too; excluding them here silently
  // converted verified syntax/security-grade defects into read-only diagnostics.
  const actionable = findings.filter(item =>
    ["critical", "high", "medium"].includes(String(item?.severity || "").toLowerCase())
  );
  if (!actionable.length) return { skipped: true, reason: "no_actionable_findings" };

  const repairability = summarizeGithubNativeRepairability(actionable);
  const single = actionable.length === 1 ? actionable[0] : null;
  const ruleByCode = {
    standalone_debugger_statement: "remove-standalone-debugger-v1",
    single_trailing_whitespace_line: "trim-single-line-trailing-whitespace-v1",
    single_standalone_console_debug: "remove-standalone-console-debug-v1",
    single_standalone_console_log: "remove-standalone-console-log-v1",
    single_standalone_console_info: "remove-standalone-console-info-v1",
    single_standalone_console_warn: "remove-standalone-console-warn-v1",
    single_standalone_console_error: "remove-standalone-console-error-v1"
  };
  const batchClassifications = actionable.map(item => classifyGithubNativeFinding(item));
  const batchCode = actionable.length >= 2 && actionable.length <= 4 &&
    batchClassifications.every(item => item.lane === "deterministic" &&
      item.code === batchClassifications[0]?.code) &&
    new Set(actionable.map(item => item.targetPath)).size === actionable.length &&
    actionable.every(item => typeof item.targetPath === "string")
      ? batchClassifications[0].code : null;
  const batchRuleId = batchCode ? ruleByCode[batchCode] : null;
  // One tick must still make progress when the diagnostic scan finds many
  // unrelated issues. Prefer deterministic work (zero AI quota), then select
  // exactly one allowlisted AI-assisted finding. Homogeneous deterministic
  // batches retain their existing all-or-nothing path.
  const selected = batchRuleId ? null : (single ||
    actionable.find(item => classifyGithubNativeFinding(item).lane === "deterministic") ||
    actionable.find(item => classifyGithubNativeFinding(item).lane === "ai_assisted") || null);
  const classification = selected ? classifyGithubNativeFinding(selected) : null;
  const deterministicTarget = classification?.lane === "deterministic" ? selected.targetPath : null;
  const aiTarget = classification?.lane === "ai_assisted" && isAllowedAIPatchTarget(selected?.targetPath)
    ? selected.targetPath : null;
  const repairTargetPaths = batchRuleId
    ? (Array.isArray(diagnosticVerification?.targets)
        ? diagnosticVerification.targets.map(target => target?.target_path)
        : actionable.map(item => item.targetPath))
    : (deterministicTarget ? [deterministicTarget] : (aiTarget ? [aiTarget] : []));
  const repairTarget = repairTargetPaths[0] || null;
  // A patch mission is admissible only when every selected target is backed by
  // same-commit, exact-path verification. Without this gate the planner could
  // emit a queued repair that the runner must immediately quarantine.
  const allVerifiedTargets = Array.isArray(diagnosticVerification?.targets)
    ? diagnosticVerification.targets : [];
  // A diagnostic task may verify several findings while this tick deliberately
  // selects only one repair target. Narrow the immutable evidence to the exact
  // selected target instead of rejecting the repair because the report is wider.
  const verifiedTargets = repairTargetPaths.length === 1
    ? allVerifiedTargets.filter(target =>
        target?.target_path === repairTargetPaths[0] &&
        actionable.some(item =>
          (item?.code === target.finding_code || item?.failureCode === target.finding_code) &&
          item?.targetPath === target.target_path))
    : allVerifiedTargets;
  const verificationReady = diagnosticVerification?.status === "confirmed" &&
    diagnosticVerification?.base_sha === baseSha &&
    /^[a-f0-9]{40}$/.test(String(baseSha || "")) &&
    /^[a-f0-9]{64}$/.test(String(diagnosticVerification?.digest || "")) &&
    verifiedTargets.length === repairTargetPaths.length &&
    verifiedTargets.every((target, index) =>
      target?.target_path === repairTargetPaths[index] &&
      typeof target?.finding_code === "string" &&
      /^[a-f0-9]{64}$/.test(String(target?.source_sha256 || "")) &&
      (repairTargetPaths.length === 1 || target?.rule_id === batchRuleId) &&
      actionable.some(item =>
        (item?.code === target.finding_code || item?.failureCode === target.finding_code) &&
        item?.targetPath === target.target_path)
    );
  const repairable = repairTargetPaths.length > 0 && verificationReady;
  const aiRequired = Boolean(aiTarget);
  // Preserve the exact finding(s) selected for repair. A finding beyond the
  // first five in a large diagnostic report must not produce a mission whose
  // target has no matching provenance record in mission.findings.
  const missionFindings = batchRuleId ? actionable :
    (selected ? [selected] : actionable.slice(0, 5));
  const id = randomUUID();

  let repairObjective = "";
  if (aiTarget) {
    const specifier = String(selected.missingSpecifier || "").replace(/[^a-zA-Z0-9._/@+-]/g, "").slice(0, 120);
    repairObjective = ("Repair the confirmed " + classification.code + " finding in " + aiTarget +
      (specifier ? ". Missing import: " + specifier : "")).slice(0, 780);
  } else if (deterministicTarget && classification.code === "standalone_debugger_statement") {
    repairObjective = "Remove the single confirmed standalone debugger statement.";
  } else if (deterministicTarget && classification.code === "single_trailing_whitespace_line") {
    repairObjective = "Remove trailing whitespace from the single confirmed source line.";
  } else if (batchRuleId) {
    repairObjective = "Apply the same confirmed deterministic cleanup to " + repairTargetPaths.length + " source files.";
  } else if (deterministicTarget && /^single_standalone_console_(?:debug|log|info|warn|error)$/.test(classification.code)) {
    const method = classification.code.slice("single_standalone_console_".length);
    repairObjective = "Remove the single confirmed standalone console." + method + " statement.";
  }

  const forbidden = [
    "direct_source_writes","production_patch_application","unisolated_branch_creation",
    "unverified_pull_request_creation","merge","deployment","secret_access",
    "credential_or_token_output","wallet_data_access","wallet_operations",
    "financial_operations","arbitrary_shell","changes_to_production_state"
  ];
  if (!aiRequired) forbidden.push("ai_inference");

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
            const findingCode = String(item.failureCode || item.code || "unknown");
            const description = findingCode === "python_relative_import_target_missing" ? "unresolved relative import" : findingCode;
            return (index + 1) + ". [" + item.severity + "] " + description + target + specifier + ": " + (item.detail || "");
          }).map(value => value.slice(0, 200))
        ].join(" ").slice(0, 700),
    mode: repairable ? "bounded_app_repair" : "read_only_diagnostic",
    scope: {
      allowed_actions: repairable
        ? [...ALLOWED_ACTIONS, "propose_code_patch"]
        : [...ALLOWED_ACTIONS],
      ...(repairable ? (repairTargetPaths.length > 1
        ? { patch_target_paths: repairTargetPaths, deterministic_rule_id: batchRuleId }
        : { patch_target_path: repairTarget }) : {}),
      ...(aiRequired ? { ai_patch_allowed: true } : {}),
      forbidden: repairable
        ? forbidden
        : ["source_changes","patch_application","branch_creation","pull_request_creation",
            "merge","deployment","secret_access","arbitrary_shell","changes_to_production_state",
            "wallet_operations","ai_inference"],
      inspect_paths: repairable ? repairTargetPaths : ["@app-inventory"]
    },
    repairability,
    ...(diagnosticVerification && typeof diagnosticVerification === "object" ? {
      diagnostic_verification: {
        status: diagnosticVerification.status,
        base_sha: diagnosticVerification.base_sha,
        target_path: verifiedTargets[0]?.target_path || diagnosticVerification.target_path,
        finding_code: verifiedTargets[0]?.finding_code || diagnosticVerification.finding_code,
        digest: diagnosticVerification.digest,
        ...(repairable ? {
          targets: verifiedTargets.map(target => ({
            target_path: target.target_path,
            finding_code: target.finding_code,
            rule_id: target.rule_id,
            source_sha256: target.source_sha256
          }))
        } : {})
      }
    } : {}),
    findings: missionFindings.slice(0, batchRuleId ? 4 : 5).map(item => ({
      repairability: classifyGithubNativeFinding(item),
      severity: ["critical", "high"].includes(String(item.severity || "").toLowerCase())
        ? String(item.severity).toLowerCase() : "medium",
      code: String(item.code || "unknown").slice(0, 64),
      ...(typeof item.failureCode === "string" && /^[a-z0-9_]{1,80}$/.test(item.failureCode)
        ? { failureCode: item.failureCode } : {}),
      detail: String(item.detail || "").slice(0, 240),
      ...(typeof item.targetPath === "string" ? { targetPath: item.targetPath } : {}),
      ...(typeof item.missingSpecifier === "string" ? { missingSpecifier: item.missingSpecifier.slice(0, 180) } : {})
    })),
    status: "queued",
    d1_required: false,
    ai_required: aiRequired
  };
  return { skipped: false, mission };
}

function missionLifecycleIdentityExists(missionId) {
  const prefix = missionId.slice(0, 8);
  const directories = [
    GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR,
    GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR
  ];
  for (const directory of directories) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory)) {
      const match = name.match(/^(\d{14})_([A-Za-z0-9][A-Za-z0-9._:-]{0,7})\.json\./);
      if (!match || match[2] !== prefix) continue;
      const markerPath = join(directory, name);
      try {
        const marker = JSON.parse(readFileSync(markerPath, "utf8"));
        if (marker?.id === missionId) return true;
        if (typeof marker?.id === "string") {
          if (!MISSION_ID.test(marker.id)) return true;
          // Another full ID with the same filename prefix is not a collision.
          continue;
        }
        if (typeof marker?.original_content_base64 === "string") {
          const original = JSON.parse(Buffer.from(marker.original_content_base64, "base64").toString("utf8"));
          if (original?.id === missionId) return true;
          if (typeof original?.id !== "string" || !MISSION_ID.test(original.id)) return true;
          continue;
        }
        // A parseable but identity-less marker sharing this filename prefix
        // is ambiguous and must block reuse just like unreadable evidence.
      } catch {
        // An unreadable lifecycle marker is ambiguous for this eight-character
        // filename prefix. Fail closed rather than reusing a possibly live ID.
        return true;
      }
    }
  }
  return false;
}

export function enqueueGithubNativeMission(mission) {
  ensureDirs();
  if (!mission || typeof mission !== "object" || Array.isArray(mission) ||
      typeof mission.id !== "string" || !MISSION_ID.test(mission.id)) {
    throw new TypeError("invalid_mission_identity");
  }
  const createdAt = mission.created_at === undefined ? new Date().toISOString() : mission.created_at;
  const parsedCreatedAt = Date.parse(createdAt);
  if (typeof createdAt !== "string" || !Number.isFinite(parsedCreatedAt)) {
    throw new TypeError("invalid_mission_created_at");
  }
  const normalizedCreatedAt = new Date(parsedCreatedAt).toISOString();
  const stamp = normalizedCreatedAt.slice(0, 19).replace(/[-:T]/g, "");
  const name = `${stamp}_${mission.id.slice(0, 8)}.json`;
  const path = join(GITHUB_NATIVE_QUEUE_DIR, name);
  const lifecycleStates = ["queued", "awaiting_merge", "completed", "failed"];
  if (lifecycleStates.some(state => listGithubNativeMissions(state)
      .some(entry => entry.mission.id === mission.id)) ||
      missionLifecycleIdentityExists(mission.id)) {
    throw new Error("mission_id_conflict");
  }
  if (existsSync(path)) throw new Error("mission_id_conflict");
  writeJson(path, { ...mission, created_at: normalizedCreatedAt, status: "queued" });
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
  const targetStatus = outcome.success ? "completed" : "failed";
  if (existsSync(targetPath)) {
    const existing = readJson(targetPath);
    if (existing?.id === mission.id && existing?.status === targetStatus &&
        canonicalMissionIntent(existing) === canonicalMissionIntent(mission)) {
      // The terminal write succeeded in an earlier interrupted attempt.
      // Terminal state is already durable. A failed source unlink is recovered
      // by listGithubNativeMissions("queued") on the next pass.
      if (existsSync(entry.path)) {
        try { unlinkSync(entry.path); } catch (error) {
          if (error?.code !== "ENOENT") return existing.outcome || outcome;
        }
      }
      return existing.outcome || outcome;
    }
    const marker = entry.path + ".collision";
    renameSync(entry.path, existsSync(marker) ? marker + "." + randomUUID() : marker);
    return {
      ...outcome, success: false, error_code: "terminal_mission_record_conflict",
      terminal_path: targetPath
    };
  }
  writeJson(targetPath, {
    ...mission,
    status: targetStatus,
    outcome
  });
  // Destination-first commit: never report the mission as failed solely
  // because retiring its duplicate queued source was interrupted.
  if (existsSync(entry.path)) {
    try { unlinkSync(entry.path); } catch (error) {
      if (error?.code !== "ENOENT") return outcome;
    }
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
