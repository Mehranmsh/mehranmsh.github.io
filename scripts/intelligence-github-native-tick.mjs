/**
 * GitHub-native autonomy tick (routine diagnosis never uses D1 or AI quota).
 * Diagnosis covers source syntax, required paths, runtime configuration,
 * workflow permissions/scheduling, queue integrity, and repair isolation.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readRecentGithubNativeFailures } from "./intelligence-github-native-failure-diagnostics.mjs";
import { groupDiagnosticFindings } from "./intelligence-diagnostic-clustering.mjs";
import { readFileSync, existsSync, lstatSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedControlPlaneRecoveryTarget, isAllowedTestAuthoringTarget, isAllowedInspectionPath, isTestSourcePath, isSafeRelativeImportSpecifier, isSafePythonImportSpecifier } from "./intelligence-patch-policy.mjs";
import { buildIntelligenceStaticSecurityAudit } from "./intelligence-static-security-audit.mjs";
import { isBoundedGithubNativeRepairMission } from "./intelligence-github-native-repair-runner.mjs";
import { githubNativeTaskQueueSummary, MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE } from "./intelligence-github-native-task-queue.mjs";
import { parseJsoncSource } from "./intelligence-jsonc-parser.mjs";
import { planIntelligenceAIBudget, INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP, INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE } from "./intelligence-ai-budget-policy.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";
import { runGithubNativePythonTestSuites } from "./intelligence-github-native-python-test-runner.mjs";
import {
  buildGithubNativeSelfRepairMission, enqueueGithubNativeMission, enqueueRepositoryTestMission,
  claimNextGithubNativeMission, executeGithubNativeMission,
  githubNativeQueueDigest, listGithubNativeMissions, persistGithubNativeRootCauseReview
} from "./intelligence-github-native-queue.mjs";

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

export function resolveCachedGithubNativeDiagnostics(report, baseSha) {
  if (!report || typeof report !== "object" || report.baseSha !== baseSha) return null;
  const diagnostics = report.diagnostics;
  if (!diagnostics || typeof diagnostics !== "object" || !Array.isArray(diagnostics.findings) ||
      !Array.isArray(diagnostics.operationalRisks) || diagnostics.baseSha && diagnostics.baseSha !== baseSha) return null;
  return diagnostics;
}
export function resolveReadOnlyOperationalRiskInspection(taskResult, { baseSha } = {}) {
  const evidence = taskResult?.result?.evidence;
  const allowedRiskPaths = {
    legacy_worker_automatic_ai_enabled_in_config: "wrangler.jsonc",
    legacy_worker_d1_binding_configured: "wrangler.jsonc",
    legacy_worker_scheduled_handler_d1_dependency: "worker.js"
  };
  if (taskResult?.executed !== true || taskResult?.status !== "completed" ||
      taskResult?.result?.success !== true || evidence?.verified !== true ||
      evidence?.inspectionOnly !== true ||
      evidence?.observation !== "read_only_configuration_evidence" ||
      evidence?.baseSha !== baseSha ||
      allowedRiskPaths[evidence?.riskCode] !== evidence?.path ||
      !/^[a-f0-9]{64}$/.test(String(evidence?.sourceSha256 || ""))) return null;
  return { status: "inspected_read_only", inspectionOnly: true, baseSha,
    riskCode: evidence.riskCode, evidence };
}
export function shouldEnqueueRepositoryTestMission({ workflowRef = "", explicit = false } = {}) {
  return explicit === true ||
    String(workflowRef).includes("/.github/workflows/intelligence-github-native-bounded-repair.yml@");
}

export const GITHUB_NATIVE_SOURCE_SCAN_LIMIT = Number.POSITIVE_INFINITY;

export function buildRepositorySourceScanPlan(sourceFiles = [], embeddedScripts = []) {
  const physical = [...new Set(sourceFiles)].sort();
  const embedded = [...embeddedScripts];
  return { syntaxTargets: physical, embeddedScriptTargets: embedded, filesDiscovered: physical.length + embedded.length, truncated: false };
}

export function summarizeRepositoryScanCompleteness(readErrors = [], truncated = false, unsupportedFiles = []) {
  const errors = Array.isArray(readErrors) ? readErrors : [];
  const unsupported = [...new Set(Array.isArray(unsupportedFiles) ? unsupportedFiles.filter(path => typeof path === "string") : [])].sort();
  return {
    complete: errors.length === 0 && truncated !== true && unsupported.length === 0,
    readErrors: errors.length,
    readErrorsTruncated: Math.max(0, errors.length - 20),
    unsupportedSourceFiles: unsupported.length,
    unsupportedSourceFileSamples: unsupported.slice(0, 20),
    errors: errors.slice(0, 20)
  };
}

function noteScanReadError(onReadError, path, operation, error) {
  if (typeof onReadError !== "function") return;
  onReadError({ path: String(path), operation, error: String(error?.message || error || "read_failed").slice(0, 180) });
}

function safeReadJson(path) {
  try {
    const source = readFileSync(path, "utf8");
    return /\.jsonc$/i.test(path) ? parseJsoncSource(source) : JSON.parse(source);
  } catch { return null; }
}
function addFinding(findings, severity, code, detail, extra = {}) {
  findings.push({ severity, code, detail: String(detail || "").slice(0, 240), ...extra });
}

/**
 * Recognize the bounded-repair workflow's conditional Worker transport.
 * Its only Worker call is the complex-AI proposal path, guarded by explicit
 * mission scope and delegated quota reservation; routine diagnosis stays local.
 */
export function isConditionallyQuotaGatedGithubNativeRepairWorkflow(path, source, runnerSource = "") {
  return path === ".github/workflows/intelligence-github-native-bounded-repair.yml" &&
    /MEHRAN_WORKER_BASE_URL:\s*https:\/\//.test(source) &&
    /MEHRAN_ORCHESTRATOR_TOKEN:\s*\$\{\{\s*secrets\.MEHRAN_ORCHESTRATOR_TOKEN\s*\}\}/.test(source) &&
    /mission\.ai_required === true \|\| mission\.scope\?\.ai_patch_allowed === true/.test(runnerSource) &&
    /mission\.scope\?\.ai_patch_allowed !== true/.test(runnerSource) &&
    runnerSource.includes("generateGithubNativeAIProposal");
}

/** Only valid current-base repair missions reserve the repair intake lane. */
export function isBlockingGithubNativeRepairWorkPackage(entry = {}, { baseSha = "" } = {}) {
  const mission = entry?.mission && typeof entry.mission === "object" ? entry.mission : entry;
  // Only a fully verified, executable repair mission may reserve the repair
  // lane. Malformed/read-only work must not deadlock intake indefinitely.
  if (/^[a-f0-9]{40}$/.test(baseSha) &&
      /^[a-f0-9]{40}$/.test(String(mission?.base_sha || "")) &&
      mission.base_sha !== baseSha) return false;
  // Valid test-authoring missions write only their paired, allowlisted test file.
  // Malformed test-authoring records still block intake until they are retired safely.
  if (mission?.mode === "bounded_test_authoring" || mission?.scope?.lane === "test_authoring") {
    const sourcePath = mission?.scope?.source_target_path;
    const targetPath = mission?.scope?.test_target_path;
    const extension = typeof sourcePath === "string" ? /\.(mjs|js|cjs)$/i.exec(sourcePath)?.[1] : null;
    const expectedTarget = extension
      ? sourcePath.slice(0, -(extension.length + 1)) + ".test." + extension
      : (typeof sourcePath === "string" && sourcePath.startsWith("scripts/") && sourcePath.endsWith(".py")
        ? "scripts/test_" + sourcePath.slice("scripts/".length, -".py".length).replace(/-/g, "_") + ".py"
        : "");
    const validTestAuthoring = mission?.mode === "bounded_test_authoring" &&
      mission?.scope?.lane === "test_authoring" &&
      typeof sourcePath === "string" && sourcePath.startsWith("scripts/") &&
      isAllowedInspectionPath(sourcePath) && !isTestSourcePath(sourcePath) &&
      targetPath === expectedTarget && isAllowedTestAuthoringTarget(targetPath);
    return !validTestAuthoring;
  }
  if (isBoundedGithubNativeRepairMission(mission)) return true;
  return false;
}

function repairFindingIdentity(mission = {}) {
  const verification = mission?.diagnostic_verification;
  if (!verification || typeof verification !== "object") return "";
  const targets = Array.isArray(verification.targets) && verification.targets.length
    ? verification.targets
    : [{ target_path: verification.target_path, finding_code: verification.finding_code }];
  const normalized = targets
    .filter(item => typeof item?.target_path === "string" &&
      typeof item?.finding_code === "string")
    .map(item => ({ target_path: item.target_path, finding_code: item.finding_code }))
    .sort((left, right) => {
      const a = left.finding_code + "\\0" + left.target_path;
      const b = right.finding_code + "\\0" + right.target_path;
      return a < b ? -1 : (a > b ? 1 : 0);
    });
  return normalized.length ? JSON.stringify(normalized) : "";
}

/** Prevent identical permanently failed work from being re-enqueued on every tick. */
export function hasFailedGithubNativeRepairForDiagnostic(failedEntries = [], {
  baseSha = "", diagnosticVerification = null
} = {}) {
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) return false;
  const identity = repairFindingIdentity({ diagnostic_verification: diagnosticVerification });
  if (!identity) return false;
  return failedEntries.some(entry => {
    const mission = entry?.mission && typeof entry.mission === "object" ? entry.mission : entry;
    return mission?.status === "failed" &&
      mission.base_sha === baseSha &&
      repairFindingIdentity(mission) === identity;
  });
}

export function matchesVerifiedGithubNativeFinding(finding, target) {
  return typeof target?.finding_code === "string" &&
    typeof target?.target_path === "string" &&
    finding?.targetPath === target.target_path &&
    (finding?.code === target.finding_code || finding?.failureCode === target.finding_code);
}

export function buildGithubNativeNextActions(findings = [], operationalRisks = []) {
  const hasFindings = Array.isArray(findings) && findings.length > 0;
  const hasOperationalRisks = Array.isArray(operationalRisks) && operationalRisks.length > 0;
  return [
    ...(hasFindings ? ["repair_reported_diagnostic_findings"] : []),
    ...(hasOperationalRisks ? ["review_legacy_worker_scheduler_paths"] : []),
    ...(!hasFindings && !hasOperationalRisks ? ["continue_github_native_schedule"] : [])
  ];
}

export function buildSourceSyntaxFinding(path, detail) {
  return {
    severity: "high",
    code: isAllowedDiagnosticSourcePath(path)
      ? "critical_source_syntax_invalid"
      : "protected_source_syntax_invalid",
    detail: String(path) + ": " + String(detail || "syntax_check_failed").slice(0, 180),
    targetPath: path
  };
}

export function buildRelativeImportFinding(path, missingSpecifier) {
  const ordinaryRepairTarget = isAllowedDiagnosticSourcePath(path);
  const recoveryTarget = isAllowedControlPlaneRecoveryTarget(path);
  return {
    severity: "high",
    code: ordinaryRepairTarget
      ? "relative_import_target_missing"
      : "protected_relative_import_target_missing",
    detail: String(path) + " -> " + String(missingSpecifier || ""),
    ...(ordinaryRepairTarget || recoveryTarget ? { targetPath: path } : {}),
    missingSpecifier: String(missingSpecifier || "")
  };
}

/**
 * Static-only inventory of Worker D1 references. This never opens a D1
 * connection; it makes remaining legacy dependencies visible to GitHub-native
 * diagnostics so migrations can be planned without consuming quota.
 */
export function inspectWorkerD1Inventory(workerSource = "") {
  const source = String(workerSource || "");
  const count = pattern => [...source.matchAll(pattern)].length;
  const tables = new Set();
  const tablePattern = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+["'`]?([a-zA-Z_][a-zA-Z0-9_]*)/gi;
  for (const match of source.matchAll(tablePattern)) {
    const name = match[1].toLowerCase();
    if (name !== "select" && name !== "set" && name !== "values") tables.add(name);
  }
  const isKnownTableName = name => /^(?:intelligence_|social_|admin_|music_)/.test(name) || name === "projects";
  const intelligenceTables = [...tables].filter(name => name.startsWith("intelligence_")).sort();
  const otherTables = [...tables].filter(name => isKnownTableName(name) && !name.startsWith("intelligence_")).sort();
  return {
    sourceBytes: new TextEncoder().encode(source).byteLength,
    prepareCalls: count(/\b(?:env\.)?DB\.prepare\s*\(/g),
    batchCalls: count(/\b(?:env\.)?DB\.batch\s*\(/g),
    execCalls: count(/\b(?:env\.)?DB\.exec\s*\(/g),
    json1Functions: {
      jsonEach: count(/\bjson_each\s*\(/gi),
      jsonExtract: count(/\bjson_extract\s*\(/gi),
      jsonArrayLength: count(/\bjson_array_length\s*\(/gi)
    },
    intelligenceTables,
    otherTables,
    note: "Static source references only; this is not a live query count or proof that every reference executes."
  };
}

/**
 * Detects the legacy scheduled Worker handler's static D1 dependency without
 * assuming that a Cloudflare dashboard-managed Cron trigger is enabled.
 */
export function inspectWorkerScheduledD1Usage(workerSource = "") {
  const source = String(workerSource || "");
  const match = /async scheduled\s*\(controller,\s*env,\s*ctx\)\s*\{([\s\S]*?)\n\s*\},\s*\n\s*async fetch\s*\(/.exec(source);
  const fallbackMatch = match || /async scheduled\s*\(controller,\s*env,\s*ctx\)\s*\{([^}]*)\}/.exec(source);
  const handlerSource = fallbackMatch?.[1] || "";
  const handlerStart = fallbackMatch ? source.indexOf(handlerSource, fallbackMatch.index) : -1;
  const d1Index = handlerSource.search(/\benv\.DB\b|\bDB\.(?:prepare|batch|exec)\s*\(|runIntelligenceD1OperationWithRetry/);
  const guardIndex = handlerSource.indexOf('MEHRAN_LEGACY_SCHEDULER_ENABLED !== "true"');
  const schedulingDisabled = guardIndex >= 0 &&
    /return\s*;/.test(handlerSource.slice(guardIndex, d1Index >= 0 ? d1Index : undefined)) &&
    (d1Index < 0 || guardIndex < d1Index);
  const d1CallSites = [...handlerSource.matchAll(/\b(?:env\.)?DB\.(prepare|batch|exec)\s*\(|\brunIntelligenceD1OperationWithRetry\s*\(/g)]
    .map(match => ({
      operation: match[1] ? match[1].toLowerCase() : "retry_wrapper",
      line: source.slice(0, handlerStart + match.index).split("\n").length
    }));
  return {
    path: "worker.js",
    handlerPresent: !!fallbackMatch,
    referencesD1: !!fallbackMatch && d1Index >= 0,
    schedulingDisabled,
    ...(guardIndex >= 0 && handlerStart >= 0 ? { guardLine: source.slice(0, handlerStart + guardIndex).split("\n").length } : {}),
    ...(d1Index >= 0 && handlerStart >= 0 ? { firstD1Line: source.slice(0, handlerStart + d1Index).split("\n").length } : {}),
    d1CallSites
  };
}

/**
 * Inventory the legacy /agent/v1/tasks/next D1 claim path with stage and
 * SQL-operation metadata only. SQL text, bindings, and task data are omitted.
 */
export function inspectWorkerTaskClaimD1Usage(workerSource = "", { errorClassifierSource = "", d1RetrySource = "" } = {}) {
  const source = String(workerSource || "");
  const routeMarker = 'if (path === "/agent/v1/tasks/next" && method === "GET") {';
  const routeStart = source.indexOf(routeMarker);
  if (routeStart < 0) {
    return {
      path: "worker.js",
      routePath: "/agent/v1/tasks/next",
      method: "GET",
      routeOperation: "task_claim",
      routePresent: false,
      referencesD1: false,
      guardedByLegacySchedulerFlag: false,
      stageTransitions: [],
      d1CallSites: []
    };
  }
  const routeEndMarker = source.indexOf("const checkpointMatch = path.match", routeStart);
  const routeEnd = routeEndMarker >= 0 ? routeEndMarker : source.length;
  const catchStart = source.indexOf("} catch (err) {", routeStart);
  const routeSource = source.slice(routeStart, catchStart >= 0 ? catchStart : routeEnd);
  const routeCatchSource = catchStart >= 0 ? source.slice(catchStart, routeEnd) : "";
  const stageTransitions = [...routeSource.matchAll(/diagnosticStage\s*=\s*"([a-z0-9_]+)"/g)]
    .map(match => ({
      stage: match[1],
      line: source.slice(0, routeStart + match.index).split("\n").length
    }));
  const callPattern = /runIntelligenceD1OperationWithRetry\s*\(\s*\(\)\s*=>\s*env\.DB\.prepare\s*\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
  const d1CallSites = [...routeSource.matchAll(callPattern)].map(match => {
    const sqlLiteral = match[1];
    const sql = sqlLiteral.slice(1, -1);
    const sqlOperation = /^\s*(SELECT|UPDATE|INSERT|DELETE|REPLACE)\b/i.exec(sql)?.[1]?.toLowerCase() || "unknown";
    const table = /(?:FROM|UPDATE|INTO|JOIN)\s+([a-z_][a-z0-9_]*)/i.exec(sql)?.[1]?.toLowerCase() || null;
    const line = source.slice(0, routeStart + match.index).split("\n").length;
    const stage = [...stageTransitions].reverse().find(item => item.line <= line)?.stage || "unknown";
    return { stage, operation: sqlOperation, ...(table ? { table } : {}), line };
  });
  const helperStart = source.indexOf("async function resolveIntelligenceAuthorizedTaskIds(");
  const helperEndMarker = helperStart >= 0 ? source.indexOf("\n}\n", helperStart) : -1;
  const helperSource = helperStart >= 0
    ? source.slice(helperStart, helperEndMarker >= 0 ? helperEndMarker + 3 : source.length) : "";
  const helperQueryMatches = [...helperSource.matchAll(callPattern)];
  const helperIsConditional = /if\s*\(packageIds\.length\)/.test(helperSource);
  const helperAliasMatch = /const\s+([a-zA-Z0-9_]+)\s*=\s*async\s+[a-zA-Z0-9_]+\s*=>\s*resolveIntelligenceAuthorizedTaskIds\s*\(\s*env\s*,/.exec(routeSource);
  const helperAlias = helperAliasMatch?.[1];
  const aliasDefinitionEnd = helperAliasMatch
    ? routeSource.indexOf(";", helperAliasMatch.index) + 1
    : -1;
  const directHelperInvocations = [...routeSource.matchAll(/resolveIntelligenceAuthorizedTaskIds\s*\(\s*env\s*,\s*([a-zA-Z0-9_]+)/g)]
    .filter(match => !helperAliasMatch || match.index < helperAliasMatch.index || match.index >= aliasDefinitionEnd);
  const aliasedHelperInvocations = helperAlias
    ? [...routeSource.matchAll(new RegExp("\\b" + helperAlias + "\\s*\\(\\s*([a-zA-Z0-9_]+)(?:\\.results)?(?:\\s*\\|\\|\\s*\\[\\])?\\s*\\)", "g"))]
    : [];
  const helperInvocations = (helperAlias ? aliasedHelperInvocations : directHelperInvocations).sort((a, b) => a.index - b.index);
  const transitiveD1CallSites = helperInvocations.flatMap(invocation => {
    const invokedAtLine = source.slice(0, routeStart + invocation.index).split("\n").length;
    const stage = [...stageTransitions].reverse().find(item => item.line <= invokedAtLine)?.stage || "unknown";
    return helperQueryMatches.map(match => {
      const sql = match[1].slice(1, -1);
      const operation = /^\s*(SELECT|UPDATE|INSERT|DELETE|REPLACE)\b/i.exec(sql)?.[1]?.toLowerCase() || "unknown";
      const table = /(?:FROM|UPDATE|INTO|JOIN)\s+([a-z_][a-z0-9_]*)/i.exec(sql)?.[1]?.toLowerCase() || null;
      const definitionLine = source.slice(0, helperStart + match.index).split("\n").length;
      return { helper: "resolveIntelligenceAuthorizedTaskIds", stage, operation, ...(table ? { table } : {}),
        definitionLine, invokedAtLine, conditional: helperIsConditional };
    });
  });
  const json1CallSites = [...routeSource.matchAll(/\b(json_each|json_extract|json_array_length)\s*\(/gi)]
    .map(match => ({ function: match[1].toLowerCase(), line: source.slice(0, routeStart + match.index).split("\n").length }));
  const firstD1Line = d1CallSites[0]?.line ?? transitiveD1CallSites[0]?.definitionLine ?? null;
  const firstD1InvocationLine = d1CallSites[0]?.line ?? transitiveD1CallSites[0]?.invokedAtLine ?? null;
  const guardIndex = routeSource.indexOf('MEHRAN_LEGACY_SCHEDULER_ENABLED !== "true"');
  const classifierText = String(errorClassifierSource || "");
  const retryText = String(d1RetrySource || "");
  const errorClassification = {
    d1InternalErrorMapped: /code\s*===\s*["']d1_internal_error["']/.test(classifierText),
    logsErrorMessage: /message:\s*String\(err\?\.message\s*\|\|\s*err\)\.slice\(0,\s*300\)/.test(routeCatchSource),
    errorLogMessageCap: Number(routeCatchSource.match(/message:\s*String\(err\?\.message\s*\|\|\s*err\)\.slice\(0,\s*(\d+)\)/)?.[1]) || null,
    errorLogLine: routeCatchSource.includes("INTELLIGENCE_TASK_NEXT_FAILURE")
      ? source.slice(0, source.indexOf("INTELLIGENCE_TASK_NEXT_FAILURE", catchStart)).split("\n").length : null
  };
  const retryPolicy = {
    defaultMaxAttempts: Number(retryText.match(/const DEFAULT_MAX_ATTEMPTS\s*=\s*(\d+)/)?.[1]) || null,
    maxAllowedAttempts: Number(retryText.match(/Math\.min\((\d+),\s*maxAttempts\)/)?.[1]) || null,
    retriesD1InternalError: /code\s*===\s*["']d1_internal_error["']/.test(retryText),
    dailyReadLimitNonRetryable: /daily row read limit/i.test(retryText) && /return false/.test(retryText),
    baseDelayMs: Number(retryText.match(/sleep\((\d+)\s*\*\s*attempt\)/)?.[1]) || null
  };
  return {
    path: "worker.js",
    routePath: "/agent/v1/tasks/next",
    method: "GET",
    routeOperation: "task_claim",
    routePresent: true,
    referencesD1: d1CallSites.length > 0 || transitiveD1CallSites.length > 0,
    guardedByLegacySchedulerFlag: guardIndex >= 0 && (firstD1InvocationLine === null ||
      source.slice(0, routeStart + guardIndex).split("\n").length < firstD1InvocationLine),
    stageTransitions,
    ...(firstD1Line !== null ? { firstD1Line } : {}),
    ...(firstD1InvocationLine !== null ? { firstD1InvocationLine } : {}),
    d1CallSites,
    transitiveD1CallSites,
    json1CallSites,
    usesJson1: json1CallSites.length > 0,
    potentialD1CallCount: d1CallSites.length + transitiveD1CallSites.length,
    errorClassification,
    retryPolicy
  };
}

/**
 * Compare the legacy Worker-backed runner with the D1-free GitHub-native
 * workflow using actual YAML triggers, not step-level event conditions.
 */
export function inspectAutonomyWorkflowRouting(legacyRunnerSource = "", githubNativeWorkflowSource = "", recoverySupervisorWorkflowSource = "", recoverySupervisorScriptSource = "", boundedRepairWorkflowSource = "") {
  const triggers = source => {
    const text = String(source || "");
    const onMatch = /(?:^|\n)on:\s*\n([\s\S]*?)(?=\n(?:permissions|concurrency|jobs):)/.exec(text);
    const block = onMatch?.[1] || "";
    return {
      workflowDispatch: /^\s{2}workflow_dispatch\s*:/m.test(block),
      schedule: /^\s{2}schedule\s*:/m.test(block),
      push: /^\s{2}push\s*:/m.test(block)
    };
  };
  const legacyText = String(legacyRunnerSource || "");
  const nativeText = String(githubNativeWorkflowSource || "");
  const supervisorWorkflowText = String(recoverySupervisorWorkflowSource || "");
  const supervisorScriptText = String(recoverySupervisorScriptSource || "");
  const boundedRepairText = String(boundedRepairWorkflowSource || "");
  const legacyTriggers = triggers(legacyText);
  const nativeTriggers = triggers(nativeText);
  const boundedRepairTriggers = triggers(boundedRepairText);
  const taskClaimModes = [...legacyText.matchAll(/\/agent\/v1\/tasks\/next\?mode=([a-z0-9-]+)/g)]
    .map(match => match[1]);
  const legacyRunner = {
    workflowPath: ".github/workflows/mehran-intelligence-runner.yml",
    triggers: legacyTriggers,
    manualOnly: legacyTriggers.workflowDispatch && !legacyTriggers.schedule && !legacyTriggers.push,
    usesD1TaskClaim: /\/agent\/v1\/tasks\/next/.test(legacyText),
    taskClaimModes,
    hasD1ConnectivityProbeOnFailure: /d1_connectivity_probe/.test(legacyText),
    schedulePushStepConditionUnreachable:
      /github\.event_name\s*===?\s*['"]schedule['"]\s*\|\|\s*github\.event_name\s*===?\s*['"]push['"]/.test(legacyText) &&
      !legacyTriggers.schedule && !legacyTriggers.push
  };
  const githubNative = {
    workflowPath: ".github/workflows/intelligence-github-native.yml",
    triggers: nativeTriggers,
    manualOnly: nativeTriggers.workflowDispatch && !nativeTriggers.schedule && !nativeTriggers.push,
    d1FreeDeclared: /No Cloudflare D1 required for this path/i.test(nativeText),
    confirmationRequired: /confirm_autonomy_cycle[\s\S]{0,300}required:\s*true/i.test(nativeText),
    automaticSchedulePushPaused: /Automatic schedule and push execution are paused/i.test(nativeText)
  };
  const boundedRepair = {
    workflowPath: ".github/workflows/intelligence-github-native-bounded-repair.yml",
    triggers: boundedRepairTriggers,
    automatic: boundedRepairTriggers.schedule || boundedRepairTriggers.push,
    manualConfirmationRequired: /confirm_bounded_repair[\s\S]{0,300}required:\s*true/i.test(boundedRepairText),
    mainBranchGuarded: /github\.ref\s*==\s*['"]refs\/heads\/main['"]/.test(boundedRepairText),
    schedulePushExecutionAllowed: /github\.event_name\s*==\s*['"]schedule['"]/.test(boundedRepairText) &&
      /github\.event_name\s*==\s*['"]push['"]/.test(boundedRepairText),
    autoMergeDisabled: /MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED:\s*["']false["']/.test(boundedRepairText),
    usesLegacyD1TaskClaim: /\/agent\/v1\/tasks\/next/.test(boundedRepairText)
  };
  const recoverySupervisor = {
    workflowPath: ".github/workflows/intelligence-recovery-supervisor.yml",
    workflowRunTriggered: /workflow_run\s*:/.test(supervisorWorkflowText),
    targetsLegacyRunner: /MEHRAN INTELLIGENCE private work-package runner/.test(supervisorWorkflowText) &&
      /RUNNER_WORKFLOW_ID\s*=\s*426834000/.test(supervisorScriptText),
    automaticallyRerunsFailedJobs: /rerun-failed-jobs/.test(supervisorScriptText),
    maxAutomaticRetries: /if\s*\(attempt\s*<\s*2\)/.test(supervisorScriptText) ? 1 : 0
  };
  const automaticD1FreeRouteEnabled = boundedRepair.automatic ||
    githubNative.triggers.schedule || githubNative.triggers.push;
  return {
    legacyRunner,
    githubNative,
    boundedRepair,
    recoverySupervisor,
    automaticD1FreeRouteEnabled,
    routingGap: legacyRunner.usesD1TaskClaim && !automaticD1FreeRouteEnabled
  };
}

/** Report only legacy quota paths that are not already isolated by the active policy. */
export function inspectLegacyIndependenceConfiguration(
  wrangler = {}, scheduledD1Usage = {}, aiBudgetPolicy = {}
) {
  const risks = [];
  const automaticAiEnabled = wrangler?.vars?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true";
  const legacySchedulerConfiguredEnabled = wrangler?.vars?.MEHRAN_LEGACY_SCHEDULER_ENABLED === "true";
  const legacySchedulerTriggerConfigured = Array.isArray(wrangler?.triggers?.crons) && wrangler.triggers.crons.length > 0;
  const routineAiBlocked = aiBudgetPolicy.routineInferenceBlocked === true;
  const complexAiAllowed = aiBudgetPolicy.complexInferenceAllowed === true;
  if (automaticAiEnabled && !(routineAiBlocked && complexAiAllowed)) {
    risks.push({
      code: "legacy_worker_automatic_ai_enabled_in_config",
      path: "wrangler.jsonc",
      confirmedD1Use: false,
      detail: "Automatic Worker AI is enabled without verified policy evidence that routine inference is blocked and complex analysis is allowed."
    });
  }
  // A D1 binding is also used by legacy application/auth routes. Its presence
  // alone does not mean GitHub-native diagnosis or repair consumes D1 quota.
  // Keep the binding visible in the independence inventory, but do not make
  // it a blocking operational risk unless a live scheduled D1 path is found.
  if (scheduledD1Usage.referencesD1 && (scheduledD1Usage.schedulingDisabled !== true || legacySchedulerConfiguredEnabled)) {
    risks.push({
      code: "legacy_worker_scheduled_handler_d1_dependency",
      path: "worker.js",
      confirmedD1Use: false,
      schedulingDisabled: scheduledD1Usage.schedulingDisabled === true,
      configuredEnabled: legacySchedulerConfiguredEnabled,
      triggerConfiguredInWrangler: legacySchedulerTriggerConfigured,
      triggerActivationUnknown: !legacySchedulerTriggerConfigured,
      d1CallSites: Array.isArray(scheduledD1Usage.d1CallSites) ? scheduledD1Usage.d1CallSites : [],
      firstD1Line: Number.isSafeInteger(scheduledD1Usage.firstD1Line) ? scheduledD1Usage.firstD1Line : null,
      guardLine: Number.isSafeInteger(scheduledD1Usage.guardLine) ? scheduledD1Usage.guardLine : null,
      detail: "The legacy scheduled Worker handler contains D1-backed operations without a verified in-code execution guard."
    });
  }
  return risks;
}

export function isRepositorySyntaxSourceFileName(name) {
  return typeof name === "string" && /\.(?:mjs|cjs|js|py|jsx|tsx|ts|mts|cts)$/i.test(name);
}
export function isRepositoryUnsupportedComponentSourceFileName(name) {
  return typeof name === "string" && /\.(?:vue|svelte|astro)$/i.test(name);
}

export function isRepositoryDockerfileName(name) {
  return typeof name === "string" &&
    /^(?:dockerfile(?:\.[^.\/]+)?|.+\.dockerfile)$/i.test(name);
}

export function collectRepositorySourceFiles(onReadError) {
  const found = [];
  const ignored = new Set([
    ".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor",
    ".venv", "venv", "__pycache__", ".pytest_cache", ".turbo", ".vercel",
    "build", "target", "out"
  ]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); }
    catch (error) { noteScanReadError(onReadError, path, "readdir_source_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && isRepositorySyntaxSourceFileName(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

export function collectRepositoryDockerfiles(onReadError) {
  const found = [];
  const ignored = new Set([
    ".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor",
    ".venv", "venv", "__pycache__", ".pytest_cache", ".turbo", ".vercel",
    "build", "target", "out"
  ]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); }
    catch (error) { noteScanReadError(onReadError, path, "readdir_dockerfile_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && isRepositoryDockerfileName(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

export function collectRepositoryUnsupportedSourceFiles(onReadError) {
  const found = [];
  const ignored = new Set([
    ".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor",
    ".venv", "venv", "__pycache__", ".pytest_cache", ".turbo", ".vercel",
    "build", "target", "out"
  ]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); }
    catch (error) { noteScanReadError(onReadError, path, "readdir_unsupported_source_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && isRepositoryUnsupportedComponentSourceFileName(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

function collectRepositoryHtmlFiles(onReadError) {
  const found = [];
  const ignored = new Set([".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor"]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); } catch (error) { noteScanReadError(onReadError, path, "readdir_html_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && /\.html?$/i.test(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

/** Extract inline executable scripts from HTML pages for syntax-only checks. */
function collectRepositoryStylesheetFiles(onReadError) {
  const found = [];
  const ignored = new Set([".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor"]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); } catch (error) { noteScanReadError(onReadError, path, "readdir_stylesheet_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && /\.css$/i.test(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

export function checkCssSourceSyntax(source = "") {
  const text = String(source);
  const stack = [];
  let quote = "";
  let escaped = false;
  let comment = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (comment) {
      if (char === "*" && next === "/") { comment = false; index += 1; }
      continue;
    }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (char === "\\") { escaped = true; continue; }
      if (char === quote) { quote = ""; continue; }
      if (char === "\n" || char === "\r") return { passed: false, detail: "newline_in_string" };
      continue;
    }
    if (char === "/" && next === "*") { comment = true; index += 1; continue; }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "{" || char === "(" || char === "[") {
      stack.push({ char, index });
      continue;
    }
    if (char === "}" || char === ")" || char === "]") {
      const expected = char === "}" ? "{" : char === ")" ? "(" : "[";
      const top = stack.pop();
      if (!top || top.char !== expected) {
        return { passed: false, detail: "unmatched_closing_" + (char === "}" ? "brace" : char === ")" ? "parenthesis" : "bracket") };
      }
    }
  }
  if (comment) return { passed: false, detail: "unterminated_comment" };
  if (quote) return { passed: false, detail: "unterminated_string" };
  if (stack.length) {
    const open = stack[stack.length - 1].char;
    return { passed: false, detail: open === "{" ? "unclosed_block" : open === "(" ? "unclosed_parenthesis" : "unclosed_bracket" };
  }
  return { passed: true, detail: null };
}

export function checkRepositoryCssSyntax(stylesheetFiles = [],
  readSource = path => readFileSync(path, "utf8"), onReadError) {
  const checks = [];
  for (const path of stylesheetFiles) {
    try {
      const result = checkCssSourceSyntax(readSource(path));
      checks.push({ path, ...result });
    } catch (error) {
      noteScanReadError(onReadError, path, "read_css_syntax_source", error);
      checks.push({ path, passed: false, detail: "unreadable_source", readError: true });
    }
  }
  return checks;
}

function stripCssComments(css = "") {
  const source = String(css);
  let output = "";
  let quote = "";
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      output += char;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      output += "  ";
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        output += source[index] === "\n" || source[index] === "\r" ? source[index] : " ";
        index += 1;
      }
      if (index < source.length) {
        output += "  ";
        index += 1;
      }
      continue;
    }
    output += char;
  }
  return output;
}

function isCssOffsetInsideString(source, offset) {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < offset; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
    } else if (char === "'" || char === '"') {
      quote = char;
    }
  }
  return Boolean(quote);
}

export function extractCssAssetReferences(stylesheetFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const references = [];
  for (const stylesheetPath of stylesheetFiles) {
    let css = "";
    try { css = readSource(stylesheetPath); } catch (error) { noteScanReadError(onReadError, stylesheetPath, "read_stylesheet", error); continue; }
    let index = 0;
    const patterns = [
      { kind: "url", expression: /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi },
      { kind: "import", expression: /@import\s+(?:"([^"]+)"|'([^']+)')/gi }
    ];
    const scanSource = stripCssComments(css);
    for (const pattern of patterns) {
      for (const match of scanSource.matchAll(pattern.expression)) {
        if (isCssOffsetInsideString(scanSource, match.index)) continue;
        const raw = String(match[1] ?? match[2] ?? match[3] ?? "").trim();
        if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.startsWith("#") || /^(?:var|none)\(/i.test(raw)) continue;
        const localPath = raw.split(/[?#]/, 1)[0].trim();
        if (!localPath) continue;
        index += 1;
        references.push({
          stylesheetPath,
          sourceFilePath: stylesheetPath.split("#inline-style", 1)[0],
          inlineStyleIndex: Number(/#inline-style(?:-attribute)?-(\d+)$/.exec(stylesheetPath)?.[1] || 0) || null,
          source: raw,
          referenceKind: pattern.kind,
          targetPath: localPath.startsWith("/")
            ? localPath.slice(1)
            : join(dirname(stylesheetPath.split("#inline-style", 1)[0]), localPath),
          index
        });
      }
    }
  }
  return references;
}


/** Extract inline style blocks and style attributes as CSS-only scan inputs. */
export function extractInlineHtmlStyles(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const styles = [];
  for (const pagePath of htmlFiles) {
    let html = "";
    try { html = readSource(pagePath); }
    catch (error) { noteScanReadError(onReadError, pagePath, "read_inline_html_styles", error); continue; }
    const staticHtml = maskHtmlRawTextElements(html, { preserveBlocks: ["style"] });
    let index = 0;
    for (const match of staticHtml.matchAll(/<style\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/style\s*>/gi)) {
      index += 1;
      styles.push({ path: pagePath + "#inline-style-" + index, source: match[2] || "" });
    }
    const attributeHtml = staticHtml.replace(/<style\b((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?<\/style\s*>/gi, " ");
    for (const match of attributeHtml.matchAll(/(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+))/gi)) {
      index += 1;
      styles.push({ path: pagePath + "#inline-style-attribute-" + index, source: match[1] ?? match[2] ?? match[3] ?? "" });
    }
  }
  return styles;
}

export function inspectCssAssetTargets(stylesheetFiles, readSource, fileExists = existsSync, onReadError) {
  return extractCssAssetReferences(stylesheetFiles, readSource, onReadError).map(reference => ({
    ...reference,
    present: fileExists(reference.targetPath)
  }));
}

function maskHtmlRawTextElements(html, options = {}) {
  const preserveBlocks = new Set(options.preserveBlocks || []);
  const preserveOpenings = new Set(options.preserveOpenings || []);
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, whole => " ".repeat(whole.length))
    .replace(/<(script|style|textarea|title)\b((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?(?:<\/\1\s*>|$)/gi,
      (whole, tag, attributes) => {
        const name = tag.toLowerCase();
        if (preserveBlocks.has(name)) return whole;
        if (preserveOpenings.has(name)) return "<" + tag + attributes + "></" + tag + ">";
        return " ";
      });
}

export function inspectHtmlStructure(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const result = { pagesChecked: 0, pagesWithStructuralErrors: [], unreadablePages: 0 };
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const optionalEndTags = new Set(["html", "head", "body", "p", "li", "dt", "dd", "option", "optgroup", "thead", "tbody", "tfoot", "tr", "td", "th"]);
  const closesP = new Set(["address", "article", "aside", "blockquote", "div", "dl", "fieldset", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
  for (const pagePath of htmlFiles) {
    let source;
    try { source = readSource(pagePath); }
    catch (error) {
      result.unreadablePages += 1;
      noteScanReadError(onReadError, pagePath, "read_html_structure", error);
      continue;
    }
    result.pagesChecked += 1;
    const html = maskHtmlRawTextElements(String(source));
    const stack = [];
    const errors = [];
    const pushError = (kind, tag, index, relatedTag = null) => {
      if (errors.length < 20) errors.push({ kind, tag, relatedTag, index,
        sourceSha256: createHash("sha256").update(String(source).slice(index, index + 160)).digest("hex") });
    };
    const closeOptional = tag => {
      const index = stack.map(item => item.tag).lastIndexOf(tag);
      if (index >= 0) stack.length = index;
    };
    const tokenPattern = /<(\/)?([a-z][a-z0-9:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    for (const match of html.matchAll(tokenPattern)) {
      const closing = Boolean(match[1]);
      const tag = match[2].toLowerCase();
      const attributes = match[3] || "";
      if (closing) {
        while (stack.length && stack[stack.length - 1].tag !== tag &&
            optionalEndTags.has(stack[stack.length - 1].tag)) stack.pop();
        const top = stack[stack.length - 1];
        if (top?.tag === tag) { stack.pop(); continue; }
        const ancestor = stack.map(item => item.tag).lastIndexOf(tag);
        if (ancestor >= 0) {
          for (const unclosed of stack.slice(ancestor + 1)) {
            if (!optionalEndTags.has(unclosed.tag)) {
              pushError("unclosed_element", unclosed.tag, unclosed.index, tag);
            }
          }
          pushError("misnested_closing_tag", tag, match.index, top?.tag || null);
          stack.length = ancestor;
        } else if (!optionalEndTags.has(tag)) {
          pushError("unmatched_closing_tag", tag, match.index);
        }
        continue;
      }
      if (tag === "p" || closesP.has(tag)) closeOptional("p");
      if (tag === "li") closeOptional("li");
      if (tag === "dt" || tag === "dd") { closeOptional("dt"); closeOptional("dd"); }
      if (tag === "option") closeOptional("option");
      if (tag === "optgroup") closeOptional("option");
      if (tag === "tr") closeOptional("tr");
      if (tag === "td" || tag === "th") { closeOptional("td"); closeOptional("th"); }
      if (voidTags.has(tag) || /\/\s*$/.test(attributes)) continue;
      stack.push({ tag, index: match.index });
    }
    for (const item of stack) {
      if (!optionalEndTags.has(item.tag)) pushError("unclosed_element", item.tag, item.index);
    }
    if (errors.length) result.pagesWithStructuralErrors.push({
      pagePath, count: errors.length, truncated: Math.max(0, errors.length - 20), errors
    });
  }
  return result;
}

function findHtmlAttribute(attributes, name) {
  const found = new RegExp("(?<![\\w:-])" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i")
    .exec(String(attributes || ""));
  return found ? { value: String(found[1] ?? found[2] ?? found[3] ?? "").trim() } : null;
}

export function inspectHtmlSemanticInventory(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const totals = {
    pagesChecked: 0, forms: 0, buttons: 0, inputs: 0, selects: 0, textareas: 0,
    controls: 0, controlsWithAccessibleName: 0, controlsWithoutAccessibleName: 0,
    ariaAttributes: 0, inlineEventHandlers: 0, duplicateIds: 0, labelsWithoutTarget: 0,
    unreadablePages: 0, hiddenControlsExcluded: 0, pagesWithUnnamedControls: []
  };
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  for (const pagePath of htmlFiles) {
    let html = "";
    try { html = readSource(pagePath); }
    catch (error) {
      totals.unreadablePages += 1;
      noteScanReadError(onReadError, pagePath, "read_html_semantics", error);
      continue;
    }
    totals.pagesChecked += 1;
    const staticHtml = maskHtmlRawTextElements(html, { preserveOpenings: ["textarea"] });
    const ids = new Map();
    const labelableIds = new Set();
    const labelTargets = new Set();
    const pendingLabels = [];
    const controls = [];
    const tags = /<(\/)?([a-z][a-z0-9:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    const hiddenAncestors = [];
    let labelDepth = 0;
    for (const match of staticHtml.matchAll(tags)) {
      const closing = Boolean(match[1]);
      const tag = match[2].toLowerCase();
      const rawAttributes = match[3] || "";
      if (closing) {
        const ancestorIndex = hiddenAncestors.map(item => item.tag).lastIndexOf(tag);
        if (ancestorIndex >= 0) hiddenAncestors.length = ancestorIndex;
        if (tag === "label" && labelDepth > 0) labelDepth -= 1;
        continue;
      }
      const attrs = new Map();
      const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+)))?/g;
      for (const attribute of rawAttributes.matchAll(attrPattern)) {
        const name = attribute[1].toLowerCase();
        if (name === "/") continue;
        attrs.set(name, String(attribute[2] ?? attribute[3] ?? attribute[4] ?? "").trim());
        if (name.startsWith("aria-")) totals.ariaAttributes += 1;
        if (/^on[a-z][a-z0-9_-]*$/i.test(name)) totals.inlineEventHandlers += 1;
      }
      const style = (attrs.get("style") || "").toLowerCase().replace(/\s+/g, "");
      const hiddenSelf = attrs.has("hidden") ||
        (attrs.get("aria-hidden") || "").toLowerCase() === "true" ||
        /(?:^|;)display:none(?:;|$)/.test(style) ||
        /(?:^|;)visibility:hidden(?:;|$)/.test(style);
      const hiddenByAncestor = hiddenAncestors.some(item => item.hidden);
      const id = attrs.get("id");
      if (id) {
        ids.set(id, (ids.get(id) || 0) + 1);
        const labelableTag = ["button", "fieldset", "input", "meter", "output", "progress", "select", "textarea"].includes(tag);
        const hiddenInput = tag === "input" && (attrs.get("type") || "").toLowerCase() === "hidden";
        if (labelableTag && !hiddenInput) labelableIds.add(id);
      }
      if (tag === "form") totals.forms += 1;
      if (tag === "button") totals.buttons += 1;
      if (tag === "input" || tag === "select" || tag === "textarea") {
        const inputTypeHidden = tag === "input" && (attrs.get("type") || "").toLowerCase() === "hidden";
        if (hiddenSelf || hiddenByAncestor || inputTypeHidden) {
          totals.hiddenControlsExcluded += 1;
        } else {
          if (tag === "input") totals.inputs += 1;
          else totals[tag === "select" ? "selects" : "textareas"] += 1;
          totals.controls += 1;
          controls.push({
            controlIndex: controls.length + 1,
            tag,
            id: id || null,
            type: attrs.get("type") || null,
            name: attrs.get("name") || null,
            placeholder: attrs.get("placeholder") || null,
            ariaLabel: attrs.get("aria-label") || null,
            ariaLabelledBy: attrs.get("aria-labelledby") || null,
            title: attrs.get("title") || null,
            sourceSha256: createHash("sha256").update(match[0]).digest("hex"),
            namedByAttribute: Boolean(attrs.get("aria-label") || attrs.get("title")),
            labelledByIds: (attrs.get("aria-labelledby") || "").split(/\s+/).filter(Boolean),
            insideLabel: labelDepth > 0
          });
        }
      }
      if (tag === "label") {
        const target = attrs.get("for");
        if (target) {
          labelTargets.add(target);
          pendingLabels.push(target);
        } else labelDepth += 1;
      }
      if (!voidTags.has(tag) && !/\/\s*$/.test(rawAttributes)) {
        hiddenAncestors.push({ tag, hidden: hiddenSelf || hiddenByAncestor });
      }
    }
    for (const target of pendingLabels) {
      if (!labelableIds.has(target)) totals.labelsWithoutTarget += 1;
    }
    let unnamedControlsOnPage = 0;
    const unnamedControlEvidence = [];
    for (const control of controls) {
      const named = control.namedByAttribute || control.insideLabel ||
        control.labelledByIds.some(target => ids.has(target)) || (control.id && labelTargets.has(control.id));
      if (named) totals.controlsWithAccessibleName += 1;
      else {
        totals.controlsWithoutAccessibleName += 1;
        unnamedControlsOnPage += 1;
        unnamedControlEvidence.push({
          controlIndex: control.controlIndex, tag: control.tag, id: control.id,
          type: control.type, name: control.name, placeholder: control.placeholder,
          ariaLabel: control.ariaLabel, ariaLabelledBy: control.ariaLabelledBy,
          title: control.title, sourceSha256: control.sourceSha256
        });
      }
    }
    if (unnamedControlsOnPage > 0) totals.pagesWithUnnamedControls.push({
      pagePath, count: unnamedControlsOnPage, controls: unnamedControlEvidence
    });
    for (const count of ids.values()) if (count > 1) totals.duplicateIds += 1;
  }
  return totals;
}
export function extractExternalHtmlScripts(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const scripts = [];
  for (const pagePath of htmlFiles) {
    let html = "";
    try { html = readSource(pagePath); } catch (error) { noteScanReadError(onReadError, pagePath, "read_html_external_scripts", error); continue; }
    let index = 0;
    const scriptOpenings = maskHtmlRawTextElements(html, { preserveOpenings: ["script"] });
    for (const match of scriptOpenings.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
      const attributes = match[1] || "";
      const srcAttribute = findHtmlAttribute(attributes, "src");
      if (!srcAttribute) continue;
      const src = srcAttribute.value;
      if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//") || src.startsWith("#")) continue;
      const localPath = src.split(/[?#]/, 1)[0];
      if (!localPath) continue;
      index += 1;
      scripts.push({
        pagePath,
        source: src,
        targetPath: localPath.startsWith("/")
          ? localPath.slice(1)
          : join(dirname(pagePath), localPath),
        index
      });
    }
  }
  return scripts;
}

export function inspectExternalHtmlScriptTargets(htmlFiles, readSource, fileExists = existsSync, onReadError) {
  return extractExternalHtmlScripts(htmlFiles, readSource, onReadError).map(script => ({
    ...script,
    present: fileExists(script.targetPath)
  }));
}

/** Extract local image, media, icon, stylesheet, manifest and srcset targets from HTML. */
export function extractHtmlMediaReferences(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const references = [];
  const allowedLinkRels = new Set(["stylesheet", "icon", "apple-touch-icon", "manifest", "preload"]);
  for (const pagePath of htmlFiles) {
    let html = "";
    try { html = readSource(pagePath); } catch (error) { noteScanReadError(onReadError, pagePath, "read_html_media", error); continue; }
    // Only inspect static HTML: markup-like strings in inline JavaScript and
    // commented-out examples are not real DOM asset references.
    const staticHtml = maskHtmlRawTextElements(html);
    let index = 0;
    for (const match of staticHtml.matchAll(/<(img|source|video|audio|track|link)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
      const tag = match[1].toLowerCase();
      const attributes = match[2] || "";
      const readAttr = name => findHtmlAttribute(attributes, name)?.value || "";
      if (tag === "link") {
        const rels = readAttr("rel").toLowerCase().split(/\s+/);
        if (!rels.some(rel => allowedLinkRels.has(rel))) continue;
      }
      const candidates = [];
      for (const attr of (tag === "img" ? ["src", "srcset"] :
        tag === "source" ? ["src", "srcset"] :
        tag === "video" ? ["src", "poster"] :
        tag === "link" ? ["href"] : ["src"])) {
        const value = readAttr(attr);
        if (!value) continue;
        if (attr === "srcset") {
          for (const item of value.split(",")) {
            const url = item.trim().split(/\s+/, 1)[0];
            if (url) candidates.push({ attribute: attr, source: url });
          }
        } else candidates.push({ attribute: attr, source: value });
      }
      for (const candidate of candidates) {
        const raw = candidate.source;
        if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.startsWith("#")) continue;
        const localPath = raw.split(/[?#]/, 1)[0].trim();
        if (!localPath) continue;
        index += 1;
        references.push({
          pagePath, tag, attribute: candidate.attribute, source: raw,
          targetPath: localPath.startsWith("/") ? localPath.slice(1) : join(dirname(pagePath), localPath),
          index
        });
      }
    }
  }
  return references;
}

export function inspectHtmlMediaTargets(htmlFiles, readSource, fileExists = existsSync, onReadError) {
  return extractHtmlMediaReferences(htmlFiles, readSource, onReadError).map(reference => ({
    ...reference, present: fileExists(reference.targetPath)
  }));
}

export function extractInlineHtmlScripts(htmlFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const scripts = [];
  for (const path of htmlFiles) {
    let html = "";
    try { html = readSource(path); } catch (error) { noteScanReadError(onReadError, path, "read_inline_html_scripts", error); continue; }
    let index = 0;
    const scriptBlocks = maskHtmlRawTextElements(html, { preserveBlocks: ["script"] });
    for (const match of scriptBlocks.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi)) {
      const attributes = match[1] || "";
      const source = match[2] || "";
      if (findHtmlAttribute(attributes, "src") || !source.trim()) continue;
      index += 1;
      scripts.push({
        path: path + "#inline-script-" + index,
        pagePath: path,
        scriptIndex: index,
        source,
        sourceSha256: createHash("sha256").update(source).digest("hex"),
        module: findHtmlAttribute(attributes, "type")?.value.toLowerCase() === "module"
      });
    }
  }
  return scripts;
}

/**
 * Parse many JavaScript sources in one Node process instead of spawning
 * \`node --check\` once per file. Module and CommonJS parsing stay distinct.
 */
function checkJavaScriptSourceBatch(sources = []) {
  if (!sources.length) return [];
  const parser = [
    "const vm = require('node:vm');",
    "const files = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));",
    "const checks = files.map(file => {",
    "  try {",
    "    if (file.module) new vm.SourceTextModule(file.source, { identifier: file.path });",
    "    else new vm.Script(file.source, { filename: file.path });",
    "    return { path: file.path, passed: true };",
    "  } catch (error) {",
    "    return { path: file.path, passed: false, detail: String(error?.message || error).replace(/\\s+/g, ' ').slice(0, 180) };",
    "  }",
    "});",
    "process.stdout.write(JSON.stringify(checks));"
  ].join("\n");
  const output = execFileSync(process.execPath,
    ["--no-warnings", "--experimental-vm-modules", "-e", parser], {
      input: JSON.stringify(sources), encoding: "utf8", timeout: 60000,
      maxBuffer: 8 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
    });
  return JSON.parse(output);
}

function checkPythonSourceBatch(sources = []) {
  if (!sources.length) return [];
  const parser = [
    "import ast, json, sys",
    "files = json.load(sys.stdin)",
    "checks = []",
    "for item in files:",
    "    try:",
    "        ast.parse(item['source'], filename=item['path'])",
    "        checks.append({'path': item['path'], 'passed': True})",
    "    except Exception as error:",
    "        checks.append({'path': item['path'], 'passed': False, 'detail': str(error).replace('\\n', ' ')[:180]})",
    "json.dump(checks, sys.stdout)"
  ].join("\n");
  const output = execFileSync("python3", ["-c", parser], {
    input: JSON.stringify(sources), encoding: "utf8", timeout: 60000,
    maxBuffer: 8 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
  });
  return JSON.parse(output);
}

export function checkTypeScriptSourceBatch(sources = [], {
  image = process.env.MEHRAN_REPAIR_DOCKER_IMAGE
} = {}) {
  if (!sources.length) return [];
  const languageFor = path => /\.tsx$/i.test(path) ? "tsx" : (/\.jsx$/i.test(path) ? "jsx" : "typescript");
  const failed = (items, detail) => items.map(item => ({
    path: item.path, language: languageFor(item.path), passed: false,
    validationUnavailable: true,
    detail: String(detail).replace(/\s+/g, " ").slice(0, 180)
  }));
  if (typeof image !== "string" || !image.trim()) {
    return failed(sources, "typescript_syntax_validator_image_missing");
  }
  const parser = [
    "import ts from '/opt/mehran-tools/node_modules/typescript/lib/typescript.js';",
    "import { readFileSync } from 'node:fs';",
    "const files = JSON.parse(readFileSync(0, 'utf8'));",
    "const checks = files.map(file => {",
    "  const extension = file.path.slice(file.path.lastIndexOf('.')).toLowerCase();",
    "  const kind = extension === '.tsx' ? ts.ScriptKind.TSX : extension === '.jsx' ? ts.ScriptKind.JSX : ts.ScriptKind.TS;",
    "  const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, kind);",
    "  if (!source.parseDiagnostics.length) return { path: file.path, passed: true };",
    "  const detail = source.parseDiagnostics.slice(0, 5).map(d => {",
    "    const p = source.getLineAndCharacterOfPosition(d.start || 0);",
    "    return (p.line + 1) + ':' + (p.character + 1) + ' ' + ts.flattenDiagnosticMessageText(d.messageText, ' ');",
    "  }).join('; ');",
    "  return { path: file.path, passed: false, detail };",
    "});",
    "process.stdout.write(JSON.stringify(checks));"
  ].join("\n");
  const results = new Map();
  const validateBatch = batch => {
    if (!batch.length) return;
    try {
      const output = execFileSync("docker", [
        "run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "32", "--memory", "512m",
        "--cpus", "1", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=16m",
        image, "node", "--input-type=module", "-e", parser
      ], {
        input: JSON.stringify(batch), encoding: "utf8", timeout: 60000,
        maxBuffer: 8 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
      });
      const parsed = JSON.parse(output);
      const byPath = new Map(parsed.map(item => [item.path, item]));
      for (const item of batch) {
        const result = byPath.get(item.path);
        results.set(item.path, result
          ? { ...result, language: languageFor(item.path) }
          : { path: item.path, language: languageFor(item.path), passed: false,
              detail: "typescript_syntax_result_missing" });
      }
    } catch (error) {
      for (const item of failed(batch, "typescript_syntax_validator_failed: " +
        String(error?.stderr || error?.message || error).slice(0, 180))) {
        results.set(item.path, item);
      }
    }
  };
  let batch = [];
  let batchBytes = 0;
  for (const item of sources) {
    const bytes = Buffer.byteLength(item.source, "utf8");
    if (bytes > 512 * 1024) {
      results.set(item.path, failed([item], "typescript_source_exceeds_512kb_validation_limit")[0]);
      continue;
    }
    if (batch.length >= 64 || batchBytes + bytes > 4 * 1024 * 1024) {
      validateBatch(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(item);
    batchBytes += bytes;
  }
  validateBatch(batch);
  return sources.map(item => results.get(item.path) || {
    path: item.path, language: languageFor(item.path), passed: false,
    detail: "typescript_syntax_result_missing"
  });
}

export function checkRepositorySourceSyntax(
  sourceFiles = [],
  readSource = path => readFileSync(path, "utf8"),
  onReadError,
  { typeScriptSourceBatch = checkTypeScriptSourceBatch } = {}
) {
  const javascript = [];
  const python = [];
  const typescript = [];
  const checks = [];
  for (const path of sourceFiles) {
    try {
      const item = { path, source: readSource(path) };
      if (/\.py$/i.test(path)) python.push(item);
      else if (/\.(?:jsx|tsx|ts|mts|cts)$/i.test(path)) typescript.push(item);
      else javascript.push({ ...item, module: /\.mjs$/i.test(path) || (/\.js$/i.test(path) && /^\s*(?:import\s+(?:[\w*{]|["'])|export\s+)/m.test(item.source)) });
    } catch (error) {
      noteScanReadError(onReadError, path, "read_source_syntax", error);
      const language = /\.py$/i.test(path) ? "python"
        : /\.tsx$/i.test(path) ? "tsx"
          : /\.jsx$/i.test(path) ? "jsx"
            : /\.(?:ts|mts|cts)$/i.test(path) ? "typescript" : "javascript";
      checks.push({ path, language, passed: false,
        detail: String(error?.message || error).replace(/\s+/g, " ").slice(0, 180) });
    }
  }
  const jsChecks = checkJavaScriptSourceBatch(javascript);
  const pyChecks = checkPythonSourceBatch(python);
  const tsChecks = typeScriptSourceBatch(typescript);
  for (const check of jsChecks) checks.push({ ...check, language: javascript.find(item => item.path === check.path)?.module ? "javascript_module" : "javascript" });
  for (const check of pyChecks) checks.push({ ...check, language: "python" });
  checks.push(...tsChecks);
  const order = new Map(sourceFiles.map((path, index) => [path, index]));
  return checks.sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0));
}
function checkInlineHtmlScriptSyntax(scripts, findings) {
  if (!scripts.length) return [];
  const checks = checkJavaScriptSourceBatch(scripts.map(script => ({
    path: script.path, source: script.source, module: script.module === true
  })));
  return checks.map(check => {
    const script = scripts.find(item => item.path === check.path);
    const language = script?.module ? "javascript_module" : "javascript";
    if (!check.passed) addFinding(findings, "high", "embedded_html_script_syntax_invalid",
      script.path + ": " + check.detail, {
        targetPath: script.pagePath,
        inlineScriptIndex: script.scriptIndex,
        inlineScriptSha256: script.sourceSha256,
        scriptModule: script.module === true
      });
    return { ...check, language };
  });
}

export function inspectWorkflowYamlSyntax(workflowFiles, parseSource = source =>
  execFileSync("ruby", ["-e", "require 'yaml'; YAML.parse(STDIN.read)"], {
    input: source, encoding: "utf8", timeout: 15000,
    stdio: ["pipe", "pipe", "pipe"]
  })
) {
  return workflowFiles.map(({ path, source }) => {
    try {
      parseSource(source, path);
      return { path, passed: true };
    } catch (error) {
      return {
        path, passed: false,
        detail: String(error?.stderr || error?.message || "workflow_yaml_parse_failed")
          .replace(/\s+/g, " ").slice(0, 180)
      };
    }
  });
}


function extractWorkflowRunScripts(source = "") {
  const ruby = [
    "require 'yaml'",
    "require 'json'",
    "workflow = YAML.safe_load(STDIN.read, permitted_classes: [], permitted_symbols: [], aliases: true)",
    "jobs = workflow.is_a?(Hash) ? workflow['jobs'] : {}",
    "jobs = {} unless jobs.is_a?(Hash)",
    "scripts = []",
    "actions = []",
    "trigger_config = workflow.is_a?(Hash) ? (workflow['on'] || workflow[true]) : nil",
    "events = trigger_config.is_a?(Hash) ? trigger_config.keys.map(&:to_s) : (trigger_config.is_a?(Array) ? trigger_config.map(&:to_s) : (trigger_config.is_a?(String) ? [trigger_config] : []))",
    "workflow_permissions = workflow.is_a?(Hash) ? workflow['permissions'] : nil",
    "job_permissions = jobs.filter_map { |job_name, job| [job_name.to_s, job['permissions']] if job.is_a?(Hash) && job.key?('permissions') }",
    "job_conditions = jobs.map { |job_name, job| [job_name.to_s, job.is_a?(Hash) ? job['if'].to_s : ''] }",
    "jobs.each do |job_name, job|",
    "  next unless job.is_a?(Hash)",
    "  if job['uses'].is_a?(String)",
    "    actions << { job: job_name.to_s, step: '<job>', uses: job['uses'] }",
    "  end",
    "  Array(job['steps']).each_with_index do |step, index|",
    "    next unless step.is_a?(Hash)",
    "    if step['uses'].is_a?(String)",
    "      actions << { job: job_name.to_s, step: (step['name'] || \"step-#{index + 1}\").to_s, uses: step['uses'] }",
    "    end",
    "    next unless step['run'].is_a?(String)",
    "    runner = job['runs-on']",
    "    shell = step['shell']",
    "    shell ||= (runner.to_s.match?(/windows/i) ? 'pwsh' : 'bash')",
    "    scripts << { job: job_name.to_s, step: (step['name'] || \"step-#{index + 1}\").to_s, shell: shell.to_s, script: step['run'] }",
    "  end",
    "end",
    "STDOUT.write(JSON.generate({ scripts: scripts, actions: actions, security: { events: events, workflow_permissions: workflow_permissions, job_permissions: job_permissions, job_conditions: job_conditions } }))"
  ].join("; ");
  const result = spawnSync("ruby", ["-e", ruby], {
    input: String(source), encoding: "utf8", timeout: 15000,
    maxBuffer: 4 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
  });
  if (result.error || result.status !== 0) {
    return { available: false, detail: String(result.stderr || result.error?.message || "workflow_run_script_extraction_failed").replace(/\s+/g, " ").slice(0, 180) };
  }
  try {
    const parsed = JSON.parse(result.stdout || "{}");
    const scripts = Array.isArray(parsed) ? parsed : parsed.scripts;
    const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
    const security = parsed.security && typeof parsed.security === "object" ? parsed.security : null;
    return Array.isArray(scripts)
      ? { available: true, scripts, actions, security }
      : { available: false, detail: "workflow_run_script_extraction_invalid_result" };
  } catch (error) {
    return { available: false, detail: String(error?.message || "workflow_run_script_json_invalid").slice(0, 180) };
  }
}

/** Syntax-check workflow run blocks without executing them. */
export function inspectWorkflowRunScriptSyntax(workflowFiles, {
  extractScripts = extractWorkflowRunScripts,
  validateScript = (script, shell) => {
    const executable = shell === "sh" ? "sh" : "bash";
    const result = spawnSync(executable, ["-n"], {
      input: String(script), encoding: "utf8", timeout: 10000,
      maxBuffer: 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
    });
    if (result.error || result.status !== 0) {
      return { passed: false, detail: String(result.stderr || result.error?.message || "shell_syntax_check_failed").replace(/\s+/g, " ").slice(0, 180) };
    }
    return { passed: true };
  }
} = {}) {
  const checks = [];
  for (const { path, source } of Array.isArray(workflowFiles) ? workflowFiles : []) {
    let extracted;
    try { extracted = extractScripts(source, path); }
    catch (error) { extracted = { available: false, detail: String(error?.message || "workflow_run_script_extraction_failed") }; }
    if (!extracted || extracted.available !== true || !Array.isArray(extracted.scripts)) {
      checks.push({ path, job: "", step: "", shell: "", passed: false, unavailable: true, detail: String(extracted?.detail || "workflow_run_script_extraction_unavailable").slice(0, 180) });
      continue;
    }
    for (const item of extracted.scripts) {
      const requestedShell = String(item?.shell || "").trim();
      const shell = requestedShell.split(/\s+/)[0].toLowerCase();
      if (shell !== "bash" && shell !== "sh") {
        checks.push({ path, job: String(item?.job || ""), step: String(item?.step || ""), shell: requestedShell, passed: false, unavailable: true, detail: "unsupported_workflow_shell:" + (requestedShell || "unspecified") });
        continue;
      }
      let result;
      try { result = validateScript(String(item?.script || ""), shell, item); }
      catch (error) { result = { passed: false, detail: String(error?.message || "shell_syntax_check_failed") }; }
      checks.push({
        path, job: String(item?.job || ""), step: String(item?.step || ""), shell,
        passed: result?.passed === true,
        ...(result?.passed === true ? {} : {
          ...(result?.unavailable === true ? { unavailable: true } : {}),
          detail: String(result?.detail || "shell_syntax_check_failed").replace(/\s+/g, " ").slice(0, 180)
        })
      });
    }
  }
  return checks;
}


/**
 * Audit external GitHub Actions and reusable workflows for immutable refs.
 * Local actions and Docker container actions do not use Git ref pinning.
 */
export function inspectWorkflowActionReferences(workflowFiles, {
  extractReferences = extractWorkflowRunScripts
} = {}) {
  const findings = [];
  for (const { path, source } of Array.isArray(workflowFiles) ? workflowFiles : []) {
    let extracted;
    try { extracted = extractReferences(source, path); }
    catch (error) {
      extracted = { available: false, detail: String(error?.message || "workflow_action_reference_extraction_failed") };
    }
    if (!extracted || extracted.available !== true || !Array.isArray(extracted.actions)) {
      findings.push({
        path, job: "", step: "", uses: "", unavailable: true,
        detail: String(extracted?.detail || "workflow_action_reference_extraction_unavailable").slice(0, 180)
      });
      continue;
    }
    for (const action of extracted.actions) {
      const uses = String(action?.uses || "").trim();
      if (!uses || uses.startsWith("./") || uses.startsWith("docker://")) continue;
      const at = uses.lastIndexOf("@");
      const ref = at >= 0 ? uses.slice(at + 1) : "";
      if (/^[a-f0-9]{40}$/i.test(ref)) continue;
      findings.push({
        path,
        job: String(action?.job || ""),
        step: String(action?.step || ""),
        uses,
        pinned: false,
        detail: at < 0 ? "external_action_reference_missing_ref" : "external_action_reference_not_full_commit_sha"
      });
    }
  }
  return findings;
}

/**
 * Inspect workflow triggers and token permissions without assuming repository
 * default-token settings. Risky combinations are surfaced for manual review;
 * this audit never edits workflows or authorizes repair targets.
 */
export function inspectWorkflowSecurityExposure(workflowFiles, {
  extractPosture = extractWorkflowRunScripts
} = {}) {
  const findings = [];
  const hasWritePermission = permissions => {
    if (permissions === "write-all") return true;
    if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return false;
    return Object.entries(permissions).some(([scope, access]) =>
      (scope === "*" || /^[a-z][a-z-]*$/.test(scope)) && String(access).toLowerCase() === "write");
  };
  const hasWriteAll = permissions => permissions === "write-all";
  for (const { path, source } of Array.isArray(workflowFiles) ? workflowFiles : []) {
    let extracted;
    try { extracted = extractPosture(source, path); }
    catch (error) {
      extracted = { available: false, detail: String(error?.message || "workflow_security_extraction_failed") };
    }
    const posture = extracted?.security;
    if (extracted?.available !== true || !posture || !Array.isArray(posture.events)) {
      findings.push({
        path, unavailable: true,
        detail: String(extracted?.detail || "workflow_security_posture_unavailable").slice(0, 180)
      });
      continue;
    }
    const events = posture.events.map(value => String(value).toLowerCase());
    const untrustedRunExpression = /\$\{\{\s*[^}]*\b(?:github\.event\.pull_request\.(?:title|body|head\.ref|head\.label)|github\.event\.issue\.(?:title|body)|github\.event\.comment\.body|github\.event\.review\.body|github\.event\.discussion\.(?:title|body)|github\.event\.workflow_run\.head_branch|github\.head_ref)\b[^}]*\}\}/gi;
    for (const script of Array.isArray(extracted.scripts) ? extracted.scripts : []) {
      const matches = [...String(script?.script || "").matchAll(untrustedRunExpression)];
      if (matches.length) {
        findings.push({
          path, code: "workflow_untrusted_event_expression_in_run",
          job: String(script?.job || ""), step: String(script?.step || ""),
          events, manualReviewRequired: true,
          detail: "A run: script directly interpolates pull-request, issue, comment, review, discussion, or workflow-run data into shell source; pass untrusted values through environment variables and quote them."
        });
      }
    }
    const workflowPermissions = posture.workflow_permissions;
    const jobPermissions = Array.isArray(posture.job_permissions) ? posture.job_permissions : [];
    const jobConditions = Array.isArray(posture.job_conditions) ? posture.job_conditions : [];
    for (const [job, permissions] of jobPermissions) {
      if (hasWriteAll(permissions)) {
        findings.push({
          path, code: "workflow_job_write_all_permissions",
          job: String(job || ""), events, manualReviewRequired: true,
          detail: "This job grants write-all token permissions; declare only the minimum required permission scopes at job level."
        });
      }
    }
    if (events.includes("pull_request_target")) {
      const grantsWrite = hasWritePermission(workflowPermissions) ||
        jobPermissions.some(([, permissions]) => hasWritePermission(permissions));
      findings.push({
        path,
        code: grantsWrite
          ? "workflow_pull_request_target_write_permissions_requires_review"
          : "workflow_pull_request_target_requires_review",
        events, manualReviewRequired: true,
        detail: grantsWrite
          ? "pull_request_target combines base-repository trust with write-capable token permissions; review checkout refs, expressions, and every executed pull-request-controlled input."
          : "pull_request_target runs with base-repository trust; review checkout refs, expressions, and all executed pull-request content."
      });
    }
    if (events.includes("workflow_run") &&
        (hasWritePermission(workflowPermissions) ||
         jobPermissions.some(([, permissions]) => hasWritePermission(permissions)))) {
      findings.push({
        path, code: "workflow_run_write_permissions_requires_review",
        events, manualReviewRequired: true,
        detail: "workflow_run combined with explicit write permissions requires review of artifact and cross-workflow trust boundaries."
      });
    }
    if (events.includes("workflow_run")) {
      const explicitJobPermissions = new Map(jobPermissions);
      for (const [job, condition] of jobConditions) {
        const effectivePermissions = explicitJobPermissions.has(job)
          ? explicitJobPermissions.get(job) : workflowPermissions;
        if (!hasWritePermission(effectivePermissions)) continue;
        const sourceGate = String(condition || "").replace(/\\s+/g, " ");
        const hasWorkflowIdentity = /github\\.event\\.workflow_run\\.workflow_id\\s*==\\s*\\d+/.test(sourceGate);
        const hasMainBranchGate = /github\\.event\\.workflow_run\\.head_branch\\s*==\\s*['"]main['"]/.test(sourceGate);
        const hasSameRepositoryGate = /github\\.event\\.workflow_run\\.head_repository\\.full_name\\s*==\\s*github\\.repository/.test(sourceGate);
        if (!hasWorkflowIdentity || !hasMainBranchGate || !hasSameRepositoryGate) {
          findings.push({
            path, code: "workflow_run_write_permissions_missing_trusted_source_gate",
            job: String(job || ""), events, manualReviewRequired: true,
            detail: "This write-capable workflow_run job does not require the exact trusted upstream workflow ID, main-branch source, and same-repository head. Gate all three before granting write permissions."
          });
        }
      }
    }
    if (hasWriteAll(workflowPermissions)) {
      findings.push({
        path, code: "workflow_write_all_permissions",
        manualReviewRequired: true,
        detail: "Workflow or job grants write-all permissions instead of enumerating the minimum required scopes."
      });
    }
  }
  return findings;
}

export function collectWorkflowFiles(
  onReadError,
  dir = ".github/workflows",
  readDirectory = path => readdirSync(path),
  readSource = path => readFileSync(path, "utf8")
) {
  if (!existsSync(dir)) {
    noteScanReadError(onReadError, dir, "workflow_directory_missing", "directory_missing");
    return [];
  }
  let names;
  try {
    names = readDirectory(dir).filter(name => /\.ya?ml$/i.test(name)).sort();
  } catch (error) {
    noteScanReadError(onReadError, dir, "read_workflow_inventory", error);
    return [];
  }
  const files = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      files.push({ path, source: readSource(path) });
    } catch (error) {
      noteScanReadError(onReadError, path, "read_workflow_source", error);
    }
  }
  return files;
}

/** Inventory every repository YAML configuration, not only Actions workflows. */
export function collectRepositoryYamlFiles(
  onReadError,
  readSource = path => readFileSync(path, "utf8")
) {
  const found = [];
  const ignored = new Set([
    ".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor",
    ".venv", "venv", "__pycache__", ".pytest_cache", ".turbo", ".vercel",
    "build", "target", "out"
  ]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); }
    catch (error) { noteScanReadError(onReadError, path, "readdir_yaml_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        try { found.push({ path: child, source: readSource(child) }); }
        catch (error) { noteScanReadError(onReadError, child, "read_yaml_source", error); }
      }
    }
  };
  visit(".");
  return [...new Map(found.map(item => [item.path, item])).values()]
    .sort((left, right) => left.path.localeCompare(right.path));
}

function collectRepositoryJsonFiles(onReadError) {
  const found = [];
  const ignored = new Set([".git", "node_modules", "dist", "coverage", ".next", ".cache", "vendor"]);
  const visit = path => {
    let entries = [];
    try { entries = readdirSync(path, { withFileTypes: true }); }
    catch (error) { noteScanReadError(onReadError, path, "readdir_json_directory", error); return; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && /\.jsonc?$/i.test(entry.name)) found.push(child);
    }
  };
  visit(".");
  return [...new Set(found)].sort();
}

export function inspectRepositoryJsonFiles(jsonFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  return jsonFiles.map(path => {
    let source = "";
    try { source = readSource(path); }
    catch (error) {
      noteScanReadError(onReadError, path, "read_json_source", error);
      return { path, passed: false, reason: "unreadable" };
    }
    try {
      if (/\.jsonc$/i.test(path)) parseJsoncSource(source);
      else JSON.parse(source);
      return { path, passed: true };
    } catch (error) {
      return {
        path, passed: false, reason: "invalid_json",
        detail: String(error?.message || "json_parse_failed").replace(/\s+/g, " ").slice(0, 180)
      };
    }
  });
}

export function inspectQueueIntegrity(findings = [], root = "intelligence/github-native", maxEntries = Number.POSITIVE_INFINITY, onReadError, readSource = path => readFileSync(path, "utf8")) {
  const result = {
    queued: 0, awaiting_merge: 0, completed: 0, failed: 0,
    malformed: [], unreadable: [], statusMismatches: [], truncated: []
  };
  for (const status of ["queue", "awaiting_merge", "completed", "failed"]) {
    const dir = join(root, status);
    if (!existsSync(dir)) continue;
    let names = [];
    try { names = readdirSync(dir).filter(name => name.endsWith(".json")).sort(); }
    catch (error) {
      addFinding(findings, "high", "queue_directory_unreadable", status + ": " + error.message, { evidencePath: dir });
      continue;
    }
    result[status === "queue" ? "queued" : status] += names.length;
    if (names.length > maxEntries) {
      result.truncated.push({ status, discovered: names.length, checked: maxEntries });
      addFinding(findings, "high", "queue_scan_limit_exceeded",
        status + " contains " + names.length + " mission files; only " + maxEntries + " were checked.",
        { targetPath: "scripts/intelligence-github-native-queue.mjs", evidencePath: dir });
    }
    for (const name of names.slice(0, maxEntries)) {
      let source;
      try { source = readSource(join(dir, name)); }
      catch (error) {
        const item = { path: join(dir, name), operation: "read_queue_mission", error: String(error?.message || error) };
        result.unreadable.push(status + "/" + name);
        if (typeof onReadError === "function") onReadError(item);
        addFinding(findings, "high", "queue_mission_unreadable", status + "/" + name, { evidencePath: join(dir, name) });
        continue;
      }
      let value;
      try { value = JSON.parse(source); } catch { value = null; }
      if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.id !== "string") {
        result.malformed.push(status + "/" + name);
        continue;
      }
      const expected = status === "queue" ? "queued" : status;
      if (value.status !== expected) result.statusMismatches.push(status + "/" + name);
    }
  }
  if (result.malformed.length) addFinding(findings, "high", "queue_json_corrupt", result.malformed.slice(0, 5).join(","), { evidencePaths: result.malformed.slice(0, 20).map(path => join(root, path)) });
  if (result.statusMismatches.length) addFinding(findings, "medium", "queue_status_mismatch", result.statusMismatches.slice(0, 5).join(","), { evidencePaths: result.statusMismatches.slice(0, 20).map(path => join(root, path)) });
  return result;
}

/**
 * Return structured findings for files containing exactly one standalone
 * debugger statement. Inline expressions, comments, and multiple statements
 * are intentionally ignored.
 */
export function findStandaloneDebuggerStatements(sourceFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const findings = [];
  for (const path of sourceFiles) {
    if (!isAllowedPatchPath(path) || isTestSourcePath(path)) continue;
    let source = "";
    try { source = readSource(path); } catch (error) { noteScanReadError(onReadError, path, "read_debugger_scan_source", error); continue; }
    const debuggerLines = String(source).split("\n")
      .filter(line => /^[\t ]*debugger;?[\t ]*$/.test(line));
    if (debuggerLines.length === 1) findings.push({ targetPath: path });
  }
  return findings;
}

/** Detect exactly one simple standalone console call per method in an allowlisted source file. */
export function findSingleStandaloneConsoleStatements(sourceFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const findings = [];
  const methods = ["debug", "log", "info", "warn", "error"];
  for (const path of sourceFiles) {
    if (!isAllowedPatchPath(path) || isTestSourcePath(path)) continue;
    let source = "";
    try { source = readSource(path); }
    catch (error) { noteScanReadError(onReadError, path, "read_console_statement_scan_source", error); continue; }
    const lines = String(source).split("\n");
    for (const method of methods) {
      const pattern = new RegExp("^[\\t ]*console\\." + method + "\\([^()\\r\\n]*\\);?[\\t ]*$");
      const matches = lines.filter(line => pattern.test(line));
      if (matches.length === 1) {
        findings.push({ targetPath: path, method, code: "single_standalone_console_" + method });
      }
    }
  }
  return findings;
}

/** Backward-compatible debug-only scanner export. */
export function findSingleStandaloneConsoleDebugStatements(sourceFiles, readSource, onReadError) {
  return findSingleStandaloneConsoleStatements(sourceFiles, readSource, onReadError)
    .filter(finding => finding.method === "debug")
    .map(({ targetPath }) => ({ targetPath }));
}

/** Detect a single trailing-whitespace line in one allowlisted source file. */
export function findSingleTrailingWhitespaceLines(sourceFiles, readSource = path => readFileSync(path, "utf8"), onReadError) {
  const findings = [];
  for (const path of sourceFiles) {
    if (!isAllowedPatchPath(path) || isTestSourcePath(path)) continue;
    let source = "";
    try { source = readSource(path); }
    catch (error) { noteScanReadError(onReadError, path, "read_whitespace_scan_source", error); continue; }
    const lines = String(source).split("\n");
    const matches = lines.filter(line => /[^\t ][\t ]+$/.test(line));
    if (matches.length === 1) findings.push({ targetPath: path });
  }
  return findings;
}

/** Resolve explicit Python relative imports without importing or executing modules. */
/** True only for application source files eligible for diagnostic repair routing. */
export function isAllowedDiagnosticSourcePath(path) {
  // Keep ordinary diagnostic admission aligned with the ordinary AI patch allowlist.
  // The exact recovery lane is admitted separately by resolveConfirmedGithubNativeDiagnostic.
  return typeof path === "string" &&
    /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/i.test(path) &&
    isAllowedAIPatchTarget(path);
}

/** Import diagnostics cover every scanned application source; repair eligibility stays separate. */
export function isImportDiagnosticSourcePath(path) {
  return typeof path === "string" &&
    /\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py)$/i.test(path) &&
    !isTestSourcePath(path);
}

function maskPythonCommentsAndStrings(source) {
  const text = String(source || "");
  const chars = text.split("");
  let quote = "";
  let triple = false;
  let escaped = false;
  let comment = false;
  for (let index = 0; index < chars.length; index += 1) {
    const character = chars[index];
    if (comment) {
      if (character === "\n" || character === "\r") comment = false;
      else chars[index] = " ";
      continue;
    }
    if (quote) {
      if (character !== "\n" && character !== "\r") chars[index] = " ";
      if (escaped) { escaped = false; continue; }
      if (character === "\\") { escaped = true; continue; }
      if (triple) {
        if (character === quote && chars[index + 1] === quote && chars[index + 2] === quote) {
          chars[index + 1] = " ";
          chars[index + 2] = " ";
          index += 2;
          quote = "";
          triple = false;
        }
      } else if (character === quote) quote = "";
      continue;
    }
    if (character === "#") { comment = true; chars[index] = " "; continue; }
    if (character === "'" || character === '"') {
      quote = character;
      triple = chars[index + 1] === character && chars[index + 2] === character;
      chars[index] = " ";
      if (triple) {
        chars[index + 1] = " ";
        chars[index + 2] = " ";
        index += 2;
      }
    }
  }
  return chars.join("");
}

export function inspectJavaScriptRelativeImports(sourcePath, source, fileExists = existsSync, fileIsFile) {
  const checks = [];
  const isRegularFile = typeof fileIsFile === "function" ? fileIsFile :
    fileExists === existsSync ? path => {
      try { const stat = lstatSync(path); return stat.isFile() && !stat.isSymbolicLink(); }
      catch { return false; }
    } : fileExists;
  const searchableSource = maskJavaScriptCommentsAndStrings(source);
  const pattern = /\bfrom\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|\brequire\s*\.\s*resolve\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|\brequire\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  for (const match of searchableSource.matchAll(pattern)) {
    const specifier = match[1] || match[2] || match[3] || match[4] || match[5];
    const target = join(dirname(sourcePath), specifier);
    const present = isRegularFile(target) ||
      [".mjs", ".js", ".cjs", ".mts", ".ts", ".tsx", ".jsx", ".json",
        ".d.mts", ".d.cts", ".d.ts"].some(ext => isRegularFile(target + ext)) ||
      [".mjs", ".js", ".cjs", ".mts", ".ts", ".tsx", ".jsx", ".d.mts", ".d.cts", ".d.ts"]
        .some(ext => isRegularFile(join(target, "index" + ext)));
    checks.push({ source: sourcePath, target: specifier, present });
  }
  return checks;
}

function maskJavaScriptCommentsAndStrings(source) {
  const text = String(source || "");
  const chars = text.split("");
  const templates = [];
  let state = "code";
  let quote = "";
  let escaped = false;
  let canStartRegex = true;
  let pendingControlParen = false;
  let pendingControlBlock = false;
  let pendingFunctionParams = false;
  let pendingDeclarationBlock = false;
  let pendingClassBody = false;
  let importSpecifierStage = "";
  let statementBoundary = 0;
  const parenStack = [];
  const functionParenStack = [];
  const braceStack = [];
  const controlParenKeywords = new Set(["if", "while", "for", "with", "switch", "catch"]);
  const statementBlockKeywords = new Set(["else", "do", "try", "finally"]);
  const idStart = c => /[A-Za-z_$]/.test(c || "");
  const idPart = c => /[A-Za-z0-9_$]/.test(c || "");
  const regexKeywords = new Set(["return","throw","case","delete","void","typeof","instanceof","in","of","yield","await","else","do","new"]);
  const importSpecifierStages = new Set([
    "from", "import", "require", "require_resolve",
    "from_open", "import_open", "require_open", "require_resolve_open"
  ]);
  const mask = index => { if (text[index] !== "\n" && text[index] !== "\r") chars[index] = " "; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i], n = text[i + 1];
    // The previous implementation searched the entire prefix for every
    // class/function/string token. Track the last raw statement boundary once.
    if (c === ";" || c === "{" || c === "}" || c === "\n") statementBoundary = i + 1;

    if (state === "line") { if (c === "\n" || c === "\r") state = "code"; else mask(i); continue; }
    if (state === "block") { mask(i); if (c === "*" && n === "/") { mask(i + 1); i += 1; state = "code"; } continue; }
    if (state === "string") {
      mask(i);
      if (escaped) { escaped = false; continue; }
      if (c === "\\") { escaped = true; continue; }
      if (c === quote) state = "code";
      continue;
    }
    if (state === "template") {
      mask(i);
      if (escaped) { escaped = false; continue; }
      if (c === "\\") { escaped = true; continue; }
      if (c === "\x60") { templates.pop(); state = "code"; canStartRegex = false; continue; }
      if (c === "$" && n === "{") { mask(i + 1); i += 1; const t = templates[templates.length - 1]; t.expression = true; t.depth = 0; state = "code"; canStartRegex = true; }
      continue;
    }
    if (c === "/" && n === "/") { mask(i); mask(i + 1); i += 1; state = "line"; continue; }
    if (c === "/" && n === "*") { mask(i); mask(i + 1); i += 1; state = "block"; continue; }
    // A control-condition parenthesis only predicts an immediately following block.
    // Any other significant token cancels that prediction; whitespace/comments do not.
    if (pendingControlBlock && c !== "{") pendingControlBlock = false;
    if (c === "/" && canStartRegex && n !== "=") {
      importSpecifierStage = "";
      mask(i); let inClass = false, slashEscaped = false;
      for (i += 1; i < text.length; i += 1) {
        const x = text[i];
        if (x === ";" || x === "{" || x === "}" || x === "\n") statementBoundary = i + 1;
        mask(i);
        if (slashEscaped) { slashEscaped = false; continue; }
        if (x === "\\") { slashEscaped = true; continue; }
        if (x === "[") inClass = true;
        else if (x === "]") inClass = false;
        else if (x === "/" && !inClass) break;
        else if (x === "\n" || x === "\r") { i -= 1; break; }
      }
      while (idPart(text[i + 1])) { i += 1; mask(i); }
      canStartRegex = false; continue;
    }
    if (c === "'" || c === '"') {
      quote = c; escaped = false;
      if (importSpecifierStages.has(importSpecifierStage)) {
        let end = i + 1, esc = false;
        while (end < text.length) { const x = text[end]; if (esc) { esc = false; end += 1; continue; } if (x === "\\") { esc = true; end += 1; continue; } if (x === quote) break; end += 1; }
        i = end; canStartRegex = false; importSpecifierStage = "";
      } else {
        mask(i); state = "string"; importSpecifierStage = "";
      }
      continue;
    }
    if (c === "\x60") { importSpecifierStage = ""; templates.push({expression:false,depth:0}); mask(i); state = "template"; escaped = false; continue; }
    const t = templates[templates.length - 1];
    if (t?.expression) {
      if (c === "{") t.depth += 1;
      else if (c === "}") {
        if (t.depth === 0) { mask(i); t.expression = false; state = "template"; escaped = false; continue; }
        t.depth -= 1;
      }
    }
    if (idStart(c)) {
      let end = i + 1; while (idPart(text[end])) end += 1;
      const word = text.slice(i,end);
      if (importSpecifierStage === "require_dot" && word === "resolve") importSpecifierStage = "require_resolve";
      else if (word === "from" || word === "import" || word === "require") importSpecifierStage = word;
      else importSpecifierStage = "";
      canStartRegex = regexKeywords.has(word);
      pendingControlParen = controlParenKeywords.has(word);
      if (statementBlockKeywords.has(word)) pendingControlBlock = true;
      if (word === "class") {
        const statementPrefix = text.slice(statementBoundary, i).trim();
        let nextIndex = end;
        while (nextIndex < text.length && /\s/.test(text[nextIndex])) nextIndex += 1;
        const nextToken = text[nextIndex] || "";
        pendingClassBody = ![":", "(", ",", "}", "=", ";"].includes(nextToken)
          && /^(?:(?:export(?:\s+default)?|export\s+default))?$/.test(statementPrefix);
      }
      if (word === "function") {
        const statementPrefix = text.slice(statementBoundary, i).trim();
        let nextIndex = end;
        while (nextIndex < text.length && /\s/.test(text[nextIndex])) nextIndex += 1;
        const nextToken = text[nextIndex] || "";
        pendingFunctionParams = ![":", "(", ",", "}", "=", ";"].includes(nextToken)
          && /^(?:(?:export(?:\s+default)?(?:\s+async)?|async))?$/.test(statementPrefix);
      }
      i = end - 1; continue;
    }
    if (/\d/.test(c)) { importSpecifierStage = ""; while (/[A-Za-z0-9_.]/.test(text[i+1] || "")) i += 1; canStartRegex = false; continue; }
    if (/\s/.test(c)) continue;
    if (c === "(") {
      if (importSpecifierStages.has(importSpecifierStage) &&
          !importSpecifierStage.endsWith("_open")) importSpecifierStage += "_open";
      else importSpecifierStage = "";
      parenStack.push(pendingControlParen);
      functionParenStack.push(pendingFunctionParams);
      pendingControlParen = false;
      pendingFunctionParams = false;
      canStartRegex = true;
    }
    else if (c === ")") {
      importSpecifierStage = "";
      pendingControlBlock = parenStack.pop() === true;
      pendingDeclarationBlock = functionParenStack.pop() === true;
      canStartRegex = pendingControlBlock || pendingDeclarationBlock;
    }
    else if (c === "{") {
      importSpecifierStage = "";
      const opensClassDeclaration = pendingClassBody && parenStack.length === 0;
      braceStack.push(pendingControlBlock || pendingDeclarationBlock || opensClassDeclaration);
      pendingControlBlock = false;
      pendingDeclarationBlock = false;
      if (opensClassDeclaration) pendingClassBody = false;
      canStartRegex = true;
    }
    else if (c === "}") { importSpecifierStage = ""; canStartRegex = braceStack.pop() === true; }
    else if (c === "]") { importSpecifierStage = ""; canStartRegex = false; }
    else if (c === ".") {
      if (importSpecifierStage === "require") importSpecifierStage = "require_dot";
      else importSpecifierStage = "";
      canStartRegex = false;
    }
    else if (/[,:;=!?&|+*%~^<>-]/.test(c)) { importSpecifierStage = ""; canStartRegex = true; }
    else if (c === "/") { importSpecifierStage = ""; canStartRegex = true; }
    else { importSpecifierStage = ""; canStartRegex = false; }
  }
  return chars.join("");
}
let pythonExternalModuleRoots = null;
function getPythonExternalModuleRoots() {
  if (pythonExternalModuleRoots) return pythonExternalModuleRoots;
  const roots = new Set(["fastapi", "uvicorn", "pydantic", "numpy", "torch", "playwright"]);
  const fallbackStdlib = [
    "__future__", "abc", "argparse", "array", "ast", "base64", "binascii",
    "collections", "contextlib", "csv", "dataclasses", "datetime", "fcntl",
    "hashlib", "html", "http", "importlib", "io", "ipaddress", "json", "math",
    "msvcrt", "os", "pathlib", "platform", "random", "re", "secrets", "shutil",
    "sqlite3", "struct", "subprocess", "sys", "tempfile", "textwrap", "threading",
    "time", "typing", "unicodedata", "urllib", "uuid", "wave"
  ];
  for (const name of fallbackStdlib) roots.add(name);
  try {
    const result = spawnSync("python3", ["-c",
      "import json,sys; print(json.dumps(sorted(sys.stdlib_module_names)))"
    ], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    if (result.status === 0) {
      for (const name of JSON.parse(result.stdout || "[]")) {
        if (typeof name === "string") roots.add(name);
      }
    }
  } catch {}
  pythonExternalModuleRoots = roots;
  return roots;
}

/** Resolve absolute Python imports and flag unresolved names outside stdlib/dependency roots. */
export function inspectPythonAbsoluteImports(sourcePath, source, fileExists = existsSync, externalModules = getPythonExternalModuleRoots()) {
  const checks = [];
  const searchable = maskPythonCommentsAndStrings(String(source || "")).replace(/\\\r?\n/g, " ");
  const modules = [];
  const fromPattern = /(?:^|[;\n])\s*from\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s+import\b/gm;
  for (const match of searchable.matchAll(fromPattern)) modules.push(match[1]);
  // Namespace packages have no __init__.py, so imported names are submodule candidates.
  const fromMembersPattern = /(?:^|[;\n])\s*from\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s+import\s*(?:\(([\s\S]*?)\)|([^\r\n;]+))/gm;
  for (const match of searchable.matchAll(fromMembersPattern)) {
    const packagePath = join(dirname(sourcePath), ...match[1].split("."));
    if (!fileExists(packagePath) || fileExists(join(packagePath, "__init__.py"))) continue;
    const importedNames = match[2] ?? match[3] ?? "";
    for (const part of importedNames.split(",")) {
      const member = /^\s*([A-Za-z_]\w*)/.exec(part)?.[1];
      if (!member || member === "*") continue;
      const target = join(packagePath, member);
      const present = fileExists(target + ".py") ||
        fileExists(join(target, "__init__.py")) || fileExists(target);
      if (!present) checks.push({ target: match[1] + "." + member, path: target, present });
    }
  }
  const importPattern = /(?:^|[;\n])\s*import\s+([^\r\n;]+)/gm;
  for (const match of searchable.matchAll(importPattern)) {
    for (const part of match[1].split(",")) {
      const module = /^\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/.exec(part)?.[1];
      if (module) modules.push(module);
    }
  }
  for (const module of new Set(modules)) {
    const target = join(dirname(sourcePath), ...module.split("."));
    const parentPath = join(dirname(sourcePath), module.split(".")[0]);
    const present = fileExists(target + ".py") ||
      fileExists(join(target, "__init__.py")) ||
      fileExists(target);
    const knownExternal = externalModules.has(module.split(".")[0]);
    // Existing local package anchors resolve nested names; unknown top-level names
    // are treated as missing local imports, not silently discarded.
    if (present || (module.includes(".") && fileExists(parentPath)) || !knownExternal) {
      checks.push({ target: module, path: target, present });
    }
  }
  return checks;
}

/** Detect literal Python runtime imports without executing application code. */
export function inspectPythonDynamicImports(sourcePath, source, fileExists = existsSync, externalModules = getPythonExternalModuleRoots()) {
  const original = String(source || "");
  const searchable = maskPythonCommentsAndStrings(original);
  const moduleAliases = ["importlib"];
  const importlibUtilAliases = [];
  const importModuleAliases = [];
  const findSpecAliases = [];
  for (const match of searchable.matchAll(/\bimport\s+importlib\s+as\s+([A-Za-z_]\w*)/g)) moduleAliases.push(match[1]);
  for (const match of searchable.matchAll(/\bimport\s+importlib\s*\.\s*util\s+as\s+([A-Za-z_]\w*)/g)) importlibUtilAliases.push(match[1]);
  for (const match of searchable.matchAll(/\bfrom\s+importlib\s+import\s+import_module(?:\s+as\s+([A-Za-z_]\w*))?/g)) importModuleAliases.push(match[1] || "import_module");
  for (const match of searchable.matchAll(/\bfrom\s+importlib\s*\.\s*util\s+import\s+find_spec(?:\s+as\s+([A-Za-z_]\w*))?/g)) findSpecAliases.push(match[1] || "find_spec");
  const alternatives = [
    "__import__",
    ...moduleAliases.flatMap(alias => [alias + "\\s*\\.\\s*import_module", alias + "\\s*\\.\\s*util\\s*\\.\\s*find_spec"]),
    ...importlibUtilAliases.map(alias => alias + "\\s*\\.\\s*find_spec"),
    ...importModuleAliases,
    ...findSpecAliases
  ];
  const callPattern = new RegExp("\\b(?:" + alternatives.join("|") + ")\\s*\\(", "g");
  const checks = [];
  for (const match of searchable.matchAll(callPattern)) {
    const argsStart = match.index + match[0].length;
    const literal = /^\s*(?:r|u)?(['"])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\1/.exec(original.slice(argsStart));
    // Computed expressions, f-strings, escaped names and non-module strings are
    // intentionally ignored: a static scanner must not guess their runtime value.
    if (!literal) continue;
    const module = literal[2];
    const parts = module.split(".");
    const target = join(dirname(sourcePath), ...parts);
    const parentPath = join(dirname(sourcePath), parts[0]);
    // A parent package directory does not prove a dotted child module exists.
    // Require the exact module path to avoid hiding missing nested imports.
    const present = fileExists(target + ".py") ||
      fileExists(join(target, "__init__.py")) || fileExists(target);
    if (!present && externalModules.has(parts[0])) continue;
    checks.push({ source: sourcePath, target: module, path: target, present, dynamic: true });
  }
  return checks;
}

export function inspectPythonRelativeImports(sourcePath, source, fileExists = existsSync) {
  const checks = [];
  const text = String(source || "");
  // Treat explicit backslash-newline joins as whitespace without changing offsets.
  const searchable = maskPythonCommentsAndStrings(text).replace(/\\(?=\r?\n)/g, " ");
  const pattern = /(?:^|;)\s*from\s+(\.+)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?\s+import\b/gm;
  for (const match of searchable.matchAll(pattern)) {
    const level = match[1].length;
    const module = match[2] || "";
    let base = dirname(sourcePath);
    const packageDepth = sourcePath.split(/[\\/]/).filter(Boolean).length - 1;
    const beyondPackageRoot = level - 1 >= packageDepth;
    for (let index = 1; index < level && !beyondPackageRoot; index += 1) base = dirname(base);
    const modulePath = module ? join(base, ...module.split(".")) : base;
    const candidates = beyondPackageRoot ? [] : module
      ? [modulePath, modulePath + ".py", join(modulePath, "__init__.py")]
      : [];
    const targetChecks = [];
    if (!module) {
      const remainder = text.slice(match.index + match[0].length);
      const lines = remainder.split(/\r?\n/);
      let importClause = "";
      let parenthesized = false;
      let depth = 0;
      for (const rawLine of lines) {
        let line = rawLine.replace(/#.*$/, "");
        if (!importClause && !line.trim()) continue;
        if (!importClause) {
          const trimmed = line.trimStart();
          parenthesized = trimmed.startsWith("(");
          if (parenthesized) {
            depth = 1;
            line = trimmed.slice(1);
          }
        }
        let finished = false;
        if (parenthesized) {
          let visible = "";
          for (const character of line) {
            if (character === "(") depth += 1;
            if (character === ")") {
              depth -= 1;
              if (depth === 0) { finished = true; break; }
            }
            visible += character;
          }
          importClause += visible + " ";
          if (finished) break;
        } else {
          const trimmedLine = line.trimEnd();
          const continued = trimmedLine.endsWith("\\");
          importClause += (continued ? trimmedLine.slice(0, -1) : line) + " ";
          if (!continued) break;
        }
      }
      if (parenthesized && depth > 0) continue;
      const namesSource = importClause.trim();
      const importedNames = namesSource.split(",")
        .map(item => item.trim().split(/\s+as\s+/i, 1)[0].trim())
        .filter(name => /^[A-Za-z_]\w*$/.test(name) && name !== "*");
      const packageInitializerExists = fileExists(join(modulePath, "__init__.py"));
      for (const name of importedNames) {
        const symbolPath = join(modulePath, name);
        const candidatesForName = beyondPackageRoot ? [] : [
          symbolPath + ".py",
          join(symbolPath, "__init__.py")
        ];
        const submoduleExists = candidatesForName.some(fileExists);
        // "from . import name" may resolve to a package attribute rather than a submodule.
        // When __init__.py exists, do not report an absent submodule as missing:
        // static inspection cannot safely distinguish exported attributes from missing modules.
        if (!beyondPackageRoot && packageInitializerExists && !submoduleExists) continue;
        targetChecks.push({
          target: `${".".repeat(level)}${name}`,
          candidates: candidatesForName
        });
      }
    }
    if (targetChecks.length) {
      for (const item of targetChecks) {
        checks.push({
          source: sourcePath,
          target: item.target,
          present: item.candidates.some(fileExists)
        });
      }
      continue;
    }
    // A bare "from . import ..." is handled name-by-name above. If every
    // name is a possible package attribute, do not fall back to a false "."
    // package-path finding.
    if (!module) continue;
    checks.push({
      source: sourcePath,
      target: match[0].trim().replace(/^from\s+|\s+import\b.*$/g, ""),
      present: candidates.some(fileExists)
    });
  }
  return checks;
}

/**
 * Reuse bounded source snapshots across independent read-only diagnostics.
 * Large files are read normally but not retained, keeping cache memory bounded.
 */
export function createBoundedDiagnosticSourceReader({
  maxBytes = 24 * 1024 * 1024,
  maxFileBytes = 512 * 1024,
  readSource = path => readFileSync(path, "utf8")
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 0 ||
      typeof readSource !== "function") {
    throw new TypeError("invalid_diagnostic_source_cache_options");
  }
  const cache = new Map();
  let retainedBytes = 0;
  let hits = 0;
  let misses = 0;
  const read = path => {
    if (cache.has(path)) {
      hits += 1;
      return cache.get(path);
    }
    misses += 1;
    const source = readSource(path);
    const bytes = Buffer.byteLength(source, "utf8");
    if (bytes <= maxFileBytes && retainedBytes + bytes <= maxBytes) {
      cache.set(path, source);
      retainedBytes += bytes;
    }
    return source;
  };
  return {
    read,
    summary: () => ({ hits, misses, retainedFiles: cache.size, retainedBytes, maxBytes, maxFileBytes })
  };
}

export function observeGithubNativeFindings(options = {}) {
  const findings = [];
  const criticalPaths = [
    "worker.js", "wrangler.jsonc",
    ".github/workflows/mehran-intelligence-runner.yml",
    ".github/workflows/intelligence-github-native.yml",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-routine-planner.mjs",
    "scripts/intelligence-ai-policy.mjs",
    "scripts/intelligence-ai-budget-policy.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-github-native-queue.mjs",
    "scripts/intelligence-github-native-inbox-bridge.mjs",
    "scripts/intelligence-inbox-schema.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-deterministic-repair.mjs",
    "scripts/intelligence-patch-apply.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ];
  const inventory = criticalPaths.map(path => {
    if (!existsSync(path)) {
      addFinding(findings, "high", "critical_path_missing", path, { evidencePath: path });
      return { path, present: false };
    }
    const buf = readFileSync(path);
    return { path, present: true, bytes: buf.length,
      sha256: createHash("sha256").update(buf).digest("hex").slice(0, 16) };
  });

  const scanReadErrors = [];
  const onScanReadError = item => scanReadErrors.push(item);
  const sourceReader = createBoundedDiagnosticSourceReader();
  const readSourceCached = sourceReader.read;
  const sourceFiles = collectRepositorySourceFiles(onScanReadError);
  const unsupportedSourceFiles = collectRepositoryUnsupportedSourceFiles(onScanReadError);
  const dockerfiles = collectRepositoryDockerfiles(onScanReadError);
  if (unsupportedSourceFiles.length) {
    addFinding(findings, "high", "unsupported_source_syntax_scan",
      unsupportedSourceFiles.length + " Vue, Svelte, or Astro component source file(s) are inventoried but do not yet have framework-specific syntax validation.",
      { evidencePaths: unsupportedSourceFiles.slice(0, 20), unsupportedSourceFiles: unsupportedSourceFiles.slice(0, 20),
        unsupportedSourceFilesTruncated: Math.max(0, unsupportedSourceFiles.length - 20) });
  }
  const htmlFiles = collectRepositoryHtmlFiles(onScanReadError);
  const stylesheetFiles = collectRepositoryStylesheetFiles(onScanReadError);
  const inlineHtmlStyles = extractInlineHtmlStyles(htmlFiles, readSourceCached, onScanReadError);
  const inlineStyleSources = new Map(inlineHtmlStyles.map(item => [item.path, item.source]));
  const cssAssetReferences = [
    ...inspectCssAssetTargets(stylesheetFiles, readSourceCached, existsSync, onScanReadError),
    ...inspectCssAssetTargets(inlineHtmlStyles.map(item => item.path),
      path => inlineStyleSources.get(path) || "", existsSync, onScanReadError)
  ];
  for (const asset of cssAssetReferences) {
    if (!asset.present) addFinding(findings, "high", "css_asset_target_missing",
      asset.stylesheetPath + " -> " + asset.source, {
        targetPath: asset.sourceFilePath || asset.stylesheetPath,
        referencedTargetPath: asset.targetPath,
        referenceSource: asset.source,
        referenceKind: asset.referenceKind,
        referenceIndex: asset.index,
        inlineStyleIndex: asset.inlineStyleIndex || null
      });
  }
  const cssSyntaxChecks = checkRepositoryCssSyntax(stylesheetFiles, readSourceCached, onScanReadError);
  for (const check of cssSyntaxChecks) {
    if (!check.passed && check.detail !== "unreadable_source") {
      const queueEligibleTarget = /^(?:assets\/css|public\/css)\//i.test(check.path);
      addFinding(findings, "high", "css_structure_invalid",
        check.path + ": " + check.detail,
        { evidencePath: check.path, ...(queueEligibleTarget ? { targetPath: check.path } : {}) });
    }
  }
  const embeddedScripts = extractInlineHtmlScripts(htmlFiles, readSourceCached, onScanReadError);
  const externalHtmlScripts = inspectExternalHtmlScriptTargets(htmlFiles, readSourceCached, existsSync, onScanReadError);
  const htmlMediaReferences = inspectHtmlMediaTargets(htmlFiles, readSourceCached, existsSync, onScanReadError);
  const htmlSemanticInventory = inspectHtmlSemanticInventory(htmlFiles, readSourceCached, onScanReadError);
  const htmlStructureInventory = inspectHtmlStructure(htmlFiles, readSourceCached, onScanReadError);
  for (const page of htmlStructureInventory.pagesWithStructuralErrors || []) {
    // Regex-based structural evidence is diagnostic-only until an HTML parser-backed
    // verifier can prove the exact malformed token; never authorize an AI patch here.
    addFinding(findings, "high", "html_structure_invalid",
      page.pagePath + ": " + page.count + " structural HTML error(s) require review",
      { pagePath: page.pagePath, evidencePath: page.pagePath, affectedCount: page.count,
        structureErrors: Array.isArray(page.errors) ? page.errors.slice(0, 20) : [],
        manualReviewRequired: true });
  }
  for (const page of htmlSemanticInventory.pagesWithUnnamedControls || []) {
    addFinding(findings, "medium", "html_control_accessible_name_missing",
      page.pagePath + ": " + page.count + " form control(s) lack an accessible name",
      { targetPath: page.pagePath, affectedCount: page.count,
        controlEvidence: Array.isArray(page.controls) ? page.controls : [] });
  }
  for (const media of htmlMediaReferences) {
    if (!media.present) addFinding(findings, "high", "html_media_target_missing",
      media.pagePath + " -> " + media.tag + "[" + media.attribute + "] " + media.source, {
        targetPath: media.pagePath,
        referencedTargetPath: media.targetPath,
        referenceSource: media.source,
        referenceTag: media.tag,
        referenceAttribute: media.attribute,
        referenceIndex: media.index
      });
  }
  for (const script of externalHtmlScripts) {
    if (!script.present) addFinding(findings, "high", "html_script_target_missing",
      script.pagePath + " -> " + script.source, {
        targetPath: script.pagePath,
        referencedTargetPath: script.targetPath,
        referenceSource: script.source,
        referenceTag: "script",
        referenceAttribute: "src",
        referenceIndex: script.index
      });
  }
  const sourceScanPlan = buildRepositorySourceScanPlan(sourceFiles, embeddedScripts);
  const sourceScanDiscovered = sourceScanPlan.filesDiscovered;
  const sourceScanTruncated = sourceScanPlan.truncated;
  const syntaxTargets = sourceScanPlan.syntaxTargets;
  const embeddedScriptTargets = sourceScanPlan.embeddedScriptTargets;
  const syntaxChecks = checkRepositorySourceSyntax(syntaxTargets, readSourceCached, onScanReadError);
  for (const check of syntaxChecks) {
    if (check.validationUnavailable) {
      addFinding(findings, "high", "source_syntax_validation_unavailable",
        check.path + ": " + check.detail, {
          evidencePath: check.path, language: check.language, manualReviewRequired: true
        });
    } else if (!check.passed) {
      findings.push(buildSourceSyntaxFinding(check.path, check.detail));
    }
  }
  const embeddedScriptSyntaxChecks = checkInlineHtmlScriptSyntax(embeddedScriptTargets, findings);
  syntaxChecks.push(...embeddedScriptSyntaxChecks);
  const syntaxValidationUnavailableFiles = syntaxChecks
    .filter(check => check.validationUnavailable).map(check => check.path);
  const scanUnsupportedSourceFiles = [...new Set([
    ...unsupportedSourceFiles, ...syntaxValidationUnavailableFiles
  ])].sort();

  // Detect only one standalone debugger statement in an allowlisted source file.
  // Keep this scanner independently testable; paths remain structured data.
  for (const finding of findStandaloneDebuggerStatements(syntaxTargets, readSourceCached, onScanReadError)) {
    addFinding(findings, "medium", "standalone_debugger_statement",
      "One standalone debugger statement detected in an allowlisted source file.", finding);
  }

  // Only one simple standalone console call per method is eligible for deterministic removal.
  for (const finding of findSingleStandaloneConsoleStatements(syntaxTargets, readSourceCached, onScanReadError)) {
    addFinding(findings, "medium", finding.code,
      "One simple standalone console." + finding.method + " statement detected.", { targetPath: finding.targetPath });
  }

  // A file is eligible only when exactly one line matches the deterministic
  // whitespace rule. The patch builder independently rechecks the source.
  for (const finding of findSingleTrailingWhitespaceLines(syntaxTargets, readSourceCached, onScanReadError)) {
    addFinding(findings, "medium", "single_trailing_whitespace_line",
      "One source line has trailing horizontal whitespace.", finding);
  }

  const importScanTargets = sourceFiles.filter(isImportDiagnosticSourcePath);
  const importScanSources = [];
  for (const path of importScanTargets) {
    try { importScanSources.push({ path, source: readSourceCached(path) }); }
    catch (error) { noteScanReadError(onScanReadError, path, "read_import_scan_source", error); }
  }
  importScanSources.push(...embeddedScriptTargets.map(script => ({ path: script.path, source: script.source })));
  const importChecks = [];
  for (const { path: sourcePath, source } of importScanSources) {
    if (/\.py$/i.test(sourcePath)) {
      for (const check of [
        ...inspectPythonAbsoluteImports(sourcePath, source),
        ...inspectPythonDynamicImports(sourcePath, source)
      ]) {
        importChecks.push({ ...check, source: check.source || sourcePath });
        if (!check.present) addFinding(findings, "high",
          isAllowedDiagnosticSourcePath(sourcePath) ? "python_absolute_import_target_missing" : "protected_python_absolute_import_target_missing",
          sourcePath + " -> " + check.target,
          isAllowedDiagnosticSourcePath(sourcePath)
            ? { targetPath: sourcePath, missingSpecifier: check.target, evidencePath: sourcePath }
            : { missingSpecifier: check.target, evidencePath: sourcePath });
      }
      for (const check of inspectPythonRelativeImports(sourcePath, source)) {
        importChecks.push({ ...check, source: check.source || sourcePath });
        if (!check.present) addFinding(findings, "high",
          isAllowedDiagnosticSourcePath(sourcePath) ? "python_relative_import_target_missing" : "protected_python_relative_import_target_missing",
          sourcePath + " -> " + check.target,
          isAllowedDiagnosticSourcePath(sourcePath)
            ? { targetPath: sourcePath, missingSpecifier: check.target, evidencePath: sourcePath }
            : { missingSpecifier: check.target, evidencePath: sourcePath });
      }
      continue;
    }
    for (const check of inspectJavaScriptRelativeImports(sourcePath, source)) {
      importChecks.push({ ...check, source: check.source || sourcePath });
      if (!check.present) {
        const finding = buildRelativeImportFinding(sourcePath, check.target);
        addFinding(findings, finding.severity, finding.code, finding.detail, {
          ...(finding.targetPath ? { targetPath: finding.targetPath } : {}),
          missingSpecifier: finding.missingSpecifier
        });
      }
    }
  }

  const workerSource = existsSync("worker.js") ? readFileSync("worker.js", "utf8") : "";
  const runnerWorkflowPath = ".github/workflows/mehran-intelligence-runner.yml";
  const runnerWorkflowSource = existsSync(runnerWorkflowPath) ? readFileSync(runnerWorkflowPath, "utf8") : "";
  const githubNativeWorkflowSource = existsSync(".github/workflows/intelligence-github-native.yml")
    ? readFileSync(".github/workflows/intelligence-github-native.yml", "utf8") : "";
  const recoverySupervisorWorkflowSource = existsSync(".github/workflows/intelligence-recovery-supervisor.yml")
    ? readFileSync(".github/workflows/intelligence-recovery-supervisor.yml", "utf8") : "";
  const recoverySupervisorScriptSource = existsSync("scripts/intelligence-recovery-supervisor.cjs")
    ? readFileSync("scripts/intelligence-recovery-supervisor.cjs", "utf8") : "";
  const boundedRepairWorkflowPath = ".github/workflows/intelligence-github-native-bounded-repair.yml";
  const boundedRepairWorkflowSource = existsSync(boundedRepairWorkflowPath)
    ? readFileSync(boundedRepairWorkflowPath, "utf8") : "";
  const workflowRouting = inspectAutonomyWorkflowRouting(runnerWorkflowSource, githubNativeWorkflowSource,
    recoverySupervisorWorkflowSource, recoverySupervisorScriptSource, boundedRepairWorkflowSource);
  const protocolPath = ".github/INTELLIGENCE_EXECUTION_PROTOCOL.md";
  const protocolSource = existsSync(protocolPath) ? readFileSync(protocolPath, "utf8") : "";
  const securityAuditResult = buildIntelligenceStaticSecurityAudit({
    workerSource, runnerSource: runnerWorkflowSource, protocolSource
  });
  const securityAudit = securityAuditResult.ok ? securityAuditResult.report : {
    type: "source_security_audit", mode: "deterministic_read_only_static_audit",
    summary: { checks: 0, passed: 0, failed: 1, status: "unavailable" },
    checks: [{ id: securityAuditResult.code || "audit_unavailable", passed: false }],
    limitations: ["Audit could not run because one or more bounded source snapshots were unavailable."]
  };
  const workerD1Inventory = inspectWorkerD1Inventory(workerSource);
  const workerScheduledD1Usage = inspectWorkerScheduledD1Usage(workerSource);
  const taskNextErrorClassifierSource = existsSync("scripts/intelligence-task-next-error-classifier.mjs")
    ? readFileSync("scripts/intelligence-task-next-error-classifier.mjs", "utf8") : "";
  const d1RetrySource = existsSync("scripts/intelligence-d1-retry.mjs")
    ? readFileSync("scripts/intelligence-d1-retry.mjs", "utf8") : "";
  const workerTaskClaimD1Usage = inspectWorkerTaskClaimD1Usage(workerSource, {
    errorClassifierSource: taskNextErrorClassifierSource,
    d1RetrySource
  });
  const selfImprovementSource = existsSync("scripts/intelligence-self-improvement.mjs")
    ? readFileSync("scripts/intelligence-self-improvement.mjs", "utf8") : "";
  const d1BackedWorkerRoutes = [
    "/agent/v1/work-packages/scope-diagnostics",
    "/agent/v1/missions/plan"
  ].filter(route => {
    const index = workerSource.indexOf(route);
    return index >= 0 && /env\.DB\.prepare|runIntelligenceD1OperationWithRetry/.test(workerSource.slice(index, index + 18000));
  });
  const selfImprovementCallsD1BackedRoutes = d1BackedWorkerRoutes.some(route =>
    selfImprovementSource.includes(route)
  );
  const jsonFiles = collectRepositoryJsonFiles(onScanReadError);
  const jsonChecks = inspectRepositoryJsonFiles(jsonFiles, readSourceCached, onScanReadError);
  for (const check of jsonChecks) {
    if (!check.passed && check.reason === "invalid_json") {
      addFinding(findings, "high", "repository_json_invalid", check.path + ": " + check.detail,
        { evidencePath: check.path, ...(isAllowedAIPatchTarget(check.path) ? { targetPath: check.path } : {}) });
    }
  }
  const repositoryYamlFiles = collectRepositoryYamlFiles(onScanReadError, readSourceCached);
  const repositoryYamlChecks = inspectWorkflowYamlSyntax(repositoryYamlFiles);
  for (const check of repositoryYamlChecks) {
    if (!check.passed) addFinding(findings, "high", "repository_yaml_invalid",
      check.path + ": " + check.detail, { evidencePath: check.path });
  }
  const workflowFiles = collectWorkflowFiles(onScanReadError, ".github/workflows", undefined, readSourceCached);
  const workflowYamlChecks = inspectWorkflowYamlSyntax(workflowFiles);
  for (const check of workflowYamlChecks) {
    if (!check.passed) addFinding(findings, "high", "workflow_yaml_invalid", check.path + ": " + check.detail, { evidencePath: check.path });
  }
  const workflowRunScriptChecks = inspectWorkflowRunScriptSyntax(workflowFiles);
  for (const check of workflowRunScriptChecks) {
    if (check.unavailable) {
      addFinding(findings, "high", "workflow_shell_syntax_validation_unavailable",
        check.path + (check.job ? " [" + check.job + "/" + check.step + "]" : "") + ": " + check.detail,
        { evidencePath: check.path, manualReviewRequired: true });
    } else if (!check.passed) {
      addFinding(findings, "high", "workflow_shell_syntax_invalid",
        check.path + " [" + check.job + "/" + check.step + "]: " + check.detail,
        { evidencePath: check.path });
    }
  }
  const workflowActionReferenceFindings = inspectWorkflowActionReferences(workflowFiles);
  for (const check of workflowActionReferenceFindings) {
    if (check.unavailable) {
      addFinding(findings, "medium", "workflow_action_reference_scan_unavailable",
        check.path + ": " + check.detail,
        { evidencePath: check.path, manualReviewRequired: true });
    } else {
      addFinding(findings, "medium", "workflow_action_ref_not_pinned",
        check.path + " [" + check.job + "/" + check.step + "]: " + check.uses + " (" + check.detail + ")",
        { evidencePath: check.path, manualReviewRequired: true });
    }
  }
  const workflowSecurityExposure = inspectWorkflowSecurityExposure(workflowFiles);
  for (const check of workflowSecurityExposure) {
    if (check.unavailable) {
      addFinding(findings, "high", "workflow_security_scan_unavailable",
        check.path + ": " + check.detail,
        { evidencePath: check.path, manualReviewRequired: true });
    } else {
      addFinding(findings, check.code === "workflow_run_write_permissions_requires_review" ||
        check.code === "workflow_run_write_permissions_missing_trusted_source_gate" ||
        check.code === "workflow_pull_request_target_write_permissions_requires_review" ||
        check.code === "workflow_untrusted_event_expression_in_run" ||
        check.code === "workflow_job_write_all_permissions" ||
        check.code === "workflow_write_all_permissions" ? "high" : "medium",
        check.code, check.path + ": " + check.detail,
        { evidencePath: check.path, manualReviewRequired: true });
    }
  }
  const repairRunnerForWorkerGuard = existsSync("scripts/intelligence-github-native-repair-runner.mjs")
    ? readFileSync("scripts/intelligence-github-native-repair-runner.mjs", "utf8") : "";
  const workflowInventory = workflowFiles.map(({ path, source }) => {
    const conditionalGithubNativeAiRepair =
      (path === ".github/workflows/intelligence-github-native.yml" &&
        /MEHRAN_AGENT_URL/.test(source) && /MEHRAN_ORCHESTRATOR_TOKEN/.test(source) &&
        repairRunnerForWorkerGuard.includes("fetchGithubNativeAiPatchProposal") &&
        repairRunnerForWorkerGuard.includes("mission.scope?.ai_patch_allowed === true && mission.ai_required === true")) ||
      isConditionallyQuotaGatedGithubNativeRepairWorkflow(path, source, repairRunnerForWorkerGuard);
    return {
      path, scheduled: /\bschedule\s*:/.test(source),
      referencesCloudflareWorker: /workers\.dev|MEHRAN_AGENT_URL/i.test(source),
      conditionalGithubNativeAiRepair,
      referencesD1: /\bD1\b|d1_required/i.test(source),
      referencesAi: /MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED|MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED|AI\.run/i.test(source),
      referencesSelfImprovement: /runIntelligenceSelfRepair|intelligence-self-improvement\.mjs/.test(source)
    };
  });
  const scheduledWorkerWorkflows = workflowInventory.filter(item =>
    item.scheduled && item.referencesCloudflareWorker && !item.conditionalGithubNativeAiRepair
  );
  const operationalRisks = scheduledWorkerWorkflows.map(item => {
    const confirmedD1Use = d1BackedWorkerRoutes.length > 0 &&
      selfImprovementCallsD1BackedRoutes && item.referencesSelfImprovement;
    return {
      code: confirmedD1Use ? "scheduled_cloudflare_worker_d1_usage_confirmed" : "scheduled_cloudflare_worker_path_present",
      path: item.path,
      d1ReferencePresent: item.referencesD1 || confirmedD1Use,
      confirmedD1Use,
      d1BackedRoutes: confirmedD1Use ? d1BackedWorkerRoutes.filter(route => selfImprovementSource.includes(route)) : [],
      aiReferencePresent: item.referencesAi,
      detail: confirmedD1Use
        ? "Scheduled legacy runner calls the self-improvement client; its Worker endpoints execute D1-backed queries. This is a confirmed D1 quota path outside the GitHub-native tick."
        : "Scheduled workflow calls/references a Cloudflare Worker; routine calls may consume Worker/D1 quota and must be separated from GitHub-native tasks."
    };
  });

  const wrangler = existsSync("wrangler.jsonc") ? safeReadJson("wrangler.jsonc") : null;
  if (!wrangler) addFinding(findings, "high", "wrangler_config_invalid", "wrangler.jsonc is missing or is not valid JSON/JSONC-compatible JSON", { evidencePath: "wrangler.jsonc" });
  const cron = Array.isArray(wrangler?.triggers?.crons) ? wrangler.triggers.crons : [];

  const aiFunctionIndex = workerSource.indexOf("async function runIntelligenceAI");
  const aiBudgetFunctionNames = [
    "runIntelligenceAI",
    "reserveSocialWorkersAIBudget",
    "releaseSocialWorkersAIBudget",
    "recordIntelligenceAIProviderDiagnostics",
    "archiveLatestIntelligenceAIProviderDiagnostics"
  ];
  const extractTopLevelFunctionSource = (source, name) => {
    const start = source.indexOf("async function " + name + "(");
    if (start < 0) return "";
    const nextAsync = source.indexOf("\nasync function ", start + 1);
    const nextPlain = source.indexOf("\nfunction ", start + 1);
    const boundaries = [nextAsync, nextPlain].filter(index => index >= 0);
    const end = boundaries.length ? Math.min(...boundaries) : source.length;
    return source.slice(start, end);
  };
  const aiBudgetSource = aiBudgetFunctionNames
    .map(name => extractTopLevelFunctionSource(workerSource, name))
    .join("\n");
  const githubBudgetStorePath = "scripts/intelligence-ai-budget-github-store.mjs";
  const githubBudgetStoreSource = existsSync(githubBudgetStorePath)
    ? readFileSync(githubBudgetStorePath, "utf8") : "";
  const githubBudgetStoreUsesD1 =
    /env\.DB\.(?:prepare|batch|exec)|\b(?:FROM|INTO|UPDATE|DELETE FROM)\s+(?:workers_ai_daily_budget|intelligence_ai_provider_diagnostics)\b/i.test(githubBudgetStoreSource);
  const githubBudgetStoreWired = !githubBudgetStoreSource ||
    (/reserveWorkersAIBudget\s+as\s+reserveGitHubWorkersAIBudget/.test(workerSource) &&
     /releaseWorkersAIBudget\s+as\s+releaseGitHubWorkersAIBudget/.test(workerSource) &&
     /reserveGitHubWorkersAIBudget\(env/.test(aiBudgetSource) &&
     /releaseGitHubWorkersAIBudget\(env/.test(aiBudgetSource));
  const complexAiBudgetUsesD1 = aiFunctionIndex >= 0 && (
    /env\.DB\.(?:prepare|batch|exec)|ensureSocialTables|ensureIntelligenceAIProviderDiagnostics|workers_ai_daily_budget|intelligence_ai_provider_diagnostics/.test(aiBudgetSource) ||
    githubBudgetStoreUsesD1 || !githubBudgetStoreWired
  );
  if (complexAiBudgetUsesD1) {
    operationalRisks.push({
      code: "complex_ai_budget_reservation_uses_d1",
      path: "worker.js",
      confirmedD1Use: true,
      detail: "Complex AI inference is policy-gated, but its quota circuit read/reservation still uses D1. Routine GitHub-native diagnosis does not use this path."
    });
  }
  const scheduledHandlerIndex = workerSource.indexOf("async scheduled(controller, env, ctx)");
  const scheduledHandlerSource = scheduledHandlerIndex >= 0
    ? workerSource.slice(scheduledHandlerIndex, scheduledHandlerIndex + 30000) : "";
  const workerCronModes = cron.map(value => ({
    cron: value,
    handlerMode: value === "* * * * *" ? "minute_inbox_fast_lane" :
      value === "*/5 * * * *" ? "five_minute_scheduler" : "full_scheduler_fallback"
  }));
  const workerCronD1UseConfirmed = cron.length > 0 && scheduledHandlerIndex >= 0 &&
    /env\.DB(?:\.prepare|\.batch)?|ingestPrivateIntelligenceInbox/.test(scheduledHandlerSource);
  if (workerCronD1UseConfirmed) {
    operationalRisks.push({
      code: "cloudflare_worker_cron_d1_usage_confirmed",
      path: "wrangler.jsonc",
      schedule: cron,
      handlerModes: workerCronModes,
      confirmedD1Use: true,
      detail: "An active Wrangler Cron invokes the Worker scheduled handler, which references env.DB and performs D1-backed scheduler/intake work."
    });
  }
  if (cron.some(value => value === "* * * * *")) {
    addFinding(findings, "high", "high_frequency_worker_cron", "Minute-level Worker cron can cause unnecessary external service and quota use", { evidencePath: "wrangler.jsonc" });
  }

  const workflowPath = ".github/workflows/intelligence-github-native.yml";
  const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, "utf8") : "";
  const workflowChecks = [];
  const workflowCheck = (name, passed, detail) => {
    workflowChecks.push({ name, passed, detail: passed ? "ok" : detail });
    if (!passed) addFinding(findings, "high", "github_native_workflow_invalid", name + ": " + detail, { evidencePath: workflowPath });
  };
  const diagnosticsOnlyWorkflow =
    /GITHUB_NATIVE_DIAGNOSTICS_ONLY:\s*"true"/.test(workflow) &&
    /MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED:\s*"false"/.test(workflow);
  const diagnosticsOnlyMutationsDisabled = !diagnosticsOnlyWorkflow || (
    (workflow.match(/if:\s*env\.MEHRAN_GITHUB_NATIVE_REPAIR_EXECUTION_ENABLED == 'true'/g) || []).length >= 4
  );
  const manualExecutionGate =
    /workflow_dispatch:[\s\S]*?confirm_autonomy_cycle:[\s\S]*?type:\s*boolean[\s\S]*?default:\s*false/.test(workflow) &&
    /if:\s*github\.ref == 'refs\/heads\/main' && github.event_name == 'workflow_dispatch' && inputs\.confirm_autonomy_cycle == true/.test(workflow) &&
    !/^  schedule:/m.test(workflow) && !/^  push:/m.test(workflow);
  workflowCheck("manual_confirmation_gate", manualExecutionGate,
    "autonomy execution must require explicit workflow_dispatch confirmation and have no automatic schedule or push triggers");
  workflowCheck("bounded_timeout", /timeout-minutes:\s*(?:[1-9]|1[0-5])\b/.test(workflow), "job timeout must be bounded to 1-15 minutes");
  workflowCheck("serialized_runs", /concurrency:[\s\S]{0,180}cancel-in-progress:\s*false/.test(workflow), "workflow concurrency guard missing");
  workflowCheck("diagnostics_only_mutations_disabled", diagnosticsOnlyMutationsDisabled, "diagnostics-only mode must gate inbox ingestion, repair execution, and state persistence");
  workflowCheck("contents_write_permission", diagnosticsOnlyWorkflow
    ? /permissions:\s*\n\s*contents:\s*read\b/.test(workflow) && !/permissions:[\s\S]{0,120}contents:\s*write/.test(workflow)
    : /permissions:[\s\S]{0,120}contents:\s*write/.test(workflow),
    diagnosticsOnlyWorkflow ? "diagnostics-only workflow must use contents read permission" : "contents write permission missing for queue persistence");
  workflowCheck("pull_request_write_permission", diagnosticsOnlyWorkflow
    ? !/permissions:[\s\S]{0,160}pull-requests:\s*write/.test(workflow)
    : /permissions:[\s\S]{0,160}pull-requests:\s*write/.test(workflow),
    diagnosticsOnlyWorkflow ? "diagnostics-only workflow must not grant pull-request write permission" : "pull request permission missing");
  workflowCheck("routine_has_no_cloudflare_credentials", !/CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|wrangler\s+deploy/i.test(workflow), "routine workflow references Cloudflare credentials or deployment");
  workflowCheck("routine_has_no_ai_provider_credentials", !/(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|CLOUDFLARE_AI_TOKEN)/i.test(workflow), "routine workflow references an AI provider credential");
  workflowCheck("private_inbox_uses_dedicated_token", /secrets\.MEHRAN_REPORTS_GITHUB_TOKEN/.test(workflow), "dedicated private-reports token reference missing");

  const runnerPath = "scripts/intelligence-github-native-repair-runner.mjs";
  const runner = existsSync(runnerPath) ? readFileSync(runnerPath, "utf8") : "";
  const testCommandIndex = runner.indexOf("const test = run(DOCKER");
  const pullRequestCommandIndex = runner.lastIndexOf("const prUrl = createOrFindRepairPullRequest(");
  const isolationChecks = [
    { name: "network_disabled", passed: runner.includes('"--network", "none"') },
    { name: "read_only_container", passed: runner.includes('"--read-only"') },
    { name: "all_capabilities_dropped", passed: runner.includes('"--cap-drop", "ALL"') },
    { name: "no_new_privileges", passed: runner.includes('"no-new-privileges"') },
    { name: "bounded_process_count", passed: runner.includes('"--pids-limit", "96"') },
    { name: "bounded_memory", passed: runner.includes('"--memory", "1536m"') },
    { name: "bounded_cpu", passed: runner.includes('"--cpus", "2"') },
    { name: "read_only_workspace_mount", passed: runner.includes('dst=/workspace,readonly') },
    { name: "allowlisted_patch_target", passed: runner.includes("isAllowedPatchPath") },
    { name: "path_and_symlink_escape_guard", passed: runner.includes("startsWith(root + sep)") && runner.includes("lstatSync") },
    { name: "immutable_base_sha_guard", passed: runner.includes("mission.base_sha !== baseSha") },
    { name: "tests_gate_pull_request", passed: testCommandIndex >= 0 && pullRequestCommandIndex > testCommandIndex },
    { name: "auto_merge_disabled", passed: !runner.includes("--auto") },
    { name: "bounded_timeout", passed: /timeout:\s*(?:240000|420000|900000)\b/.test(runner) },
    { name: "worker_ai_transport_is_quota_gated_and_d1_free", passed: /d1_required:\s*false/.test(runner) && ( /mission\.ai_required === true \|\| mission\.scope\?\.ai_patch_allowed === true/.test(runner) || (runner.includes("shouldUseGithubNativeRepairAI") && /const aiRequired = shouldUseGithubNativeRepairAI\(/.test(runner)) ) && runner.includes("generateGithubNativeAIProposal") && runner.includes("delete childEnv.MEHRAN_ORCHESTRATOR_TOKEN") && !/CLOUDFLARE_API_TOKEN|OPENAI_API_KEY/.test(runner) }
  ];
  for (const check of isolationChecks) {
    if (!check.passed) addFinding(findings, "high", "repair_isolation_contract_broken", check.name, { evidencePath: "scripts/intelligence-github-native-repair-runner.mjs" });
  }


  const routineBudget = planIntelligenceAIBudget({
    operation: "routine_summary",
    messages: [{ role: "user", content: "Summarize this routine GitHub tick." }]
  });
  const complexBudget = planIntelligenceAIBudget({
    operation: "root_cause_analysis",
    messages: [{ role: "user", content: "Perform a root cause analysis across the failing modules and explain the causal chain." }]
  });
  const aiBudgetChecks = [
    { name: "routine_analysis_does_not_consume_ai", passed: routineBudget.inferenceAllowed === false },
    { name: "complex_analysis_can_use_ai", passed: complexBudget.inferenceAllowed === true },
    { name: "daily_credit_cap_is_bounded", passed: Number.isFinite(INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP) && INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP > 0 },
    { name: "critical_reserve_is_protected", passed: Number.isFinite(INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE) && INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE > 0 && INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE < INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP }
  ];
  for (const check of aiBudgetChecks) {
    if (!check.passed) addFinding(findings, "high", "ai_budget_policy_invalid", check.name, { evidencePath: "scripts/intelligence-ai-budget-policy.mjs" });
  }
  operationalRisks.push(...inspectLegacyIndependenceConfiguration(wrangler, workerScheduledD1Usage, {
    routineInferenceBlocked: routineBudget.inferenceAllowed === false,
    complexInferenceAllowed: complexBudget.inferenceAllowed === true
  }));

  const queueIntegrity = inspectQueueIntegrity(findings, "intelligence/github-native", Number.POSITIVE_INFINITY, onScanReadError);
  let taskQueueIntegrity;
  try {
    taskQueueIntegrity = githubNativeTaskQueueSummary();
  } catch (error) {
    taskQueueIntegrity = { queued: 0, leased: 0, completed: 0, failed: 0,
      integrity_errors: [{ status: "unavailable", name: "task_queue", reason: String(error?.message || error).slice(0, 160) }] };
  }
  for (const issue of taskQueueIntegrity.integrity_errors || []) {
    addFinding(findings, "high", "github_native_task_queue_integrity_failure",
      issue.status + "/" + issue.name + ": " + issue.reason, { evidencePath: "intelligence/github-native/tasks" });
  }
  const recentMissionFailures = readRecentGithubNativeFailures("intelligence/github-native/failed", {
    currentBaseSha: options.baseSha,
    onReadError: onScanReadError
  });
  findings.push(...recentMissionFailures.findings);
  if (recentMissionFailures.inventoryTruncated) {
    addFinding(findings, "high", "failed_mission_inventory_truncated",
      "Failed mission inventory contains " + recentMissionFailures.recordsDiscovered +
      " records; only the newest " + recentMissionFailures.recordsInspected + " were inspected.", { evidencePath: "intelligence/github-native/failed" });
  }
  if (recentMissionFailures.recordsDiscovered === null) {
    addFinding(findings, "high", "failed_mission_inventory_unreadable",
      "Failed mission inventory could not be listed; historical failure diagnosis is incomplete.", { evidencePath: "intelligence/github-native/failed" });
  }
  if (scanReadErrors.length) {
    addFinding(findings, "high", "repository_scan_incomplete",
      scanReadErrors.length + " repository file/directory read operation(s) failed; affected checks are incomplete.",
      { evidencePaths: scanReadErrors.slice(0, 20).map(item => item.path), scanReadErrors: scanReadErrors.slice(0, 20), scanReadErrorsTruncated: Math.max(0, scanReadErrors.length - 20) });
  }
  const independence = {
    d1RequiredForThisTick: false,
    cloudflareWorkerRequiredForThisTick: false,
    aiRequiredForThisTick: false,
    storageBackend: "github_checkout",
    automaticAiEnabledInConfig: wrangler?.vars?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true",
    cloudflareD1BindingConfigured: Array.isArray(wrangler?.d1_databases) && wrangler.d1_databases.length > 0,
    scheduledWorkerWorkflows: scheduledWorkerWorkflows.map(item => item.path),
    scheduledWorkerQuotaRisk: scheduledWorkerWorkflows.length > 0,
    legacyWorkerD1UseConfirmed: operationalRisks.some(item => item.code === "scheduled_cloudflare_worker_d1_usage_confirmed"),
    legacyWorkerScheduledD1DependencyPresent: workerScheduledD1Usage.referencesD1,
    legacyWorkerScheduledExecutionGuarded: workerScheduledD1Usage.schedulingDisabled,
    legacyWorkerTaskClaimD1RoutePresent: workerTaskClaimD1Usage.referencesD1,
    legacyWorkerTaskClaimD1Stages: workerTaskClaimD1Usage.stageTransitions.map(item => item.stage),
    legacyRunnerManualOnly: workflowRouting.legacyRunner.manualOnly,
    legacyRunnerUsesD1TaskClaim: workflowRouting.legacyRunner.usesD1TaskClaim,
    githubNativeWorkflowManualOnly: workflowRouting.githubNative.manualOnly,
    githubNativeWorkflowD1FreeDeclared: workflowRouting.githubNative.d1FreeDeclared,
    automaticD1FreeRouteEnabled: workflowRouting.automaticD1FreeRouteEnabled,
    legacyRunnerAutomaticFailureRetries: workflowRouting.recoverySupervisor.maxAutomaticRetries,
    legacyWorkerSchedulerConfiguredEnabled: wrangler?.vars?.MEHRAN_LEGACY_SCHEDULER_ENABLED === "true",
    legacyWorkerScheduledTriggerConfiguredInWrangler: cron.length > 0,
    workerCronD1UseConfirmed,
    workerCronModes,
    complexAiBudgetUsesD1,
    aiBudgetStorage: complexAiBudgetUsesD1 ? "cloudflare_d1" : "github_contents_api",
    workerCrons: cron
  };
  return { inventory, scanCompleteness: summarizeRepositoryScanCompleteness(scanReadErrors, sourceScanTruncated, scanUnsupportedSourceFiles), sourceScan: { filesDiscovered: sourceScanDiscovered, filesChecked: syntaxTargets.length - syntaxValidationUnavailableFiles.length + embeddedScriptSyntaxChecks.length, physicalSourceFiles: sourceFiles.length, embeddedHtmlScripts: embeddedScripts.length, unsupportedSourceFiles: scanUnsupportedSourceFiles.length, unsupportedSourceFileSamples: scanUnsupportedSourceFiles.slice(0, 20), syntaxValidationUnavailable: syntaxValidationUnavailableFiles.length, truncated: sourceScanTruncated }, dockerfileInventory: { filesDiscovered: dockerfiles.length, paths: dockerfiles.slice(0, 20), truncated: Math.max(0, dockerfiles.length - 20) }, repositoryYamlScan: { filesDiscovered: repositoryYamlFiles.length, filesChecked: repositoryYamlChecks.length, invalidFiles: repositoryYamlChecks.filter(item => !item.passed).length }, repositoryYamlChecks, embeddedScriptScan: { htmlFilesChecked: htmlFiles.length, scriptsDiscovered: embeddedScripts.length, scriptsChecked: embeddedScriptSyntaxChecks.length },
    externalHtmlScriptScan: { htmlFilesChecked: htmlFiles.length, scriptsDiscovered: externalHtmlScripts.length, scriptsChecked: externalHtmlScripts.length, missingTargets: externalHtmlScripts.filter(item => !item.present).length },
    externalHtmlScripts, htmlMediaScan: { htmlFilesChecked: htmlFiles.length, referencesDiscovered: htmlMediaReferences.length, missingTargets: htmlMediaReferences.filter(item => !item.present).length }, htmlMediaReferences, htmlSemanticInventory, cssAssetScan: { stylesheetsChecked: stylesheetFiles.length, inlineStylesChecked: inlineHtmlStyles.length, referencesDiscovered: cssAssetReferences.length, missingTargets: cssAssetReferences.filter(item => !item.present).length }, cssAssetReferences, cssSyntaxScan: { stylesheetsChecked: stylesheetFiles.length, invalidFiles: cssSyntaxChecks.filter(item => !item.passed && item.detail !== "unreadable_source").length, unreadableFiles: cssSyntaxChecks.filter(item => item.detail === "unreadable_source").length }, cssSyntaxChecks, syntaxChecks, importScan: { filesChecked: importScanSources.length, sourceFilesChecked: importScanTargets.length, embeddedScriptsChecked: embeddedScriptTargets.length, excludedTestFiles: sourceFiles.filter(isTestSourcePath).length, importsChecked: importChecks.length }, importChecks, workflowInventory, workflowYamlChecks, workflowSecurityExposure, jsonScan: { filesDiscovered: jsonFiles.length, filesChecked: jsonChecks.length, invalidFiles: jsonChecks.filter(item => item.reason === "invalid_json").length, unreadableFiles: jsonChecks.filter(item => item.reason === "unreadable").length }, jsonChecks, operationalRisks, workflowChecks, isolationChecks, aiBudgetChecks, queueIntegrity, taskQueueIntegrity, recentMissionFailures, workerD1Inventory, workerScheduledD1Usage, workerTaskClaimD1Usage, workflowRouting, securityAudit, findings, independence, sourceReadCache: sourceReader.summary() };
}

/**
 * Retire only the exact historical failure whose test passed at this SHA.
 * Raw failure-ledger records remain available for audit; current health and
 * repair intake no longer treat this verified historical event as active.
 */
export function filterResolvedHistoricalRepairFindings(findings = [], taskResult, { baseSha } = {}) {
  const resolved = resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings });
  if (resolved?.status !== "not_reproduced") return Array.isArray(findings) ? findings : [];
  const diagnostic = taskResult?.result?.evidence?.diagnostic;
  const testTargetPath = resolved.test_target_path;
  const sourceTargetPath = diagnostic?.sourceTargetPath;
  return findings.filter(item => {
    if (item?.historical !== true ||
        item?.code !== "recent_github_native_mission_failure" ||
        !["isolated_repair_tests_failed", "repository_tests_failed", "unclassified_test_failure"].includes(item?.failureCode) ||
        item?.testTargetPath !== testTargetPath ||
        item?.testTargetKind !== "test") return true;
    // A passing exact-SHA test closes historical records for that exact test
    // path even when the archived record was classified as a repository-suite
    // failure. It does not close an unrelated source-level repair finding.
    if (item.failureCode === "repository_tests_failed") return false;
    if (typeof sourceTargetPath === "string") {
      return !(["isolated_repair_tests_failed", "unclassified_test_failure"].includes(item.failureCode) &&
        item.targetKind === "source" && item.targetPath === sourceTargetPath);
    }
    return !["isolated_repair_tests_failed", "unclassified_test_failure"].includes(item.failureCode);
  });
}

export function resolveConfirmedGithubNativeDiagnostic(taskResult, { baseSha, findings = [] } = {}) {
  const evidence = taskResult?.result?.evidence;
  const diagnostic = evidence?.diagnostic;
  const verification = evidence?.verification;
  if (taskResult?.executed !== true || taskResult?.status !== "completed" ||
      taskResult?.result?.success !== true || evidence?.baseSha !== baseSha ||
      !Array.isArray(verification?.checks)) return null;
  const failureCodes = diagnostic?.failureCodes;
  if (Array.isArray(failureCodes) && failureCodes.includes("repository_tests_failed")) {
    // Repository-suite failures are reproduced against the exact test artifact
    // only. A passing rerun closes stale history; a reproduced failure is
    // returned for root-cause analysis and never authorizes a source patch.
    const testTargetPath = diagnostic?.testTargetPath;
    const expectedTriageDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey: diagnostic?.rootCauseKey, testTargetPath,
      failureCodes: ["repository_tests_failed"]
    })).digest("hex");
    const testCheck = verification.checks[0];
    const exactTestOutcome = verification.status === "not_reproduced"
      ? testCheck?.exitCode === 0 && testCheck?.timedOut !== true &&
        testCheck?.runnerError == null && Number.isInteger(testCheck?.total) &&
        testCheck.total > 0 && testCheck?.failed === 0
      : verification.status === "test_failure_reproduced"
        ? testCheck?.exitCode === 1 && testCheck?.timedOut !== true &&
          testCheck?.runnerError == null && Number.isInteger(testCheck?.total) &&
          testCheck.total > 0 && Number.isInteger(testCheck?.failed) && testCheck.failed > 0
        : false;
    const exactCheck = failureCodes.length === 1 &&
      diagnostic?.rootCauseKey === "repair_test_verification" &&
      diagnostic?.digest === expectedTriageDigest &&
      typeof testTargetPath === "string" && isAllowedTestAuthoringTarget(testTargetPath) &&
      verification.checks.length === 1 && testCheck?.path === testTargetPath &&
      Number.isInteger(testCheck?.exitCode) && exactTestOutcome;
    if (!exactCheck) return null;
    if (verification.status === "not_reproduced") {
      return { status: "not_reproduced", base_sha: baseSha,
        test_target_path: testTargetPath, failure_code: "repository_tests_failed" };
    }
    if (verification.status === "test_failure_reproduced") {
      return { status: "test_failure_reproduced", base_sha: baseSha,
        test_target_path: testTargetPath, failure_code: "repository_tests_failed",
        failure_class: testCheck.failureClass || "test_failure_unclassified" };
    }
    return null;
  }
  if (Array.isArray(failureCodes) && failureCodes.length === 1 &&
      ["isolated_repair_tests_failed", "unclassified_test_failure"].includes(failureCodes[0])) {
    const failureCode = failureCodes[0];
    const testTargetPath = diagnostic.testTargetPath;
    const sourceTargetPath = diagnostic.sourceTargetPath;
    const expectedTriageDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey: diagnostic.rootCauseKey, testTargetPath,
      ...(typeof sourceTargetPath === "string" ? { sourceTargetPath } : {}),
      failureCodes: [failureCode]
    })).digest("hex");
    const testCheck = verification.checks[0];
    const sourceCheck = verification.checks[1];
    const exactTestOutcome = verification.status === "not_reproduced"
      ? testCheck?.exitCode === 0 && testCheck?.timedOut !== true &&
        testCheck?.runnerError == null && Number.isInteger(testCheck?.total) &&
        testCheck.total > 0 && testCheck?.failed === 0
      : verification.status === "test_failure_reproduced"
        ? testCheck?.exitCode === 1 && testCheck?.timedOut !== true &&
          testCheck?.runnerError == null && Number.isInteger(testCheck?.total) &&
          testCheck.total > 0 && Number.isInteger(testCheck?.failed) && testCheck.failed > 0
        : false;
    const exactCheck = diagnostic.rootCauseKey === "repair_test_verification" &&
      diagnostic.digest === expectedTriageDigest &&
      typeof testTargetPath === "string" && isAllowedTestAuthoringTarget(testTargetPath) &&
      (sourceTargetPath === undefined ||
        (typeof sourceTargetPath === "string" && isAllowedAIPatchTarget(sourceTargetPath) &&
         isAllowedInspectionPath(sourceTargetPath) && !isTestSourcePath(sourceTargetPath))) &&
      verification.checks.length === (verification.status === "test_failure_reproduced" && sourceTargetPath ? 2 : 1) &&
      testCheck?.path === testTargetPath &&
      Number.isInteger(testCheck?.exitCode) &&
      exactTestOutcome;
    if (!exactCheck) return null;
    if (verification.status === "not_reproduced") {
      return { status: "not_reproduced", base_sha: baseSha,
        test_target_path: testTargetPath, failure_code: failureCode };
    }
    if (verification.status === "test_failure_reproduced" && !sourceTargetPath) {
      return { status: "test_failure_reproduced", base_sha: baseSha,
        test_target_path: testTargetPath, failure_code: failureCode,
        failure_class: testCheck.failureClass || "test_failure_unclassified" };
    }
    if (verification.status === "test_failure_reproduced") {
      const sourceFile = Array.isArray(evidence.files)
        ? evidence.files.find(file => file?.path === sourceTargetPath) : null;
      const finding = findings.find(item =>
        item?.failureCode === failureCode &&
        item?.targetPath === sourceTargetPath &&
        item?.severity === "medium");
      if (!sourceFile || !/^[a-f0-9]{64}$/.test(String(sourceFile.sha256 || "")) ||
          sourceCheck?.path !== sourceTargetPath ||
          sourceCheck?.findingCode !== failureCode ||
          sourceCheck?.verifier !== "same_sha_source_identity" ||
          sourceCheck?.passed !== true ||
          sourceCheck?.sourceSha256 !== sourceFile.sha256 || !finding) return null;
      const findingCodes = [failureCode];
      const digest = createHash("sha256").update(JSON.stringify({
        baseSha, rootCauseKey: diagnostic.rootCauseKey, findingCodes,
        paths: [sourceTargetPath], targetPath: sourceTargetPath
      })).digest("hex");
      return {
        status: "test_failure_reproduced", base_sha: baseSha,
        test_target_path: testTargetPath,
        failure_class: testCheck.failureClass || "test_failure_unclassified",
        repair_verification: {
          status: "confirmed", base_sha: baseSha,
          target_path: sourceTargetPath, finding_code: failureCode,
          digest, verification_method: "same_sha_source_identity",
          test_target_path: testTargetPath,
          failure_class: testCheck.failureClass || "test_failure_unclassified",
          targets: [{ target_path: sourceTargetPath,
            finding_code: failureCode, source_sha256: sourceFile.sha256 }]
        }
      };
    }
    return null;
  }
  if (verification.status !== "confirmed") return null;
  const ruleByCode = {
    standalone_debugger_statement: "remove-standalone-debugger-v1",
    single_trailing_whitespace_line: "trim-single-line-trailing-whitespace-v1",
    single_standalone_console_debug: "remove-standalone-console-debug-v1",
    single_standalone_console_log: "remove-standalone-console-log-v1",
    single_standalone_console_info: "remove-standalone-console-info-v1",
    single_standalone_console_warn: "remove-standalone-console-warn-v1",
    single_standalone_console_error: "remove-standalone-console-error-v1"
  };
  const findingCodes = diagnostic?.findingCodes;
  const rootCauseKey = String(diagnostic?.rootCauseKey || "");
  if (!Array.isArray(findingCodes) || findingCodes.length !== 1 ||
      !/^[a-z0-9_:-]{1,100}$/.test(rootCauseKey) ||
      !/^[a-f0-9]{64}$/.test(String(diagnostic?.digest || ""))) return null;
  const code = findingCodes[0];
  const targetPaths = Array.isArray(diagnostic.targetPaths)
    ? diagnostic.targetPaths : [diagnostic.targetPath];
  if (code === "protected_source_syntax_invalid") {
    const targetPath = targetPaths.length === 1 ? targetPaths[0] : null;
    if (typeof targetPath !== "string" || !isAllowedControlPlaneRecoveryTarget(targetPath)) return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && ["critical", "high"].includes(String(item?.severity || "").toLowerCase()));
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.passed === false &&
      item.error_code === null && item.exit_code === 1 &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256 &&
      /(?:(?:SyntaxError|IndentationError|TabError):|Unexpected token|Invalid or unexpected token|Unexpected end of input|unterminated string|unterminated template|Invalid regular expression)/i.test(String(item.stderr || "")));
    if (!finding || !inspected || !check) return null;
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
    })).digest("hex");
    if (diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", verification_method: "same_sha_source_identity",
      base_sha: baseSha, target_path: targetPath, finding_code: code, digest: diagnostic.digest,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  if (code === "critical_source_syntax_invalid") {
    if (targetPaths.length !== 1 || typeof targetPaths[0] !== "string" ||
        !isAllowedDiagnosticSourcePath(targetPaths[0])) return null;
    const targetPath = targetPaths[0];
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && item?.severity === "high");
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.passed === false &&
      item.error_code === null && item.exit_code === 1 &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256 &&
      /(?:(?:SyntaxError|IndentationError|TabError):|Unexpected token|Invalid or unexpected token|Unexpected end of input|unterminated string|unterminated template|Invalid regular expression)/i.test(String(item.stderr || "")));
    if (!finding || !inspected || !check) return null;
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
    })).digest("hex");
    if (diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  if (code === "html_control_accessible_name_missing") {
    const targetPath = targetPaths[0];
    const controlIndex = diagnostic.controlIndex;
    const controlTag = diagnostic.controlTag;
    const controlId = diagnostic.controlId;
    const controlSourceSha256 = diagnostic.controlSourceSha256;
    if (targetPaths.length !== 1 || typeof targetPath !== "string" ||
        !isAllowedInspectionPath(targetPath) || !/\.html$/i.test(targetPath) ||
        !Number.isSafeInteger(controlIndex) || controlIndex < 1 ||
        typeof controlTag !== "string" || !/^(?:input|select|textarea)$/i.test(controlTag) ||
        (controlId !== undefined && controlId !== null && typeof controlId !== "string") ||
        !/^[a-f0-9]{64}$/.test(String(controlSourceSha256 || ""))) return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && item?.severity === "medium" &&
      Array.isArray(item.controlEvidence) && item.controlEvidence.some(control =>
        control?.controlIndex === controlIndex && control?.tag === controlTag &&
        control?.sourceSha256 === controlSourceSha256 &&
        (controlId === undefined || controlId === null || control?.id === controlId)));
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.controlIndex === controlIndex && item.controlTag === controlTag &&
      item.controlSourceSha256 === controlSourceSha256 &&
      (controlId === undefined || item.controlId === controlId) &&
      item.unnamed === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const controlEvidence = {
      controlIndex, controlTag,
      ...(controlId !== undefined ? { controlId } : {}),
      controlSourceSha256
    };
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      ...controlEvidence
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha,
      target_path: targetPath, finding_code: code, digest: diagnostic.digest,
      control_index: controlIndex, control_tag: controlTag,
      ...(controlId !== undefined ? { control_id: controlId } : {}),
      control_source_sha256: controlSourceSha256,
      ...(typeof finding.controlEvidence.find(control => control.controlIndex === controlIndex)?.type === "string"
        ? { control_type: finding.controlEvidence.find(control => control.controlIndex === controlIndex).type } : {}),
      ...(typeof finding.controlEvidence.find(control => control.controlIndex === controlIndex)?.name === "string"
        ? { control_name: finding.controlEvidence.find(control => control.controlIndex === controlIndex).name } : {}),
      ...(typeof finding.controlEvidence.find(control => control.controlIndex === controlIndex)?.placeholder === "string"
        ? { control_placeholder: finding.controlEvidence.find(control => control.controlIndex === controlIndex).placeholder } : {}) };
  }
  if (code === "css_asset_target_missing") {
    const targetPath = targetPaths[0];
    const referencedTargetPath = diagnostic.referencedTargetPath;
    const referenceSource = diagnostic.referenceSource;
    const referenceKind = diagnostic.referenceKind;
    const referenceIndex = diagnostic.referenceIndex;
    const inlineStyleIndex = diagnostic.inlineStyleIndex;
    if (targetPaths.length !== 1 || typeof targetPath !== "string" ||
        !isAllowedInspectionPath(targetPath) || !/\.(?:html|css)$/i.test(targetPath) ||
        typeof referencedTargetPath !== "string" || typeof referenceSource !== "string" ||
        !["import", "url"].includes(referenceKind) ||
        !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 ||
        (inlineStyleIndex !== undefined &&
          (!Number.isSafeInteger(inlineStyleIndex) || inlineStyleIndex < 1))) return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && item?.severity === "high" &&
      item?.referencedTargetPath === referencedTargetPath &&
      item?.referenceSource === referenceSource &&
      item?.referenceKind === referenceKind &&
      item?.referenceIndex === referenceIndex &&
      (inlineStyleIndex === undefined || item?.inlineStyleIndex === inlineStyleIndex));
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.referencedTargetPath === referencedTargetPath &&
      item.referenceSource === referenceSource &&
      item.referenceKind === referenceKind &&
      item.referenceIndex === referenceIndex &&
      (inlineStyleIndex === undefined || item.inlineStyleIndex === inlineStyleIndex) &&
      item.missing === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const referenceEvidence = {
      referencedTargetPath, referenceSource, referenceKind, referenceIndex,
      ...(Number.isSafeInteger(inlineStyleIndex) ? { inlineStyleIndex } : {})
    };
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      ...referenceEvidence
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      reference_kind: referenceKind, referenced_target_path: referencedTargetPath,
      reference_source: referenceSource, reference_index: referenceIndex,
      owner_sha256: check.sourceSha256,
      ...(Number.isSafeInteger(inlineStyleIndex) ? { inline_style_index: inlineStyleIndex } : {}) };
  }
  if (code === "html_media_target_missing" || code === "html_script_target_missing") {
    const targetPath = targetPaths[0];
    const referencedTargetPath = diagnostic.referencedTargetPath;
    const referenceSource = diagnostic.referenceSource;
    const referenceIndex = diagnostic.referenceIndex;
    const referenceTag = diagnostic.referenceTag;
    const referenceAttribute = diagnostic.referenceAttribute;
    if (targetPaths.length !== 1 || typeof targetPath !== "string" ||
        !isAllowedInspectionPath(targetPath) || !/\.html$/i.test(targetPath) ||
        typeof referencedTargetPath !== "string" || typeof referenceSource !== "string" ||
        !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 ||
        (code === "html_media_target_missing" &&
          (typeof referenceTag !== "string" || typeof referenceAttribute !== "string")) ||
        (code === "html_script_target_missing" &&
          (referenceTag !== "script" || referenceAttribute !== "src"))) return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && item?.severity === "high" &&
      item?.referencedTargetPath === referencedTargetPath &&
      item?.referenceSource === referenceSource &&
      item?.referenceIndex === referenceIndex &&
      ((code !== "html_media_target_missing" && code !== "html_script_target_missing") ||
        (item?.referenceTag === referenceTag && item?.referenceAttribute === referenceAttribute)));
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.referencedTargetPath === referencedTargetPath &&
      item.referenceSource === referenceSource &&
      item.referenceIndex === referenceIndex &&
      ((code !== "html_media_target_missing" && code !== "html_script_target_missing") ||
        (item.referenceTag === referenceTag && item.referenceAttribute === referenceAttribute)) &&
      item.missing === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const referenceEvidence = {
      referencedTargetPath, referenceSource,
      ...(typeof referenceTag === "string" ? { referenceTag } : {}),
      ...(typeof referenceAttribute === "string" ? { referenceAttribute } : {}),
      referenceIndex
    };
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      ...referenceEvidence
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      ...(code === "html_script_target_missing" ? {
        referenced_target_path: referencedTargetPath,
        reference_source: referenceSource,
        reference_tag: referenceTag,
        reference_attribute: referenceAttribute,
        reference_index: referenceIndex,
        owner_sha256: inspected.sha256
      } : {}) };
  }
  if (code === "embedded_html_script_syntax_invalid") {
    const targetPath = targetPaths[0];
    const scriptIndex = diagnostic.inlineScriptIndex;
    const scriptSha = diagnostic.inlineScriptSha256;
    const moduleScript = diagnostic.scriptModule;
    if (targetPaths.length !== 1 || typeof targetPath !== "string" ||
        !isAllowedInspectionPath(targetPath) || !/\.html$/i.test(targetPath) ||
        !Number.isSafeInteger(scriptIndex) || scriptIndex < 1 ||
        !/^[a-f0-9]{64}$/.test(String(scriptSha || "")) ||
        typeof moduleScript !== "boolean") return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && item?.severity === "high" &&
      item?.inlineScriptIndex === scriptIndex &&
      item?.inlineScriptSha256 === scriptSha &&
      item?.scriptModule === moduleScript);
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    // Inline-script syntax checks are keyed by the scanner's virtual path
    // (page.html#inline-script-N), while the repair target is the owning HTML page.
    // Match both identities explicitly; comparing the check path to targetPath
    // made every confirmed inline-script repair mission ineligible.
    const check = verification.checks.find(item =>
      item?.path === targetPath + "#inline-script-" + scriptIndex && item.findingCode === code &&
      item.inlineScriptIndex === scriptIndex &&
      item.inlineScriptSha256 === scriptSha &&
      item.scriptModule === moduleScript &&
      item.syntaxError === true && item.passed === true &&
      item.error_code === null && item.exit_code === 1 &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      inlineScriptIndex: scriptIndex, inlineScriptSha256: scriptSha,
      scriptModule: moduleScript
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      inline_script_index: scriptIndex,
      inline_script_sha256: scriptSha,
      script_module: moduleScript,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: inspected.sha256 }] };
  }
  if (code === "repository_json_invalid") {
    if (targetPaths.length !== 1 || typeof targetPaths[0] !== "string" ||
        !isAllowedAIPatchTarget(targetPaths[0]) || !/\.jsonc?$/i.test(targetPaths[0])) return null;
    const targetPath = targetPaths[0];
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && ["critical", "high"].includes(String(item?.severity || "").toLowerCase()));
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.invalid === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  if (code === "python_relative_import_target_missing" || code === "python_absolute_import_target_missing") {
    const relativeImport = code === "python_relative_import_target_missing";
    if (targetPaths.length !== 1 || typeof targetPaths[0] !== "string" ||
        !isAllowedDiagnosticSourcePath(targetPaths[0]) || !/\.py$/i.test(targetPaths[0]) ||
        typeof diagnostic.missingSpecifier !== "string" ||
        !isSafePythonImportSpecifier(diagnostic.missingSpecifier, relativeImport)) return null;
    const targetPath = targetPaths[0];
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && ["critical", "high"].includes(String(item?.severity || "").toLowerCase()) &&
      item?.missingSpecifier === diagnostic.missingSpecifier);
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.missingSpecifier === diagnostic.missingSpecifier &&
      item.missing === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      missingSpecifier: diagnostic.missingSpecifier
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      missing_specifier: diagnostic.missingSpecifier,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  if (code === "protected_relative_import_target_missing") {
    const targetPath = targetPaths.length === 1 ? targetPaths[0] : null;
    if (typeof targetPath !== "string" || !isAllowedControlPlaneRecoveryTarget(targetPath) ||
        targetPath.split("/").some(part => !part || part === "." || part === "..") ||
        typeof diagnostic.missingSpecifier !== "string" ||
        !isSafeRelativeImportSpecifier(diagnostic.missingSpecifier)) return null;
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && ["critical", "high"].includes(String(item?.severity || "").toLowerCase()) &&
      item?.missingSpecifier === diagnostic.missingSpecifier);
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.missingSpecifier === diagnostic.missingSpecifier &&
      item.missing === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      missingSpecifier: diagnostic.missingSpecifier
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", verification_method: "same_sha_source_identity",
      base_sha: baseSha, target_path: targetPath, finding_code: code, digest: diagnostic.digest,
      missing_specifier: diagnostic.missingSpecifier,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  if (code === "relative_import_target_missing") {
    if (targetPaths.length !== 1 || typeof targetPaths[0] !== "string" ||
        !isAllowedDiagnosticSourcePath(targetPaths[0]) ||
        targetPaths[0].split("/").some(part => !part || part === "." || part === "..") ||
        typeof diagnostic.missingSpecifier !== "string" ||
        !isSafeRelativeImportSpecifier(diagnostic.missingSpecifier)) return null;
    const targetPath = targetPaths[0];
    const finding = findings.find(item => (item?.code === code || item?.failureCode === code) &&
      item?.targetPath === targetPath && ["critical", "high"].includes(String(item?.severity || "").toLowerCase()) &&
      item?.missingSpecifier === diagnostic.missingSpecifier);
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.missingSpecifier === diagnostic.missingSpecifier &&
      item.missing === true && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath,
      missingSpecifier: diagnostic.missingSpecifier
    })).digest("hex");
    if (!finding || !inspected || !check || diagnostic.digest !== expectedDigest) return null;
    return { status: "confirmed", base_sha: baseSha, target_path: targetPath,
      finding_code: code, digest: diagnostic.digest,
      missing_specifier: diagnostic.missingSpecifier,
      targets: [{ target_path: targetPath, finding_code: code, source_sha256: check.sourceSha256 }] };
  }
  const ruleId = ruleByCode[code];
  if (!ruleId) {
    const knownSpecializedCodes = new Set([
      "critical_source_syntax_invalid", "protected_source_syntax_invalid",
      "protected_relative_import_target_missing", "html_control_accessible_name_missing",
      "css_asset_target_missing", "html_media_target_missing",
      "html_script_target_missing", "embedded_html_script_syntax_invalid",
      "repository_json_invalid", "python_relative_import_target_missing",
      "python_absolute_import_target_missing", "relative_import_target_missing"
    ]);
    const recoveryTarget = targetPaths.length === 1 && isAllowedControlPlaneRecoveryTarget(targetPaths[0]);
    if (knownSpecializedCodes.has(code) || targetPaths.length < 1 || targetPaths.length > MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE ||
        diagnostic?.targetPath !== targetPaths[0] ||
        new Set(targetPaths).size !== targetPaths.length ||
        targetPaths.some(path => typeof path !== "string" ||
          (!isAllowedAIPatchTarget(path) && !(recoveryTarget && isAllowedControlPlaneRecoveryTarget(path))) ||
          (!isAllowedDiagnosticSourcePath(path) && !(recoveryTarget && isAllowedControlPlaneRecoveryTarget(path))) ||
          path.split("/").some(part => !part || part === "." || part === ".."))) return null;
    const findingsByPath = targetPaths.map(targetPath => findings.find(item =>
      (item?.code === code || item?.failureCode === code) && item?.targetPath === targetPath &&
      ["critical", "high", "medium", "low"].includes(String(item?.severity || "").toLowerCase())));
    const inspectedByPath = targetPaths.map(targetPath => Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null);
    const checksByPath = targetPaths.map(targetPath => verification.checks.find(item =>
      item?.path === targetPath && item.findingCode === code &&
      item.verifier === "same_sha_source_identity" && item.passed === true &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || ""))));
    const exactEvidence = targetPaths.every((targetPath, index) =>
      findingsByPath[index] && inspectedByPath[index] && checksByPath[index] &&
      inspectedByPath[index].sha256 === checksByPath[index].sourceSha256);
    const expectedDigest = createHash("sha256").update(JSON.stringify({
      baseSha, rootCauseKey, findingCodes, paths: targetPaths,
      targetPath: targetPaths[0], ...(targetPaths.length > 1 ? { targetPaths } : {})
    })).digest("hex");
    if (!exactEvidence || diagnostic.digest !== expectedDigest) return null;
    const targets = targetPaths.map((targetPath, index) => ({
      target_path: targetPath, finding_code: code,
      source_sha256: checksByPath[index].sourceSha256
    }));
    return {
      status: "confirmed", base_sha: baseSha, target_path: targetPaths[0],
      finding_code: code, digest: diagnostic.digest,
      verification_method: "same_sha_source_identity", targets
    };
  }
  if (targetPaths.length < 1 || targetPaths.length > 240 ||
      new Set(targetPaths).size !== targetPaths.length ||
      targetPaths.some(path => typeof path !== "string" ||
        !isAllowedDiagnosticSourcePath(path) ||
        path.split("/").some(part => !part || part === "." || part === ".."))) return null;
  const expectedDigest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: targetPaths,
    targetPath: targetPaths[0], ...(targetPaths.length > 1 ? { targetPaths } : {})
  })).digest("hex");
  if (diagnostic.digest !== expectedDigest) return null;
  const targets = [];
  for (const targetPath of targetPaths) {
    const inspected = Array.isArray(evidence.files)
      ? evidence.files.find(file => file?.path === targetPath) : null;
    const check = verification.checks.find(item =>
      item?.path === targetPath && item.passed === true &&
      item.ruleId === ruleId && item.matchedCount === 1 &&
      /^[a-f0-9]{64}$/.test(String(item.sourceSha256 || "")) &&
      inspected?.sha256 === item.sourceSha256
    );
    const finding = findings.find(item =>
      (item?.code === code || item?.failureCode === code) && item?.targetPath === targetPath && item?.severity === "medium"
    );
    if (!check || !finding) return null;
    targets.push({ target_path: targetPath, finding_code: code,
      rule_id: ruleId, source_sha256: check.sourceSha256 });
  }
  return {
    status: "confirmed", base_sha: baseSha,
    target_path: targets[0].target_path, finding_code: code,
    digest: diagnostic.digest, targets
  };
}

/** Test-only PRs must not block source-repair intake while awaiting human merge. */
export function isBlockingGithubNativeMergeGate(entry = {}) {
  const mission = entry?.mission || {};
  return mission.source !== "github_native_self_evolution_test_authoring" &&
    mission.mode !== "bounded_test_authoring" &&
    mission.scope?.lane !== "test_authoring";
}

export function combineGithubNativeRepositoryTestEvidence(testEvidence, pythonTestEvidence, baseSha) {
  const summary = testEvidence?.summary || {};
  const nodeTestsPassed = Number.isSafeInteger(summary.passed) ? summary.passed : 0;
  const nodeTestsFailed = Number.isSafeInteger(summary.failed)
    ? summary.failed
    : (testEvidence?.valid === true && testEvidence?.passed === true ? 0 : 1);
  const pythonTestsPassed = Number.isSafeInteger(pythonTestEvidence?.tests_passed) ? pythonTestEvidence.tests_passed : 0;
  const pythonTestsFailed = Number.isSafeInteger(pythonTestEvidence?.tests_failed) ? pythonTestEvidence.tests_failed : 1;
  const pythonTestSuites = Array.isArray(pythonTestEvidence?.test_suites) ? pythonTestEvidence.test_suites : [];
  const nodePassed = testEvidence?.valid === true && testEvidence?.passed === true;
  const pythonPassed = pythonTestEvidence?.passed === true;
  const failedPythonTests = pythonTestSuites.flatMap(suite =>
    (Array.isArray(suite.failed_tests) ? suite.failed_tests : []).map(item =>
      (item.test_file || suite.root || "python") + ": " + item.test_id
    )
  );
  const failedTests = [
    ...(Array.isArray(testEvidence?.failedTests) ? testEvidence.failedTests : []),
    ...failedPythonTests
  ];
  const failureDetails = [
    ...(Array.isArray(testEvidence?.failureDetails) ? testEvidence.failureDetails : []),
    ...(Array.isArray(pythonTestEvidence?.failure_details) ? pythonTestEvidence.failure_details : [])
  ];
  const testsPassed = nodeTestsPassed + pythonTestsPassed;
  const testsFailed = nodeTestsFailed + pythonTestsFailed;
  return {
    status: nodePassed && pythonPassed ? "passed" : "failed",
    baseSha, testsPassed, testsFailed, testTotal: testsPassed + testsFailed,
    failureClass: !nodePassed ? (testEvidence?.failureClass || "test_evidence_invalid")
      : !pythonPassed ? (pythonTestEvidence?.failure_class || "python_test_failure") : "none",
    failedTests: failedTests.slice(0, 8),
    failedTestsTruncated: Math.max(0,
      (Number.isSafeInteger(testEvidence?.failedTestsTruncated) ? testEvidence.failedTestsTruncated : 0) +
      failedTests.length - Math.min(8, failedTests.length)),
    failureDetails: failureDetails.slice(0, 8),
    pythonTestFileCount: Number.isSafeInteger(pythonTestEvidence?.test_file_count) ? pythonTestEvidence.test_file_count : 0,
    pythonTestFiles: Array.isArray(pythonTestEvidence?.test_files) ? pythonTestEvidence.test_files.slice(0, 100) : [],
    pythonTestTotal: Number.isSafeInteger(pythonTestEvidence?.test_total) ? pythonTestEvidence.test_total : 0,
    pythonTestsPassed, pythonTestsFailed,
    pythonTestRootsChecked: Array.isArray(pythonTestEvidence?.roots_checked) ? pythonTestEvidence.roots_checked : [],
    pythonTestSuites: pythonTestSuites.slice(0, 3).map(suite => ({
      root: suite.root, test_file_count: suite.test_file_count, test_total: suite.test_total,
      tests_passed: suite.tests_passed, tests_failed: suite.tests_failed,
      passed: suite.passed, failure_class: suite.failure_class,
      failed_tests: (suite.failed_tests || []).slice(0, 8)
    }))
  };
}

export function runGithubNativeIntelligenceTick(options = {}) {
  const startedAt = new Date().toISOString();
  const baseSha = (options.baseSha || runGit(["rev-parse", "HEAD"])).toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(baseSha)) {
    return { success: false, mode: "github_native", reason: "invalid_base_sha",
      startedAt, finishedAt: new Date().toISOString() };
  }
  const observed = typeof options.observeFindings === "function"
    ? options.observeFindings({ baseSha })
    : observeGithubNativeFindings({ baseSha });
  observed.findings = filterResolvedHistoricalRepairFindings(
    observed.findings, options.diagnosticTaskResult, { baseSha }
  );
  const findingGroups = () => groupDiagnosticFindings(observed.findings);
  observed.findingGroups = findingGroups();
  if (options.diagnosticsOnly === true) {
    const operationalRisks = Array.isArray(observed.operationalRisks) ? observed.operationalRisks : [];
    const healthy = observed.findings.length === 0 && operationalRisks.length === 0;
    const result = {
      success: true, healthy, mode: "diagnostics_only", executionDisabled: true,
      reason: "repair_execution_disabled_by_policy", baseSha, startedAt,
      finishedAt: new Date().toISOString(), independence: observed.independence,
      diagnostics: observed, findings: observed.findings, findingGroups: findingGroups(), operationalRisks,
      rootCauseAnalysis: options.diagnosticRootCauseAnalysis || null,
      selfRepair: { skipped: true, reason: "diagnostics_only" }, execution: null, queue: null,
      nextActions: buildGithubNativeNextActions(observed.findings, operationalRisks)
    };
    if (options.outputPath) writeFileSync(options.outputPath, JSON.stringify(result, null, 2));
    return result;
  }
  // Only the durable bounded-repair workflow owns the persisted mission queue.
  // Its state-restore step runs before this tick; the hourly diagnostics workflow
  // must not create ephemeral duplicate test missions.
  let repositoryTestMission = null;
  if (shouldEnqueueRepositoryTestMission({
    workflowRef: process.env.GITHUB_WORKFLOW_REF,
    explicit: process.env.MEHRAN_ENQUEUE_REPOSITORY_TEST_MISSION === "true"
  })) {
    try {
      repositoryTestMission = enqueueRepositoryTestMission({ baseSha });
    } catch (error) {
      observed.findings.push({
        severity: "high", code: "repository_test_mission_enqueue_failed",
        detail: String(error?.message || error).slice(0, 180)
      });
    }
  }
  let queueReadError = null;
  let queued = [];
  let awaitingMerge = [];
  let failedMissions = [];
  try {
    queued = listGithubNativeMissions("queued");
    awaitingMerge = listGithubNativeMissions("awaiting_merge");
    failedMissions = listGithubNativeMissions("failed");
  } catch (error) {
    queueReadError = String(error?.message || error).slice(0, 240);
    observed.findings.push({ severity: "high", code: "queue_read_failed", detail: queueReadError });
  }
  const blockingQueued = queued.filter(entry => isBlockingGithubNativeRepairWorkPackage(entry, { baseSha }));
  let enqueueResult = { skipped: true, reason: "not_attempted" };
  if (queueReadError) {
    enqueueResult = { skipped: true, reason: "queue_unreadable" };
  } else if (blockingQueued.length) {
    enqueueResult = {
      skipped: true, reason: "active_work_package_exists",
      queued: blockingQueued.length,
      nonBlockingTestAuthoring: queued.length - blockingQueued.length
    };
  } else if (awaitingMerge.some(isBlockingGithubNativeMergeGate)) {
    // Only source-repair PRs gate another repair. Additive test-authoring PRs
    // do not modify production sources and must not starve independent repairs.
    const blockingAwaitingMerge = awaitingMerge.filter(isBlockingGithubNativeMergeGate);
    enqueueResult = {
      skipped: true, reason: "repair_pr_awaiting_merge",
      awaitingMerge: blockingAwaitingMerge.length,
      nonBlockingTestAuthoring: awaitingMerge.length - blockingAwaitingMerge.length
    };
  } else {
    const resolvedDiagnostic = resolveConfirmedGithubNativeDiagnostic(
      options.diagnosticTaskResult, { baseSha, findings: observed.findings }
    );
    const diagnosticVerification = resolvedDiagnostic?.status === "test_failure_reproduced"
      ? resolvedDiagnostic.repair_verification : resolvedDiagnostic;
    if (!resolvedDiagnostic) {
      enqueueResult = { skipped: true, reason: "confirmed_same_sha_diagnostic_required" };
    } else if (resolvedDiagnostic.status === "not_reproduced") {
      enqueueResult = { skipped: true, reason: "historical_repair_test_failure_not_reproduced",
        testTargetPath: diagnosticVerification.test_target_path };
    } else if (resolvedDiagnostic.status === "test_failure_reproduced" && !diagnosticVerification) {
      const rootCause = options.diagnosticRootCauseAnalysis;
      const verifiedRootCause = rootCause?.status === "analyzed" &&
        rootCause?.baseSha === baseSha && rootCause?.testTargetPath === resolvedDiagnostic.test_target_path &&
        rootCause?.result?.ok === true && rootCause.result?.baseSha === baseSha &&
        rootCause.result?.testTargetPath === resolvedDiagnostic.test_target_path &&
        rootCause.result?.patchAuthorized === false;
      if (verifiedRootCause) {
        const analysis = rootCause.result.analysis;
        const rootCauseSummary = {
          classification: analysis?.classification || "inconclusive",
          confidence: analysis?.confidence ?? null,
          candidateTargets: analysis?.candidateTargets || [],
          repairDisposition: analysis?.repairDisposition || "manual_review"
        };
        try {
          const reviewRecord = persistGithubNativeRootCauseReview({
            baseSha,
            requestId: rootCause.result.requestId,
            failureCode: rootCause.failureCode,
            testTargetPath: resolvedDiagnostic.test_target_path,
            analysis,
            failureEvidence: rootCause.result.failureEvidence
          });
          enqueueResult = {
            skipped: true,
            reason: reviewRecord.verificationTask
              ? "root_cause_candidate_queued_for_read_only_verification"
              : "root_cause_candidate_recorded_for_manual_review",
            reviewRecord,
            ...(reviewRecord.verificationTask ? { verificationTask: reviewRecord.verificationTask } : {}),
            testTargetPath: resolvedDiagnostic.test_target_path,
            failureClass: resolvedDiagnostic.failure_class,
            rootCauseAnalysis: rootCauseSummary
          };
        } catch (error) {
          enqueueResult = {
            skipped: true, reason: "root_cause_review_persistence_failed",
            detail: String(error?.message || error).slice(0, 180),
            testTargetPath: resolvedDiagnostic.test_target_path,
            failureClass: resolvedDiagnostic.failure_class,
            rootCauseAnalysis: rootCauseSummary
          };
        }
      } else {
        enqueueResult = {
          skipped: true, reason: "exact_test_failure_reproduced_requires_root_cause_analysis",
          testTargetPath: resolvedDiagnostic.test_target_path,
          failureClass: resolvedDiagnostic.failure_class,
          rootCauseAnalysisStatus: rootCause?.status || "not_provided"
        };
      }
    } else if (hasFailedGithubNativeRepairForDiagnostic(failedMissions, {
      baseSha, diagnosticVerification
    })) {
      enqueueResult = {
        skipped: true, reason: "same_finding_already_failed_on_current_base",
        failedMission: true
      };
    } else {
      const verifiedTargets = Array.isArray(diagnosticVerification.targets)
        ? diagnosticVerification.targets : [{ target_path: diagnosticVerification.target_path,
            finding_code: diagnosticVerification.finding_code }];
      const verifiedFindings = observed.findings.filter(item =>
        verifiedTargets.some(target => matchesVerifiedGithubNativeFinding(item, target)) &&
        (diagnosticVerification.missing_specifier === undefined ||
          item?.missingSpecifier === diagnosticVerification.missing_specifier) &&
        (diagnosticVerification.referenced_target_path === undefined ||
          item?.referencedTargetPath === diagnosticVerification.referenced_target_path) &&
        (diagnosticVerification.reference_source === undefined ||
          item?.referenceSource === diagnosticVerification.reference_source) &&
        (diagnosticVerification.reference_index === undefined ||
          item?.referenceIndex === diagnosticVerification.reference_index) &&
        (diagnosticVerification.reference_kind === undefined ||
          item?.referenceKind === diagnosticVerification.reference_kind) &&
        (diagnosticVerification.inline_style_index === undefined ||
          (item?.inlineStyleIndex || undefined) === diagnosticVerification.inline_style_index) &&
        (diagnosticVerification.reference_tag === undefined ||
          item?.referenceTag === diagnosticVerification.reference_tag) &&
        (diagnosticVerification.reference_attribute === undefined ||
          item?.referenceAttribute === diagnosticVerification.reference_attribute) &&
        (diagnosticVerification.inline_script_index === undefined ||
          item?.inlineScriptIndex === diagnosticVerification.inline_script_index) &&
        (diagnosticVerification.inline_script_sha256 === undefined ||
          item?.inlineScriptSha256 === diagnosticVerification.inline_script_sha256) &&
        (diagnosticVerification.control_index === undefined ||
          item?.controlEvidence?.some(control =>
            control?.controlIndex === diagnosticVerification.control_index &&
            control?.tag === diagnosticVerification.control_tag &&
            control?.sourceSha256 === diagnosticVerification.control_source_sha256 &&
            (control?.id || null) === (diagnosticVerification.control_id || null)))
      );
      const planned = buildGithubNativeSelfRepairMission({
        baseSha, findings: verifiedFindings, runId: options.runId || "",
        diagnosticVerification
      });
      if (planned.skipped) enqueueResult = planned;
      else {
        try { enqueueResult = { skipped: false, ...enqueueGithubNativeMission(planned.mission) }; }
        catch (error) {
          const detail = String(error?.message || error).slice(0, 240);
          observed.findings.push({ severity: "high", code: "queue_enqueue_failed", detail });
          enqueueResult = { skipped: true, reason: "queue_write_failed", detail };
        }
      }
    }
  }
  let execution = null;
  if (!queueReadError) {
    try {
      const next = claimNextGithubNativeMission();
      if (next) {
        let missionDiagnostics = observed;
        const requestedActions = Array.isArray(next.mission?.scope?.allowed_actions)
          ? next.mission.scope.allowed_actions : [];
        if (requestedActions.includes("run_repository_tests")) {
          // Execute both first-party Node and Python test lanes against this
          // exact checked-out commit. Never substitute another workflow SHA.
          const testRun = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
            encoding: "utf8", timeout: 240000, maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
          });
          const testEvidence = summarizeIntelligenceTestOutput({
            stdout: String(testRun.stdout || ""),
            stderr: String(testRun.stderr || testRun.error?.message || ""),
            exitCode: Number.isInteger(testRun.status) ? testRun.status : 1
          });
          const pythonTestEvidence = runGithubNativePythonTestSuites(baseSha);
          missionDiagnostics = {
            ...observed,
            repositoryTests: combineGithubNativeRepositoryTestEvidence(testEvidence, pythonTestEvidence, baseSha)
          };
        }
        execution = executeGithubNativeMission(next, { baseSha, diagnostics: missionDiagnostics });
      }
    } catch (error) {
      const detail = String(error?.message || error).slice(0, 240);
      observed.findings.push({ severity: "high", code: "queue_execution_failed", detail });
      execution = { success: false, reason: "queue_execution_failed", error: detail };
    }
  }
  let queue = null;
  try { queue = githubNativeQueueDigest(); }
  catch (error) {
    const detail = String(error?.message || error).slice(0, 240);
    observed.findings.push({ severity: "high", code: "queue_digest_failed", detail });
    queue = { available: false, error: detail };
  }
  if (execution?.success === false) {
    observed.findings.push({
      severity: "high", code: "mission_execution_failed",
      detail: String(execution.error || execution.reason || "mission_execution_failed").slice(0, 240)
    });
  }
  const healthy = observed.findings.length === 0 && observed.operationalRisks.length === 0;
  const operationalRiskInspection = resolveReadOnlyOperationalRiskInspection(
    options.diagnosticTaskResult, { baseSha }
  );
  const result = {
    success: true, mode: "github_native", healthy, baseSha,
    startedAt, finishedAt: new Date().toISOString(),
    independence: observed.independence, inventory: observed.inventory,
    diagnostics: {
      scanCompleteness: observed.scanCompleteness, sourceScan: observed.sourceScan, embeddedScriptScan: observed.embeddedScriptScan, externalHtmlScriptScan: observed.externalHtmlScriptScan, htmlMediaScan: observed.htmlMediaScan, htmlSemanticInventory: observed.htmlSemanticInventory, cssAssetScan: observed.cssAssetScan, syntaxChecks: observed.syntaxChecks, importScan: observed.importScan, importChecks: observed.importChecks, workflowInventory: observed.workflowInventory, workflowYamlChecks: observed.workflowYamlChecks, workflowSecurityExposure: observed.workflowSecurityExposure, jsonScan: observed.jsonScan, jsonChecks: observed.jsonChecks, operationalRisks: observed.operationalRisks, workflowChecks: observed.workflowChecks,
      isolationChecks: observed.isolationChecks, aiBudgetChecks: observed.aiBudgetChecks, queueIntegrity: observed.queueIntegrity, taskQueueIntegrity: observed.taskQueueIntegrity, recentMissionFailures: observed.recentMissionFailures,
      workerD1Inventory: observed.workerD1Inventory, workerScheduledD1Usage: observed.workerScheduledD1Usage, workerTaskClaimD1Usage: observed.workerTaskClaimD1Usage, workflowRouting: observed.workflowRouting, securityAudit: observed.securityAudit, sourceReadCache: observed.sourceReadCache,
      findingGroups: findingGroups(),
      repositoryTests: execution?.checks?.find(item => item.name === "action_dispatch:run_repository_tests") ? {
        status: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").passed ? "passed" : "failed",
        baseSha,
        testsPassed: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").tests_passed,
        testsFailed: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").tests_failed,
        testTotal: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").tests_total,
        failureClass: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").failure_class,
        failedTests: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").failed_tests || [],
        failedTestsTruncated: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").failed_tests_truncated || 0,
        pythonTestFileCount: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_test_file_count || 0,
        pythonTestFiles: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_test_files || [],
        pythonTestTotal: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_test_total || 0,
        pythonTestsPassed: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_tests_passed || 0,
        pythonTestsFailed: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_tests_failed || 0,
        pythonTestRootsChecked: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_test_roots_checked || [],
        pythonTestSuites: execution.checks.find(item => item.name === "action_dispatch:run_repository_tests").python_test_suites || []
      } : null
    },
    findings: observed.findings, findingGroups: findingGroups(), selfRepair: enqueueResult, execution,
    rootCauseAnalysis: options.diagnosticRootCauseAnalysis || null,
    repositoryTestMission,
    operationalRiskInspection,
    queue,
    nextActions: buildGithubNativeNextActions(observed.findings, observed.operationalRisks)
  };
  if (options.outputPath) writeFileSync(options.outputPath, JSON.stringify(result, null, 2));
  return result;
}
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("intelligence-github-native-tick.mjs")) {
  let diagnosticTaskResult = null;
  let diagnosticRootCauseAnalysis = null;
  let cachedDiagnostics = null;
  const diagnosticsInputPath = process.env.GITHUB_NATIVE_DIAGNOSTICS_INPUT;
  if (diagnosticsInputPath && existsSync(diagnosticsInputPath)) {
    try {
      const report = JSON.parse(readFileSync(diagnosticsInputPath, "utf8"));
      const currentSha = runGit(["rev-parse", "HEAD"]).toLowerCase();
      cachedDiagnostics = resolveCachedGithubNativeDiagnostics(report, currentSha);
      if (!cachedDiagnostics) console.warn("[github-native-tick] cached diagnostics rejected; base SHA or schema mismatch.");
    } catch (error) { console.warn("[github-native-tick] cached diagnostics unavailable: " + String(error?.message || error)); }
  }
  const rootCausePath = process.env.GITHUB_NATIVE_ROOT_CAUSE_RESULT_PATH;
  if (rootCausePath && existsSync(rootCausePath)) {
    try { diagnosticRootCauseAnalysis = JSON.parse(readFileSync(rootCausePath, "utf8")); }
    catch (error) { console.warn("[github-native-tick] root-cause result rejected: " + String(error?.message || error)); }
  }
  const taskResultPath = process.env.GITHUB_NATIVE_TASK_RESULT_PATH;
  if (taskResultPath) {
    if (!existsSync(taskResultPath)) {
    } else {
      try {
        const rawTaskResult = readFileSync(taskResultPath, "utf8");
        if (!rawTaskResult.trim()) throw new Error("task_result_file_empty");
        diagnosticTaskResult = JSON.parse(rawTaskResult);
      } catch (error) {
        console.warn("[github-native-tick] task result file rejected: " + String(error?.message || error));
      }
    }
  }
  const result = runGithubNativeIntelligenceTick({
    outputPath: process.env.GITHUB_NATIVE_TICK_OUT || undefined,
    runId: process.env.GITHUB_RUN_ID || "",
    diagnosticsOnly: process.env.GITHUB_NATIVE_DIAGNOSTICS_ONLY === "true",
    observeFindings: cachedDiagnostics ? () => structuredClone(cachedDiagnostics) : undefined,
    diagnosticTaskResult,
    diagnosticRootCauseAnalysis
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.success !== true) process.exitCode = 1;
}
