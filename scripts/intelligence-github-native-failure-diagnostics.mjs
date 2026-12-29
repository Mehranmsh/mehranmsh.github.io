/**
 * Bounded diagnostics for recent GitHub-native mission failures.
 * Reads only mission metadata and allowlisted failed-check identifiers.
 * Never emits objectives, raw errors, credentials, or private payloads.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isAllowedInspectionPath, isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedTestAuthoringTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";
import { isExactTestFailureCode, isTestAuthoringFailureCode, isTestTargetFailureCode } from "./intelligence-test-failure-policy.mjs";
import { classifyIsolatedTestFailureClasses } from "./intelligence-test-failure-classifier.mjs";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const ALLOWED_PATHS = new Set([
  "worker.js",
  "wrangler.jsonc",
  "scripts/intelligence-github-native-tick.mjs",
  "scripts/intelligence-github-native-queue.mjs",
  ".github/workflows/intelligence-github-native.yml"
]);

function safeMissionShortId(value) {
  const id = typeof value === "string" ? value : "unknown";
  return id.startsWith("evolution-") ? id.slice("evolution-".length, "evolution-".length + 8) : id.slice(0, 8);
}

function isTestAuthoringMission(mission) {
  return mission?.mode === "github_native_ai_test_authoring" ||
    mission?.mode === "bounded_test_authoring" ||
    mission?.outcome?.mode === "github_native_ai_test_authoring" ||
    mission?.scope?.lane === "test_authoring";
}
function safeFailedChecks(mission) {
  const values = Array.isArray(mission?.outcome?.failed_checks)
    ? mission.outcome.failed_checks
    : Array.isArray(mission?.outcome?.checks)
      ? mission.outcome.checks.filter(item => item?.passed === false).map(item => item.name)
      : [];
  const mappedChecks = values.flatMap(value => {
    if (typeof value !== "string") return [];
    if (value.startsWith("path_exists:")) {
      const path = value.slice("path_exists:".length);
      return ALLOWED_PATHS.has(path) ? ["critical_path_missing"] : [];
    }
    if (value === "wrangler_parse") return ["wrangler_config_parse_failed"];
    if (value === "no_minute_level_cron") return ["worker_minute_cron_detected"];
    if (value === "bounded_repair_executor") return ["bounded_repair_executor_unavailable"];
    if (value === "action_dispatch:run_repository_tests") return ["repository_tests_failed"];
    if (value === "automatic_ai_disabled") return ["legacy_automatic_ai_flag_policy_mismatch"];
    return [];
  });
  // Repair-runner outcomes use a bounded error code instead of failed_checks.
  // Map only exact known codes; never surface raw error text or provider payloads.
  const repairErrorCodes = new Map([
    ["model_request_failed", "ai_model_request_failed"],
    ["generated_test_contract_invalid", "isolated_test_authoring_failed"],
    ["test_authoring_source_mapping_invalid", "isolated_test_authoring_failed"],
    ["source_target_exceeds_test_authoring_limit", "isolated_test_authoring_failed"],
    ["model_diff_encoding_invalid", "ai_model_output_invalid"],
    // This is a known legacy queue retirement, not a current code defect.
    ["legacy_test_authoring_lane_retired", "legacy_test_authoring_lane_retired"],
    ["model_output_not_json", "ai_model_output_invalid"],
    ["model_output_invalid", "ai_model_output_invalid"],
    ["stale_base_sha", "test_authoring_stale_base_sha"],
    ["isolated_repository_tests_not_verified_pass", "isolated_repair_tests_failed"],
    ["isolated_new_test_not_verified_pass", "isolated_test_authoring_failed"],
    ["isolated_test_suite_not_verified_pass", "isolated_test_authoring_failed"],
    ["new_test_file_must_be_additive_from_line_one", "isolated_test_authoring_failed"],
    ["new_test_patch_rejected", "isolated_test_authoring_failed"],
    ["intelligence_ai_operation_not_complex", "ai_complexity_policy_blocked"],
    ["stale_mission_base_sha", "stale_repair_mission_base"],
    ["repair_branch_commit_sha_conflict", "repair_branch_integrity_conflict"],
    ["repair_push_conflict_not_confirmed", "repair_branch_integrity_conflict"],
    ["pull_request_closed_without_merge", "repair_pull_request_closed_unmerged"],
    ["pull_request_url_unverified", "repair_pull_request_unverified"],
    ["github_native_ai_patch_request_failed", "ai_patch_request_failed"],
    ["github_native_ai_patch_response_invalid", "ai_patch_response_invalid"],
    ["github_native_ai_patch_artifact_verification_failed", "ai_patch_artifact_verification_failed"]
  ]);
  const repairError = mission?.outcome?.error;
  const repairErrorCode = typeof repairError === "string"
    ? [...repairErrorCodes.keys()].find(code => repairError === code || repairError.startsWith(code + ":"))
    : null;
  if (repairErrorCode) mappedChecks.push(repairErrorCodes.get(repairErrorCode));
  const testAuthoringMission = isTestAuthoringMission(mission);
  const normalizedRepairError = String(repairError || "");
  if (testAuthoringMission && (
      normalizedRepairError === "main_commit_recheck_failed" ||
      normalizedRepairError.startsWith("pull request create failed:")
  )) {
    mappedChecks.push("isolated_test_authoring_failed");
  }
  const attempts = sanitizeIntelligenceProviderAttempts(mission?.outcome?.provider_diagnostic?.providerAttempts);
  const providerReasonCodes = new Map([
    ["daily_quota", "ai_provider_daily_quota"],
    ["quota_or_rate_limit", "ai_provider_rate_limited"],
    ["authentication_failed", "ai_provider_authentication_failed"],
    ["provider_error", "ai_provider_error"],
    ["not_configured", "ai_provider_not_configured"],
    ["budget_reservation_error", "ai_budget_reservation_failed"]
  ]);
  for (const attempt of attempts) {
    if (providerReasonCodes.has(attempt.reason)) mappedChecks.push(providerReasonCodes.get(attempt.reason));
  }
  // Preserve unknown failed-mission signals even when no source target is
  // known yet. The code is explicitly non-actionable: it enables diagnosis
  // and manual triage only, never patch authorization or queue dispatch.
  const hasUnclassifiedFailureSignal = values.some(value => typeof value === "string") ||
    (typeof repairError === "string" && repairError.trim().length > 0) ||
    (repairError && typeof repairError === "object");
  if (mappedChecks.length === 0 && !testAuthoringMission && hasUnclassifiedFailureSignal) {
    mappedChecks.push("unclassified_repair_failure");
  }
  return [...new Set(mappedChecks)].sort();
}


function classifyRepairFailureClasses(error) {
  const values = typeof error === "string"
    ? [error]
    : error && typeof error === "object"
      ? [error.name, error.code, error.message]
      : [];
  const rawText = values.filter(value => typeof value === "string").join(" ");
  const text = rawText.length <= 12000 ? rawText : rawText.slice(0, 6000) + " " + rawText.slice(-6000);
  if (!text) return [];
  const rules = [
    ["d1_internal_error", /d1_internal_error|D1 internal error|D1_ERROR/i],
    ["d1_json1_unsupported", /d1_json1_unsupported|D1.*json_each|no such function:\s*json_each|JSON1.*(?:unsupported|not available)/i],
    ["d1_schema_mismatch", /d1_schema_mismatch|D1.*(?:no such table|no such column|schema mismatch)/i],
    ["migration_failure", /migration (?:failed|version conflict)|schema migration|cannot migrate|migration.*already applied/i],
    ["d1_quota_exceeded", /d1_quota_exceeded|D1.*(?:quota|limit)|database (?:read|write) limit|exceeded.*D1/i],
    ["d1_binding_missing", /d1_binding_missing|D1 binding.*(?:missing|not configured)|binding.*D1.*not found|env\.DB.*undefined/i],
    ["d1_query_timeout", /d1_query_timeout|D1.*(?:timeout|timed out)|query execution timed out/i],
    ["d1_transaction_conflict", /d1_transaction_conflict|D1.*(?:busy|locked|transaction conflict)/i],
    ["dependency_resolution", /ERR_MODULE_NOT_FOUND|Cannot find module|Cannot resolve package|package .* not found/i],
    ["permission_denied", /EACCES|EPERM|permission denied|not authorized|forbidden/i],
    ["network_failure", /ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network error|socket hang up/i],
    ["authentication_failure", /HTTP\s?401|unauthorized|authentication failed|invalid credentials|token expired/i],
    ["service_failure", /HTTP\s?(?:500|501|502|503|504|505|507)|internal server error|upstream error|service unavailable/i],
    ["storage_failure", /ENOSPC|no space left on device|disk quota exceeded|read-only file system|I\/O error/i],
    ["database_failure", /SQLITE_(?:BUSY|LOCKED|ERROR)|database is locked|no such table|too many connections|deadlock detected/i],
    ["dependency_registry_failure", /registry .* unavailable|package registry|npm ERR!.*(?:EAI_AGAIN|ECONNRESET|ETIMEDOUT)|failed to fetch.*package/i],
    ["build_toolchain_failure", /ERR_OSSL_EVP_UNSUPPORTED|unsupported engine|node-gyp.*failed|compiler .* not found|linker command failed/i],
    ["timeout", /ETIMEDOUT|TimeoutError|timed? out|deadline exceeded/i],
    ["resource_exhausted", /out of memory|ENOMEM|heap out of memory|quota exceeded|rate limit/i],
    ["configuration_invalid", /invalid config|configuration error|config parse|malformed .*config|missing required environment variable/i],
    ["concurrency_conflict", /lock conflict|already claimed|lease conflict|concurrent update|sha conflict|write conflict/i],
    ["validation_failure", /schema validation|invalid payload|contract violation|validation failed|unexpected field/i],
    ["syntax", /SyntaxError|ERR_PARSE|unexpected token/i],
    ["type_error", /TypeError/i],
    ["reference_error", /ReferenceError/i]
  ];
  return rules.filter(([, pattern]) => pattern.test(text)).map(([code]) => code);
}
function classifyRepairFailure(error) {
  return classifyRepairFailureClasses(error)[0] || null;
}


function safeFailureEvidence(mission) {
  const outcome = mission?.outcome || {};
  const failedCheck = Array.isArray(outcome.checks)
    ? outcome.checks.find(item => item?.passed === false)
    : null;
  // Failure class is untrusted mission data: expose only a known taxonomy value.
  const allowedFailureClasses = new Set([
    "module_resolution", "module_import", "module_export_mismatch", "syntax", "assertion", "type_error", "reference_error", "test_framework_import_missing", "timeout", "d1_internal_error", "d1_json1_unsupported", "d1_schema_mismatch", "d1_quota_exceeded", "d1_binding_missing", "d1_query_timeout", "d1_transaction_conflict",
    "environment_network", "environment_dns", "environment_tls", "environment_proxy", "environment_rate_limit", "environment_quota", "environment_http_gateway", "environment_permission", "environment_resource", "environment_container", "environment_authentication", "environment_service", "environment_storage", "environment_database", "environment_dependency_registry", "environment_clock", "build_toolchain", "dependency_integrity", "configuration", "migration", "data_integrity", "serialization", "concurrency_conflict", "race_condition", "cache_consistency", "api_contract", "worker_runtime", "platform_compatibility", "filesystem", "database", "process_crash", "validation_failure", "test_discovery", "test_framework",
    "test_failure_unclassified", "tap_summary_missing_or_invalid",
    "test_output_unverified", "runner_exit_nonzero", "none"
  ]);
  const embeddedFailurePrefixes = [
    "isolated_new_test_not_verified_pass:",
    "isolated_test_suite_not_verified_pass:",
    "isolated_repository_tests_not_verified_pass:"
  ];
  const embeddedFailurePrefix = typeof outcome.error === "string"
    ? embeddedFailurePrefixes.find(prefix => outcome.error.startsWith(prefix)) : null;
  let embeddedFailure = null;
  if (embeddedFailurePrefix) {
    try {
      const parsed = JSON.parse(outcome.error.slice(embeddedFailurePrefix.length));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        embeddedFailure = {
          exitCode: Number.isInteger(parsed.exitCode) ? parsed.exitCode : 1,
          valid: parsed.valid === true,
          passed: parsed.passed === true,
          failureClass: typeof parsed.failureClass === "string" ? parsed.failureClass : null,
          failureClasses: Array.isArray(parsed.failureClasses) ? parsed.failureClasses.slice(0, 32) : [],
          summary: parsed.summary && typeof parsed.summary === "object" ? parsed.summary : null,
          failedTests: Array.isArray(parsed.failedTests) ? parsed.failedTests.slice(0, 32) : [],
          failureDetails: Array.isArray(parsed.failureDetails) ? parsed.failureDetails.slice(0, 32) : [],
          stderrTail: typeof parsed.stderrTail === "string" ? parsed.stderrTail : "",
          stdoutTail: typeof parsed.stdoutTail === "string" ? parsed.stdoutTail : ""
        };
      }
    } catch {}
  }
  const isolated = outcome.failure_evidence && typeof outcome.failure_evidence === "object"
    ? outcome.failure_evidence : embeddedFailure;
  const fallbackFailureClass = allowedFailureClasses.has(isolated?.failureClass)
    ? isolated.failureClass : null;
  const observedFailureClasses = isolated
    ? classifyIsolatedTestFailureClasses(isolated, fallbackFailureClass) : [];
  // Preserve a previously recorded multi-cause signature when it is internally
  // consistent, then append any additional causes found in the bounded output.
  const storedFailureClasses = Array.isArray(isolated?.failureClasses) &&
    isolated.failureClasses.length > 0 && isolated.failureClasses.length <= 32 &&
    isolated.failureClasses[0] === fallbackFailureClass &&
    new Set(isolated.failureClasses).size === isolated.failureClasses.length &&
    isolated.failureClasses.every(code => allowedFailureClasses.has(code))
    ? isolated.failureClasses : [];
  const isolatedFailureClasses = [...new Set([
    ...storedFailureClasses, ...observedFailureClasses
  ])].slice(0, 32);
  const isolatedFailureClass = isolatedFailureClasses[0] || null;
  const isolatedSummary = isolated?.summary && typeof isolated.summary === "object"
    ? {
        total: Number.isSafeInteger(isolated.summary.total) ? isolated.summary.total : 0,
        passed: Number.isSafeInteger(isolated.summary.passed) ? isolated.summary.passed : 0,
        failed: Number.isSafeInteger(isolated.summary.failed) ? isolated.summary.failed : 0
      } : null;
  const failureClass = isolatedFailureClass ||
    (allowedFailureClasses.has(failedCheck?.failure_class) ? failedCheck.failure_class : null);
  // A test-authoring failure is evidence about the source under test, not the generated test file.
  // Prefer the source target so diagnosis can inspect the code that the failed test was meant to cover.
  const targetPath = mission?.scope?.patch_target_path || mission?.scope?.source_target_path || mission?.scope?.test_target_path;
  const repairTargetClass = typeof targetPath !== "string"
    ? null
    : isTestSourcePath(targetPath)
      ? (isAllowedTestAuthoringTarget(targetPath) ? "test_source" : "invalid_or_unknown")
      : (!isAllowedInspectionPath(targetPath) || !isAllowedPatchPath(targetPath))
        ? "invalid_or_unknown" : "valid_non_test_source";
  // Test names and raw output may contain private data. Expose only bounded taxonomy and counts.
  // Repair-suite failures may record the failing test location inside bounded
  // runner diagnostics even when the mission scope only names the source patch.
  // Extract only a repository-relative allowlisted test path; never expose raw output.
  // Failure details may be retained outside the bounded error string, or the
  // serialized error may be truncated before its JSON object closes. Inspect all
  // structured locations first, then the bounded raw error text; emit only a
  // repository-relative allowlisted test path.
  const failureDetails = [
    ...(Array.isArray(failedCheck?.failure_details) ? failedCheck.failure_details : []),
    ...(Array.isArray(isolated?.failureDetails) ? isolated.failureDetails : []),
    ...(Array.isArray(embeddedFailure?.failureDetails) ? embeddedFailure.failureDetails : []),
    ...(Array.isArray(outcome.failure_diagnostic?.failure_details) ? outcome.failure_diagnostic.failure_details : []),
    ...(Array.isArray(outcome.failure_diagnostic?.failureDetails) ? outcome.failure_diagnostic.failureDetails : [])
  ];
  const structuredTestTargetPath = failureDetails.map(item => {
    const explicit = typeof item?.test_file === "string" && isAllowedTestAuthoringTarget(item.test_file)
      ? item.test_file : null;
    if (explicit) return explicit;
    const diagnostic = typeof item?.diagnostic === "string" ? item.diagnostic : "";
    const match = /location:\s*['"][^'"]*?((?:scripts|ai-singer|engine)\/[A-Za-z0-9_./-]+\.(?:test\.(?:mjs|js|cjs|ts)|py)):\d+:\d+/.exec(diagnostic);
    return match?.[1] || null;
  }).find(path => typeof path === "string" && isAllowedTestAuthoringTarget(path));
  // A full repository test failure can identify the application module in its
  // TAP stack. Accept only one repository-relative, allowlisted non-test source
  // path; the test location itself never becomes a patch target.
  const allSourceCandidatePaths = [...new Set(failureDetails.flatMap(item => {
    const explicit = typeof item?.source_file === "string" ? [item.source_file] : [];
    const diagnostic = typeof item?.diagnostic === "string" ? item.diagnostic : "";
    const stackPaths = [...diagnostic.matchAll(/(?:file:\/\/\/[^\s'")]*?\/)?((?:(?:ai-singer|engine|scripts|src|api|lib|server|services|functions|routes|utils|hooks|store|state|config|styles|themes|data|locales|i18n|workers|pages|components|modules|social|nexus|ai|music-studio|studio|assets|public)\/[A-Za-z0-9_./-]+|(?:worker|instrument-sampler))\.(?:mjs|js|cjs|jsx|ts|tsx|py|html|css|jsonc?)):\d+:\d+/g)]
      .map(match => match[1]);
    return [...explicit, ...stackPaths];
  }).filter(path => typeof path === "string" && !isTestSourcePath(path) &&
    isAllowedInspectionPath(path)))].sort();
  const sourceCandidatePaths = allSourceCandidatePaths.slice(0, 240);
  const sourceCandidatePathsTruncated = Math.max(0, allSourceCandidatePaths.length - sourceCandidatePaths.length);
  // Diagnosis may inspect protected control-plane source, but only the separate
  // patch policy may promote a candidate into a repair target.
  const structuredSourceTargetPath = sourceCandidatePaths.length === 1 && isAllowedPatchPath(sourceCandidatePaths[0])
    ? sourceCandidatePaths[0] : null;
  const rawErrorTestTargetPath = typeof outcome.error === "string"
    ? /location:\s*['"][^'"]*?((?:scripts|ai-singer|engine)\/[A-Za-z0-9_./-]+\.(?:test\.(?:mjs|js|cjs|ts)|py)):\d+:\d+/.exec(outcome.error)?.[1] || null
    : null;
  const embeddedTestTargetPath = structuredTestTargetPath ||
    (rawErrorTestTargetPath && isAllowedTestAuthoringTarget(rawErrorTestTargetPath) ? rawErrorTestTargetPath : null);
  const scopedTestTargetPath = typeof mission?.scope?.test_target_path === "string" &&
    isAllowedTestAuthoringTarget(mission.scope.test_target_path)
    ? mission.scope.test_target_path : null;
  const validatedTestTargetPath = scopedTestTargetPath || embeddedTestTargetPath || null;
  // Repository test reports often include the exact failing test location but no
  // production stack frame. Infer only a same-directory sibling module when its
  // canonical test filename maps unambiguously to an existing allowlisted source.
  const inferredTestSourceTargetPath = (() => {
    if (sourceCandidatePaths.length > 0 || !validatedTestTargetPath || !isAllowedTestAuthoringTarget(validatedTestTargetPath)) return null;
    const candidates = [];
    const javascriptTest = /^(.*)\.test\.(mjs|js|cjs|ts)$/i.exec(validatedTestTargetPath);
    if (javascriptTest) candidates.push(javascriptTest[1] + "." + javascriptTest[2]);
    const pythonTest = /^(.*\/)test_([^/]+)\.py$/i.exec(validatedTestTargetPath);
    if (pythonTest) candidates.push(pythonTest[1] + pythonTest[2] + ".py");
    return candidates.find(path => existsSync(path) && !isTestSourcePath(path) &&
      isAllowedInspectionPath(path) && isAllowedPatchPath(path) && isAllowedAIPatchTarget(path)) || null;
  })();
  const isolatedTestFailure = isolatedFailureClass ? {
    failureClass: isolatedFailureClass,
    failureClasses: isolatedFailureClasses,
    exitCode: Number.isInteger(isolated.exitCode) ? isolated.exitCode : 1,
    valid: isolated.valid === true,
    passed: isolated.passed === true,
    ...(isolatedSummary ? { summary: isolatedSummary } : {}),
    failedTestCount: Array.isArray(isolated.failedTests) ? Math.min(isolated.failedTests.length, 8) : 0,
    ...(validatedTestTargetPath ? { targetPath: validatedTestTargetPath } : {})
  } : null;
  const repairFailureClasses = classifyRepairFailureClasses(outcome.error);
  const repairFailureClass = repairFailureClasses[0] || null;
  const repairFailureContext = (() => {
    if (!repairFailureClasses.some(code => code.startsWith("d1_"))) return null;
    const errorText = typeof outcome.error === "string"
      ? outcome.error
      : [outcome.error?.code, outcome.error?.message].filter(value => typeof value === "string").join(" ");
    const stage = /\bstage\s*[:=]\s*([a-z][a-z0-9_]{0,79})\b/i.exec(errorText)?.[1]?.toLowerCase();
    const operation = /\boperation\s*[:=]\s*([a-z][a-z0-9_]{0,79})\b/i.exec(errorText)?.[1]?.toLowerCase();
    return stage || operation ? {
      ...(stage ? { stage } : {}),
      ...(operation ? { operation } : {})
    } : null;
  })();
  const providerAttempts = sanitizeIntelligenceProviderAttempts(outcome.provider_diagnostic?.providerAttempts);
  // Any test-authoring failure is evidence about that lane, not proof that its source target is defective.
  const testAuthoringFailure = safeFailedChecks(mission).includes("isolated_test_authoring_failed");
  const repairTargetPath = !testAuthoringFailure
    ? (repairTargetClass === "valid_non_test_source" && typeof targetPath === "string"
        ? targetPath : structuredSourceTargetPath || inferredTestSourceTargetPath || null)
    : null;
  const resolvedRepairTargetClass = repairTargetPath ? "valid_non_test_source" : repairTargetClass;
  return {
    ...(failureClass ? { failureClass } : {}),
    ...(repairFailureClass ? { repairFailureClass, repairFailureClasses } : {}),
    ...(repairFailureContext ? { repairFailureContext } : {}),
    ...(isolatedTestFailure ? { isolatedTestFailure } : {}),
    ...(resolvedRepairTargetClass ? { repairTargetClass: resolvedRepairTargetClass } : {}),
    ...(repairTargetPath ? { repairTargetPath } : {}),
    ...(sourceCandidatePaths.length ? { sourceCandidatePaths, ...(sourceCandidatePathsTruncated ? { sourceCandidatePathsTruncated } : {}) } : {}),
    ...(validatedTestTargetPath ? { testTargetPath: validatedTestTargetPath } : {}),
    ...(providerAttempts.length ? { providerAttempts } : {})
  };
}

function includeUnclassifiedTestFailure(mission, codes, evidence) {
  if (isTestAuthoringMission(mission) || codes.some(isTestAuthoringFailureCode)) return codes;
  if (typeof evidence?.testTargetPath === "string" &&
      (evidence.isolatedTestFailure || evidence.failureClass) &&
      !codes.some(isExactTestFailureCode)) codes.push("unclassified_test_failure");
  return codes;
}
function failureTimestamp(mission = {}) {
  const candidates = [
    mission?.outcome?.failed_at,
    mission?.outcome?.finished_at,
    mission?.failed_at,
    mission?.finished_at,
    mission?.updated_at,
    mission?.created_at
  ];
  for (const value of candidates) {
    const timestamp = Date.parse(typeof value === "string" ? value : "");
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return Number.NaN;
}

export function analyzeRecentGithubNativeFailures(records, {
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
  currentBaseSha
} = {}) {
  const normalizedCurrentBaseSha = typeof currentBaseSha === "string" && /^[a-f0-9]{40}$/i.test(currentBaseSha)
    ? currentBaseSha.toLowerCase() : null;
  const cutoff = nowMs - Math.min(Math.max(1, windowMs), WINDOW_MS);
  const findings = [];
  const summaries = [];
  const historicalSummaries = [];
  const historicalFailureCountsByCode = {};
  const staleBaseSummaries = [];
  const staleBaseFailureCountsByCode = {};
  let recordsStaleBaseSha = 0;
  let recordsInvalidTimestamp = 0;
  let recordsOutsideWindow = 0;
  let recordsFutureDated = 0;
  let recordsWithoutRecognizedFailure = 0;
  let historicalRecordsWithoutRecognizedFailure = 0;
  for (const record of (Array.isArray(records) ? records : [])) {
    const mission = record?.mission;
    // Failed missions are aged by when the failure completed, not when the
    // mission was originally enqueued. Fall back to creation only for legacy records.
    const timestamp = failureTimestamp(mission);
    if (!Number.isFinite(timestamp)) {
      recordsInvalidTimestamp += 1;
      continue;
    }
    if (timestamp > nowMs + 5 * 60 * 1000) {
      recordsFutureDated += 1;
      continue;
    }
    const failureObservedAt = new Date(timestamp).toISOString();
    if (timestamp < cutoff) {
      recordsOutsideWindow += 1;
      const historicalId = safeMissionShortId(mission?.id);
      const historicalEvidence = safeFailureEvidence(mission);
      const historicalCodes = includeUnclassifiedTestFailure(mission, safeFailedChecks(mission), historicalEvidence);
      if (!historicalCodes.length) {
        historicalRecordsWithoutRecognizedFailure += 1;
        continue;
      }
      // Normalize a repository-wide test failure into the existing exact-test
      // triage lane only when both the failing test and source path are known.
      if (historicalCodes.includes("repository_tests_failed") &&
          typeof historicalEvidence.repairTargetPath === "string" &&
          typeof historicalEvidence.testTargetPath === "string") {
        historicalCodes.push("isolated_repair_tests_failed");
      }
      historicalSummaries.push({ missionId: historicalId, failedChecks: historicalCodes, ...historicalEvidence });
      // Old repair-test failures must not disappear merely because they aged
      // out of the health window. Re-intake only when both the original source
      // target and exact test target are independently path-allowlisted. The
      // diagnostic bridge will reproduce the test read-only at the current SHA;
      // this historical record never authorizes a patch by itself.
      // Repository-test failures with only a test location are still useful
      // historical evidence. Re-run that exact test at the current SHA without
      // inventing a source target or granting patch eligibility.
      if (historicalCodes.includes("repository_tests_failed") &&
          typeof historicalEvidence.testTargetPath === "string") {
        findings.push({
          severity: "medium",
          code: "recent_github_native_mission_failure",
          failureCode: "repository_tests_failed",
          testTargetPath: historicalEvidence.testTargetPath,
          testTargetKind: "test",
          historical: true,
          detail: historicalId + ": historical repository test failure requires current-SHA read-only reproduction."
        });
      }
      if (historicalCodes.includes("unclassified_test_failure") && typeof historicalEvidence.testTargetPath === "string") {
        findings.push({ severity: "medium", code: "recent_github_native_mission_failure",
          failureCode: "unclassified_test_failure", testTargetPath: historicalEvidence.testTargetPath,
          testTargetKind: "test", historical: true,
          detail: historicalId + ": historical unclassified test failure requires current-SHA read-only reproduction." });
      }
      if (historicalCodes.includes("isolated_repair_tests_failed") &&
          typeof historicalEvidence.repairTargetPath === "string" &&
          typeof historicalEvidence.testTargetPath === "string") {
        findings.push({
          severity: "medium",
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: historicalEvidence.repairTargetPath,
          targetKind: "source",
          testTargetPath: historicalEvidence.testTargetPath,
          testTargetKind: "test",
          historical: true,
          detail: historicalId + ": historical isolated repair-test failure requires current-SHA reproduction."
        });
      }
      for (const code of historicalCodes) {
        historicalFailureCountsByCode[code] = (historicalFailureCountsByCode[code] || 0) + 1;
      }
      continue;
    }
    const evidence = safeFailureEvidence(mission);
    const codes = includeUnclassifiedTestFailure(mission, safeFailedChecks(mission), evidence);
    if (!codes.length) {
      recordsWithoutRecognizedFailure += 1;
      continue;
    }
    const missionBaseSha = typeof mission?.base_sha === "string" && /^[a-f0-9]{40}$/i.test(mission.base_sha)
      ? mission.base_sha.toLowerCase() : null;
    // A failure recorded against a different, known source revision is historical
    // evidence, not a live finding against the current checkout. Keep it visible
    // in the inventory while excluding it from current health and repair intake.
    if (normalizedCurrentBaseSha && missionBaseSha && missionBaseSha !== normalizedCurrentBaseSha) {
      recordsStaleBaseSha += 1;
      const staleId = safeMissionShortId(mission?.id);
      staleBaseSummaries.push({ missionId: staleId, failedChecks: codes });
      // A stale repository test result cannot describe the current source, but
      // its exact allowlisted test can be replayed read-only against current SHA.
      const staleEvidence = evidence;
      if (codes.includes("repository_tests_failed") &&
          typeof staleEvidence.testTargetPath === "string") {
        findings.push({
          severity: "medium",
          code: "recent_github_native_mission_failure",
          failureCode: "repository_tests_failed",
          testTargetPath: staleEvidence.testTargetPath,
          testTargetKind: "test",
          historical: true,
          detail: staleId + ": stale repository test failure requires current-SHA read-only reproduction."
        });
      }
      if (codes.includes("unclassified_test_failure") && typeof staleEvidence.testTargetPath === "string") {
        findings.push({ severity: "medium", code: "recent_github_native_mission_failure",
          failureCode: "unclassified_test_failure", testTargetPath: staleEvidence.testTargetPath,
          testTargetKind: "test", historical: true,
          detail: staleId + ": stale unclassified test failure requires current-SHA read-only reproduction." });
      }
      for (const code of codes) {
        staleBaseFailureCountsByCode[code] = (staleBaseFailureCountsByCode[code] || 0) + 1;
      }
      continue;
    }
    const id = safeMissionShortId(mission?.id);
    if (codes.includes("repository_tests_failed") &&
        typeof evidence.repairTargetPath === "string" &&
        typeof evidence.testTargetPath === "string") {
      codes.push("isolated_repair_tests_failed");
    }
    summaries.push({ missionId: id, failedChecks: codes, ...evidence });
    const isolated = evidence.isolatedTestFailure;
    const evidenceHint = isolated
      ? " (" + isolated.failureClass + (isolated.summary ? "; " + isolated.summary.failed + " failed/" + isolated.summary.total + " total" : "") + ")"
      : evidence.repairFailureClass ? " (" + evidence.repairFailureClass + ")" : "";
    const safeTargetPath = evidence.repairTargetPath || isolated?.targetPath || "";
    const targetHint = safeTargetPath ? " @ " + safeTargetPath : "";
    for (const failureCode of codes) {
      if (failureCode === "legacy_test_authoring_lane_retired") continue;
      findings.push({
        severity: [ "critical_path_missing", "wrangler_config_parse_failed", "repair_branch_integrity_conflict" ].includes(failureCode) ? "high" : "medium",
        code: "recent_github_native_mission_failure",
        failureCode,
        ...(typeof evidence.repairFailureClass === "string" && /^[a-z0-9_]{1,80}$/.test(evidence.repairFailureClass) ? { repairFailureClass: evidence.repairFailureClass } : {}),
        ...(Array.isArray(evidence.repairFailureClasses) ? { repairFailureClasses: evidence.repairFailureClasses.filter(code => typeof code === "string" && /^[a-z0-9_]{1,80}$/.test(code)) } : {}),
        ...(evidence.repairFailureContext && typeof evidence.repairFailureContext === "object" ? { repairFailureContext: evidence.repairFailureContext } : {}),
        failureObservedAt,
        ...(evidence.repairTargetPath ? { targetPath: evidence.repairTargetPath, targetKind: "source" } : {}),
        ...(evidence.sourceCandidatePaths?.length ? { sourceCandidatePaths: evidence.sourceCandidatePaths, ...(evidence.sourceCandidatePathsTruncated ? { sourceCandidatePathsTruncated: evidence.sourceCandidatePathsTruncated } : {}) } : {}),
        ...(isTestTargetFailureCode(failureCode)
          ? (evidence.testTargetPath
            ? { testTargetPath: evidence.testTargetPath, testTargetKind: "test" } : {})
          : {}),
        detail: id + targetHint + ": " + failureCode + evidenceHint
      });
    }
  }
  if (recordsInvalidTimestamp > 0) {
    findings.push({
      severity: "medium",
      code: "failed_mission_timestamp_unclassifiable",
      detail: recordsInvalidTimestamp + " failed mission record(s) have missing or invalid timestamps; their recency could not be verified."
    });
  }
  if (recordsWithoutRecognizedFailure > 0) {
    findings.push({
      severity: "medium",
      code: "failed_mission_outcome_unrecognized",
      detail: recordsWithoutRecognizedFailure + " recent failed mission record(s) contain no recognized failure code; their cause could not be classified."
    });
  }
  return {
    windowHours: Math.round(Math.min(Math.max(1, windowMs), WINDOW_MS) / 3600000),
    recordsInspected: Array.isArray(records) ? records.length : 0,
    recordsInvalidTimestamp,
    recordsOutsideWindow,
    recordsFutureDated,
    recordsStaleBaseSha,
    staleBaseFailureCountsByCode: Object.fromEntries(
      Object.entries(staleBaseFailureCountsByCode).sort(([a], [b]) => a.localeCompare(b))
    ),
    staleBaseFailures: staleBaseSummaries,
    recordsWithoutRecognizedFailure,
    recordsWithRecognizedFailure: summaries.length,
    historicalRecordsWithRecognizedFailure: historicalSummaries.length,
    historicalRecordsWithoutRecognizedFailure,
    historicalFailureCountsByCode: Object.fromEntries(
      Object.entries(historicalFailureCountsByCode).sort(([a], [b]) => a.localeCompare(b))
    ),
    historicalFailures: historicalSummaries,
    failures: summaries,
    findings
  };
}

export function readRecentGithubNativeFailures(root = "intelligence/github-native/failed", options = {}) {
  const {
    readDirectory = path => readdirSync(path),
    readSource = path => readFileSync(path, "utf8"),
    pathExists = path => existsSync(path),
    onReadError
  } = options;
  const readErrors = [];
  const recordReadError = (path, operation, error) => {
    const item = { path: String(path), operation,
      error: ["EACCES", "EPERM", "ENOENT", "EISDIR", "ENOTDIR"].includes(error?.code)
        ? error.code : "read_or_parse_failed" };
    readErrors.push(item);
    if (typeof onReadError === "function") onReadError(item);
  };
  if (!pathExists(root)) {
    return { ...analyzeRecentGithubNativeFailures([], options), recordsDiscovered: 0,
      inventoryTruncated: false, readErrors, readErrorsTruncated: 0 };
  }
  let names;
  try {
    names = readDirectory(root).filter(name => name.endsWith(".json")).sort();
  } catch (error) {
    recordReadError(root, "read_failed_mission_inventory", error);
    return { ...analyzeRecentGithubNativeFailures([], options), recordsDiscovered: null,
      inventoryTruncated: false, readErrors: readErrors.slice(0, 20), readErrorsTruncated: 0 };
  }
  const selected = names;
  const records = [];
  for (const name of selected) {
    const path = join(root, name);
    try {
      const mission = JSON.parse(readSource(path));
      records.push({ name, mission });
    } catch (error) {
      recordReadError(path, "read_or_parse_failed_mission_record", error);
    }
  }
  return {
    ...analyzeRecentGithubNativeFailures(records, options),
    recordsDiscovered: names.length,
    inventoryTruncated: false,
    readErrors: readErrors.slice(0, 20),
    readErrorsTruncated: Math.max(0, readErrors.length - 20)
  };
}
