/**
 * Executes one allowlisted GitHub-native task from the checked-out repository.
 * No D1, AI, network access, deployment, merge, or user-provided shell commands.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, lstatSync, realpathSync, existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { runGithubNativePythonTestSuites } from "./intelligence-github-native-python-test-runner.mjs";
import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";
import { isAllowedInspectionPath, isSafeRelativeImportSpecifier, isSafePythonImportSpecifier } from "./intelligence-patch-policy.mjs";
import { isSupportedGithubNativeRootCauseTestPath } from "./intelligence-github-native-root-cause-analysis.mjs";
import { inspectPythonAbsoluteImports, inspectPythonDynamicImports, inspectPythonRelativeImports, extractInlineHtmlScripts, extractExternalHtmlScripts, extractHtmlMediaReferences, extractCssAssetReferences, extractInlineHtmlStyles, inspectHtmlSemanticInventory } from "./intelligence-github-native-tick.mjs";
import { parseJsoncSource } from "./intelligence-jsonc-parser.mjs";
import { persistRootCauseCandidateVerificationResult } from "./intelligence-github-native-risk-review.mjs";
import { buildRootCauseFailureEvidence, evaluateRootCauseCausality } from "./intelligence-root-cause-causality.mjs";
import { isTestTargetFailureCode } from "./intelligence-test-failure-policy.mjs";
import { classifyIsolatedTestFailureClasses } from "./intelligence-test-failure-classifier.mjs";
import {
  claimNextGithubNativeTask, completeGithubNativeTask, failGithubNativeTask,
  recoverExpiredGithubNativeTaskLeases, githubNativeTaskQueueSummary,
  MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE
} from "./intelligence-github-native-task-queue.mjs";

const ROOT = () => process.cwd();
function checkedOutSha() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT(), encoding: "utf8", timeout: 5000 });
  return result.status === 0 ? result.stdout.trim() : (process.env.GITHUB_SHA || "");
}
const SAFE_ROOTS = ["scripts", "src", "tests"];
const SAFE_UI_PREFIXES = [
  "pages/", "components/", "modules/", "social/", "nexus/", "ai/",
  "music-studio/", "studio/", "assets/js/", "assets/css/", "public/js/", "public/css/"
];
const SAFE_ROOT_HTML_FILES = new Set([
  "index.html", "social.html", "nexus.html", "ai.html", "services.html", "music-studio.html"
]);
const MAX_FILE_BYTES = 256 * 1024;
// Discovery and audit scans must cover the full allowlisted source tree.
// Repair task target batches remain independently capped at 240 by queue policy.
const MAX_FILES = Number.POSITIVE_INFINITY;
const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /(?:api[_-]?key|client[_-]?secret|access[_-]?token)\s*[:=]\s*["'][^"'\s]{12,}["']/i
];

function safeFile(path) {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") ||
      path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("invalid_inspection_path");
  }
  const normalized = path.replaceAll("\\", "/");
  const isCorePath = SAFE_ROOTS.some(name => normalized === name || normalized.startsWith(name + "/"));
  const isUiPath = SAFE_UI_PREFIXES.some(prefix => normalized.startsWith(prefix));
  const isRootHtml = SAFE_ROOT_HTML_FILES.has(normalized);
  const isPythonProjectPath = /^(?:ai-singer|engine)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.py$/.test(normalized) &&
    isAllowedInspectionPath(normalized);
  if (!isCorePath && !isUiPath && !isRootHtml && !isPythonProjectPath) throw new Error("path_outside_allowlist");

  const repositoryRoot = realpathSync(ROOT());
  const full = resolve(repositoryRoot, normalized);
  const rootRelative = relative(repositoryRoot, full);
  if (!rootRelative || rootRelative.startsWith("..") || rootRelative.startsWith("/")) {
    throw new Error("resolved_path_outside_repository");
  }
  const linkInfo = lstatSync(full);
  if (linkInfo.isSymbolicLink() || (!linkInfo.isFile() && !linkInfo.isDirectory()) ||
      (linkInfo.isFile() && linkInfo.size > MAX_FILE_BYTES)) {
    throw new Error("file_not_regular_or_too_large");
  }
  const real = realpathSync(full);
  if (!real.startsWith(repositoryRoot + "/")) throw new Error("resolved_path_outside_repository");
  return real;
}
function walk(dir, out = []) {
  if (out.length >= MAX_FILES) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name))) {
    if (out.length >= MAX_FILES) break;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && /\.(?:mjs|js|cjs|json|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}
function inspect(paths, { ignoreMissing = false } = {}) {
  const files = paths.flatMap(path => {
    let full;
    try { full = safeFile(path); }
    catch (error) {
      if (ignoreMissing && error?.code === "ENOENT") return [];
      throw error;
    }
    return statSync(full).isDirectory() ? walk(full) : [full];
  }).slice(0, MAX_FILES);
  const records = files.map(full => {
    const content = readFileSync(full, "utf8");
    return { path: relative(ROOT(), full).replaceAll("\\", "/"), bytes: Buffer.byteLength(content), lines: content.split("\n").length, sha256: createHash("sha256").update(content).digest("hex") };
  });
  return { files: records, total_files: records.length, total_bytes: records.reduce((n,x)=>n+x.bytes,0) };
}
function securityAudit(paths = SAFE_ROOTS) {
  const inventory = inspect(paths);
  const findings = [];
  for (const file of inventory.files) {
    const content = readFileSync(resolve(ROOT(), file.path), "utf8");
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(content)) findings.push({ path: file.path, rule: "possible_hardcoded_secret" });
    }
  }
  return { files_scanned: inventory.total_files, findings };
}
function qualityCheck() {
  const packagePath = resolve(ROOT(), "package.json");
  let packageJson = null;
  try { packageJson = JSON.parse(readFileSync(packagePath, "utf8")); } catch {}
  const findings = [];
  if (!packageJson || typeof packageJson !== "object") findings.push("package_json_missing_or_invalid");
  if (packageJson && (!packageJson.scripts || typeof packageJson.scripts !== "object")) findings.push("package_scripts_missing");
  return { package_json_valid: Boolean(packageJson), findings };
}
function verifyExactTestTarget(testTargetPath, paths, baseSha) {
  if (checkedOutSha() && checkedOutSha() !== baseSha) return { status: "inconclusive", reason: "checked_out_sha_mismatch", checks: [] };
  const isNodeTest = typeof testTargetPath === "string" && /\.(?:mjs|cjs|js|ts)$/i.test(testTargetPath);
  const isPythonTest = typeof testTargetPath === "string" && /\.py$/i.test(testTargetPath);
  if (typeof testTargetPath !== "string" || !isSupportedGithubNativeRootCauseTestPath(testTargetPath) ||
      !(isNodeTest || isPythonTest) ||
      !Array.isArray(paths) || paths.length !== 1 || paths[0] !== testTargetPath) {
    return { status: "inconclusive", reason: "exact_test_target_missing_or_not_allowlisted", checks: [] };
  }
  let fullPath;
  try { fullPath = safeFile(testTargetPath); }
  catch (error) { return { status: "inconclusive", reason: error?.message || "unsafe_test_target", checks: [] }; }
  const result = isPythonTest
    ? spawnSync("python3", ["-m", "unittest", "discover", "-s", dirname(testTargetPath), "-p", basename(testTargetPath), "-v"], {
        cwd: ROOT(), encoding: "utf8", timeout: 60_000, maxBuffer: 256 * 1024,
        env: {
          PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test",
          PYTHONPATH: resolve(ROOT(), dirname(testTargetPath)),
          PYTHONDONTWRITEBYTECODE: "1", PYTHONHASHSEED: "0", PYTHONNOUSERSITE: "1"
        }
      })
    : spawnSync(process.execPath, ["--experimental-strip-types", "--test", fullPath], {
        cwd: ROOT(), encoding: "utf8", timeout: 60_000, maxBuffer: 256 * 1024,
        env: { PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test" }
      });
  const output = String(result.stdout || "") + "\n" + String(result.stderr || "");
  const timedOut = result.error?.code === "ETIMEDOUT", spawnFailed = Boolean(result.error && !timedOut);
  let total, passed, failed;
  if (isPythonTest) {
    const totalMatch = output.match(/^Ran (\d+) tests? in /m);
    total = totalMatch ? Number(totalMatch[1]) : null;
    const summaryMatch = output.match(/^FAILED \(([^)]*)\)$/m);
    failed = summaryMatch
      ? [...summaryMatch[1].matchAll(/(?:failures|errors)=(\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0)
      : 0;
    if (result.status !== 0 && total !== null) failed = Math.max(1, failed);
    passed = total === null ? null : Math.max(0, total - failed);
  } else {
    const number = pattern => { const match = output.match(pattern); return match ? Number(match[1]) : null; };
    const summary = label => new RegExp("^(?:#|ℹ) " + label + " (\\d+)$", "m");
    total = number(summary("tests")); passed = number(summary("pass")); failed = number(summary("fail"));
  }
  const fallbackFailureClass = isPythonTest
    ? /ModuleNotFoundError|ImportError/.test(output) ? "module_import"
      : /SyntaxError|IndentationError|TabError/.test(output) ? "syntax"
      : /AssertionError/.test(output) ? "assertion"
      : /TypeError/i.test(output) ? "type_error"
      : timedOut ? "timeout" : failed > 0 ? "test_failure_unclassified" : "none"
    : /does not provide an export named|has no exported member|not exported by/i.test(output) ? "module_export_mismatch"
      : /ERR_MODULE_NOT_FOUND|Cannot find module|Cannot resolve package/i.test(output) ? "module_resolution"
      : /SyntaxError|ERR_PARSE/i.test(output) ? "syntax"
      : /ReferenceError:\s*(?:describe|it|test|expect)\s+is not defined/i.test(output) ? "test_framework_import_missing"
      : /AssertionError|ERR_ASSERTION/i.test(output) ? "assertion"
      : /TypeError/i.test(output) ? "type_error"
      : /ReferenceError/i.test(output) ? "reference_error"
      : timedOut ? "timeout" : failed > 0 ? "test_failure_unclassified" : "none";
  const failureClasses = result.status === 0 && !result.error && total > 0
    ? ["none"]
    : classifyIsolatedTestFailureClasses({ stderrTail: output }, fallbackFailureClass);
  const failureClass = failureClasses[0] || fallbackFailureClass;
  const outputTruncated = output.length > 3500;
  const safeOutput = output.slice(-3500)
    .replace(/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/(token|secret|password)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[redacted]");
  const failureDetails = safeOutput.split(/\r?\n/)
    .filter(line => /(?:not ok |AssertionError|ERR_ASSERTION|SyntaxError|ReferenceError|TypeError|ModuleNotFoundError|ImportError|Error:)/i.test(line))
    .slice(0, 12).map(line => line.slice(0, 300));
  const status = result.status === 0 && !result.error && total > 0 ? "not_reproduced"
    : !timedOut && !spawnFailed && result.status === 1 && total > 0 && failed > 0 ? "test_failure_reproduced" : "inconclusive";
  const check = { path: testTargetPath, exitCode: Number.isInteger(result.status) ? result.status : null,
    timedOut, total, passed, failed, failureClass, failureClasses,
    runnerError: timedOut ? "timeout" : spawnFailed ? "runner_error" : null,
    ...(status === "test_failure_reproduced" ? {
      outputExcerpt: safeOutput,
      outputTruncated,
      failureDetails
    } : {}) };
  return { status, checks: [check], ...(status === "inconclusive" ? {
    reason: timedOut ? "exact_test_timeout" : spawnFailed ? "exact_test_runner_error" : "test_failure_not_proven_by_runner_summary"
  } : {}) };
}

function runTests(baseSha) {
  const actualSha = checkedOutSha();
  if (actualSha && actualSha !== baseSha) throw new Error("checked_out_sha_mismatch");
  // Discover every JavaScript test under the allowlisted roots and execute in
  // bounded batches so large repositories stay below OS argument limits.
  const testFiles = SAFE_ROOTS.flatMap(root => walk(resolve(ROOT(), root)))
    .filter(path => /(?:^|\/)[^/]+\.test\.(?:mjs|js|cjs|ts)$/.test(path))
    .sort();
  if (!testFiles.length) return { passed: false, error_code: "no_allowlisted_tests_found", test_files: [] };
  const relativeFiles = testFiles.map(path => relative(ROOT(), path));
  const batches = [];
  let stdoutTail = "";
  let stderrTail = "";
  for (let offset = 0; offset < relativeFiles.length; offset += 40) {
    const batchFiles = relativeFiles.slice(offset, offset + 40);
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "--test", ...batchFiles], {
      cwd: ROOT(), encoding: "utf8", timeout: 8 * 60 * 1000,
      maxBuffer: 2 * 1024 * 1024, env: { PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test" }
    });
    const timedOut = result.error?.code === "ETIMEDOUT";
    batches.push({
      batch: batches.length + 1,
      test_file_count: batchFiles.length,
      passed: result.status === 0 && !result.error,
      exit_code: result.status,
      timed_out: timedOut,
      runner_error: result.error && !timedOut ? String(result.error.code || "runner_error") : null
    });
    stdoutTail = (stdoutTail + String(result.stdout || "")).slice(-6000);
    stderrTail = (stderrTail + String(result.stderr || "")).slice(-3000);
  }
  const python = runGithubNativePythonTestSuites(baseSha);
  const javascriptPassed = batches.every(batch => batch.passed);
  return {
    passed: javascriptPassed && python.passed,
    exit_code: javascriptPassed && python.passed ? 0 : 1,
    timed_out: batches.some(batch => batch.timed_out) || python.test_suites.some(suite => suite.timed_out),
    test_file_count: relativeFiles.length,
    test_files: relativeFiles,
    test_batches: batches,
    stdout_tail: stdoutTail,
    stderr_tail: stderrTail,
    python_test_file_count: python.test_file_count,
    python_test_files: python.test_files,
    python_test_suites: python.test_suites,
    python_test_total: python.test_total,
    python_tests_passed: python.tests_passed,
    python_tests_failed: python.tests_failed,
    python_test_roots_checked: python.roots_checked,
    python_dependency_managed_suite: python.dependency_managed_suite
  };
}
export function executeGithubNativeTask(task) {
  if (!task || task.requires_ai !== false || task.requires_d1 !== false) throw new Error("task_quota_policy_violation");
  const actualSha = checkedOutSha();
  if (actualSha && task.base_sha !== actualSha) throw new Error("task_base_sha_mismatch");
  if (task.action_type === "inspect_legacy_operational_risk") {
    const expectedPaths = {
      legacy_worker_automatic_ai_enabled_in_config: "wrangler.jsonc",
      legacy_worker_d1_binding_configured: "wrangler.jsonc",
      legacy_worker_scheduled_handler_d1_dependency: "worker.js"
    };
    const { riskCode, path } = task.payload || {};
    if (expectedPaths[riskCode] !== path) throw new Error("legacy_risk_scope_violation");
    const fullPath = resolve(ROOT(), path);
    const root = realpathSync(ROOT());
    const info = lstatSync(fullPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES ||
        !realpathSync(fullPath).startsWith(root + "/")) throw new Error("legacy_risk_file_not_regular_or_too_large");
    const source = readFileSync(fullPath, "utf8");
    const evidence = { path, bytes: Buffer.byteLength(source),
      sourceSha256: createHash("sha256").update(source).digest("hex") };
    if (path === "wrangler.jsonc") {
      evidence.automaticAiEnabled = /"MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED"\s*:\s*"true"/.test(source);
      evidence.d1BindingConfigured = /"d1_databases"\s*:\s*\[\s*\{/.test(source);
    } else {
      evidence.d1ReferenceCount = (source.match(/\b(?:env\.)?DB\.(?:prepare|batch|exec)\s*\(/g) || []).length;
      evidence.scheduledHandlerPresent = /async\s+scheduled\s*\(/.test(source);
      evidence.schedulingGuardPresent = /schedulingDisabled|SCHEDULING_DISABLED|scheduledExecutionDisabled/.test(source);
    }
    return { success: true, evidence: { verified: true, inspectionOnly: true,
      baseSha: task.base_sha, riskCode, observation: "read_only_configuration_evidence", ...evidence } };
  }
  switch (task.action_type) {
    case "inspect_repository":
      return { success: true, evidence: { verified: true, baseSha: task.base_sha, ...inspect(task.payload.paths) } };
    case "source_security_audit": {
      const audit = securityAudit();
      return { success: audit.findings.length === 0, evidence: { verified: true, baseSha: task.base_sha, ...audit } };
    }
    case "repository_quality_check": {
      const quality = qualityCheck();
      return { success: quality.findings.length === 0, evidence: { verified: true, baseSha: task.base_sha, ...quality } };
    }
    case "verify_root_cause_candidate": {
      const payload = task.payload;
      const persistReviewResult = (success, evidence) => {
        const reviewRecordUpdate = persistRootCauseCandidateVerificationResult({ task, success, evidence });
        return { success, evidence: { ...evidence, reviewRecordUpdate } };
      };
      const currentBaseSha = checkedOutSha();
      if (currentBaseSha !== task.base_sha) {
        return persistReviewResult(false, {
          verified: true, baseSha: task.base_sha,
          rootCauseId: payload.rootCauseId, candidatePath: payload.candidatePath,
          testTargetPath: payload.testTargetPath,
          verification: { status: "stale_checkout_sha", currentBaseSha },
          semanticDefectConfirmed: false, patchAuthorized: false, allowedActions: []
        });
      }
      let snapshot;
      try {
        snapshot = inspect([payload.candidatePath, payload.testTargetPath], { ignoreMissing: true });
      } catch (error) {
        return persistReviewResult(false, {
          verified: true, baseSha: task.base_sha,
          rootCauseId: payload.rootCauseId, candidatePath: payload.candidatePath,
          testTargetPath: payload.testTargetPath,
          verification: { status: "unsafe_candidate_or_test_path", reason: String(error?.message || error).slice(0, 180) },
          semanticDefectConfirmed: false, patchAuthorized: false, allowedActions: []
        });
      }
      const candidate = snapshot.files.find(file => file.path === payload.candidatePath);
      const testTarget = snapshot.files.find(file => file.path === payload.testTargetPath);
      if (!candidate || !testTarget) {
        return persistReviewResult(false, {
          verified: true, baseSha: task.base_sha,
          rootCauseId: payload.rootCauseId, candidatePath: payload.candidatePath,
          testTargetPath: payload.testTargetPath,
          verification: { status: "inconclusive_missing_candidate_or_test", candidateFound: Boolean(candidate), testTargetFound: Boolean(testTarget) },
          semanticDefectConfirmed: false, patchAuthorized: false, allowedActions: []
        });
      }
      const sourceBytes = readFileSync(safeFile(payload.candidatePath));
      const sourceSha256 = createHash("sha256").update(sourceBytes).digest("hex");
      const sourceText = sourceBytes.toString("utf8");
      const validUtf8 = Buffer.from(sourceText, "utf8").equals(sourceBytes);
      const sourceLines = sourceText.split(/\r?\n/);
      const lineCount = sourceText.length ? sourceLines.length : 0;
      const linesInRange = validUtf8 && payload.evidenceLines.every(line => line >= 1 && line <= lineCount);
      const hashMatches = sourceSha256 === payload.sourceSha256 && sourceSha256 === candidate.sha256;
      const sourceProvenanceVerified = hashMatches && linesInRange;
      const testVerification = verifyExactTestTarget(
        payload.testTargetPath, [payload.testTargetPath], task.base_sha);
      const testOutcomeConclusive = ["test_failure_reproduced", "not_reproduced"].includes(testVerification.status);
      let causalVerification = {
        status: "test_failure_not_reproduced", reason: "exact_test_failure_not_reproduced"
      };
      if (testVerification.status === "test_failure_reproduced") {
        const replayCheck = testVerification.checks?.[0];
        const replayEvidence = buildRootCauseFailureEvidence({
          output: String(replayCheck?.outputExcerpt || (replayCheck?.failureDetails || []).join("\\n")),
          failureClass: String(replayCheck?.failureClass || "test_failure_unclassified"),
          failureClasses: Array.isArray(replayCheck?.failureClasses) ? replayCheck.failureClasses : [String(replayCheck?.failureClass || "test_failure_unclassified")],
          total: replayCheck?.total, failed: replayCheck?.failed
        });
        causalVerification = payload.baselineFailureEvidence && replayEvidence
          ? evaluateRootCauseCausality({
              baseline: payload.baselineFailureEvidence, replay: replayEvidence,
              candidatePath: payload.candidatePath, evidenceLines: payload.evidenceLines
            })
          : { status: "inconclusive", reason: "baseline_or_replay_failure_evidence_missing" };
      }
      const verified = sourceProvenanceVerified && testOutcomeConclusive;
      const verificationStatus = !validUtf8 ? "invalid_utf8_source" :
        !hashMatches ? "source_hash_mismatch" :
        !linesInRange ? "evidence_lines_out_of_range" :
        testVerification.status === "test_failure_reproduced" ? "candidate_provenance_verified_test_failure_reproduced" :
        testVerification.status === "not_reproduced" ? "candidate_provenance_verified_test_not_reproduced" :
        "candidate_provenance_verified_test_inconclusive";
      return persistReviewResult(verified, {
        verified: true, baseSha: task.base_sha,
        rootCauseId: payload.rootCauseId,
        failureCode: payload.failureCode,
        candidatePath: payload.candidatePath,
        testTargetPath: payload.testTargetPath,
        verification: {
          status: verificationStatus,
          sourceSha256, expectedSourceSha256: payload.sourceSha256, validUtf8,
          evidenceLines: [...payload.evidenceLines], lineCount,
          testTargetSha256: testTarget.sha256
        },
        sourceProvenanceVerified,
        testVerification,
        causalVerification,
        testFailureStillReproduced: testVerification.status === "test_failure_reproduced",
        semanticDefectConfirmed: false,
        patchAuthorized: false,
        allowedActions: []
      });
    }
    case "diagnostic_finding_inspection": {
      // A missing exact target is evidence for an inconclusive batch, not a
      // runner crash. Other unsafe-path failures remain fail-closed exceptions.
      const codes = task.payload.diagnostic?.findingCodes || [];
      const isExactTestFailureTriage = task.payload.diagnostic?.failureCodes?.some(isTestTargetFailureCode) === true;
      // The exact-test verifier owns missing-file and symlink classification for this lane.
      // Do not let an inventory read throw before it can return a safe inconclusive result.
      let inspected = isExactTestFailureTriage
        ? { files: [], total_files: 0, total_bytes: 0 }
        : inspect(task.payload.paths, { ignoreMissing: true });
      let verification = { status: "inconclusive", checks: [], reason: "no_supported_verifier_for_finding_code" };
      const deterministicRuleByCode = {
        standalone_debugger_statement: "remove-standalone-debugger-v1",
        single_trailing_whitespace_line: "trim-single-line-trailing-whitespace-v1",
        single_standalone_console_debug: "remove-standalone-console-debug-v1",
        single_standalone_console_log: "remove-standalone-console-log-v1",
        single_standalone_console_info: "remove-standalone-console-info-v1",
        single_standalone_console_warn: "remove-standalone-console-warn-v1",
        single_standalone_console_error: "remove-standalone-console-error-v1"
      };
      const deterministicCode = codes.length === 1 ? codes[0] : null;
      const deterministicRuleId = deterministicRuleByCode[deterministicCode];
      if (deterministicRuleId) {
        const targetPaths = Array.isArray(task.payload.diagnostic?.targetPaths)
          ? task.payload.diagnostic.targetPaths : [task.payload.diagnostic?.targetPath];
        const safeTargets = targetPaths.length >= 1 && targetPaths.length <= 240 &&
          new Set(targetPaths).size === targetPaths.length &&
          targetPaths.every(path => typeof path === "string" && task.payload.paths.includes(path) &&
            inspected.files.some(file => file.path === path));
        if (safeTargets) {
          const checks = targetPaths.map(targetPath => {
            const candidate = inspected.files.find(file => file.path === targetPath);
            const source = readFileSync(safeFile(candidate.path), "utf8");
            const sourceSha256 = createHash("sha256").update(source, "utf8").digest("hex");
            if (sourceSha256 !== candidate.sha256) {
              return { path: targetPath, ruleId: deterministicRuleId,
                matchedCount: 0, sourceSha256, passed: false,
                reason: "diagnostic_source_changed_during_inspection" };
            }
            const proposal = buildDeterministicRepairPatch({
              ruleId: deterministicRuleId, baseSha: task.base_sha,
              targetPath, source
            });
            return { path: targetPath, ruleId: deterministicRuleId,
              matchedCount: proposal.ok ? 1 : 0, sourceSha256,
              passed: proposal.ok, ...(proposal.ok ? {} : { reason: proposal.code }) };
          });
          verification = checks.every(check => check.passed)
            ? { status: "confirmed", checks }
            : { status: "inconclusive", checks, reason: "batch_preflight_failed" };
        } else {
          const missingTargets = targetPaths.filter(path =>
            typeof path !== "string" || !task.payload.paths.includes(path) ||
            !inspected.files.some(file => file.path === path));
          verification = {
            status: "inconclusive", checks: [],
            reason: "batch_targets_missing_unsafe_or_uninspected",
            diagnostics: {
              requested_target_count: targetPaths.length,
              payload_path_count: task.payload.paths.length,
              inspected_file_count: inspected.files.length,
              missing_target_count: missingTargets.length,
              missing_targets: missingTargets.slice(0, 12)
            }
          };
        }
      } else if (codes.length === 1 && ["relative_import_target_missing", "protected_relative_import_target_missing"].includes(codes[0])) {
        const targetPath = task.payload.diagnostic?.targetPath;
        const specifier = task.payload.diagnostic?.missingSpecifier;
        const candidate = typeof targetPath === "string" && task.payload.paths.length === 1 &&
          task.payload.paths[0] === targetPath
          ? inspected.files.find(file => file.path === targetPath) : null;
        const safeSpecifier = typeof specifier === "string" &&
          isSafeRelativeImportSpecifier(specifier) &&
          !specifier.split("/").some((part, index) => part === "" || (part === "." && index !== 0));
        if (candidate && safeSpecifier) {
          const sourcePath = safeFile(candidate.path);
          const source = readFileSync(sourcePath, "utf8");
          const quotedImportPresent = source.includes("\"" + specifier + "\"") ||
            source.includes("'" + specifier + "'");
          const root = resolve(ROOT());
          const targetBase = resolve(dirname(sourcePath), specifier);
          const relativeTarget = relative(root, targetBase);
          const staysInsideRepository = relativeTarget && !relativeTarget.startsWith(".." + "/") &&
            relativeTarget !== ".." && !relativeTarget.startsWith("/");
          if (quotedImportPresent && staysInsideRepository) {
            const candidates = [
              targetBase, targetBase + ".mjs", targetBase + ".js",
              targetBase + ".cjs", targetBase + ".json",
              join(targetBase, "index.mjs"), join(targetBase, "index.js"),
              join(targetBase, "index.cjs")
            ];
            const targetExists = candidates.some(path => existsSync(path));
            const check = {
              path: candidate.path, findingCode: codes[0], missingSpecifier: specifier,
              sourceSha256: candidate.sha256, missing: !targetExists, passed: !targetExists
            };
            verification = targetExists
              ? { status: "not_reproduced", checks: [check] }
              : { status: "confirmed", checks: [check] };
          } else {
            verification = { status: "inconclusive", checks: [], reason: "relative_import_evidence_not_exact_or_outside_repository" };
          }
        } else {
          verification = { status: "inconclusive", checks: [], reason: "relative_import_target_missing_or_unsafe" };
        }
      } else if (codes.length === 1 &&
          ["python_relative_import_target_missing", "python_absolute_import_target_missing"].includes(codes[0])) {
        const targetPath = task.payload.diagnostic?.targetPath;
        const specifier = task.payload.diagnostic?.missingSpecifier;
        const relativeImport = codes[0] === "python_relative_import_target_missing";
        const candidate = typeof targetPath === "string" && task.payload.paths.length === 1 &&
          task.payload.paths[0] === targetPath && /\.py$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate && isSafePythonImportSpecifier(specifier, relativeImport)) {
          const sourcePath = safeFile(candidate.path);
          const source = readFileSync(sourcePath, "utf8");
          const checks = relativeImport
            ? inspectPythonRelativeImports(candidate.path, source)
            : [...inspectPythonAbsoluteImports(candidate.path, source),
               ...inspectPythonDynamicImports(candidate.path, source)];
          const exact = checks.find(check => check.target === specifier);
          verification = exact
            ? {
                status: exact.present ? "not_reproduced" : "confirmed",
                checks: [{
                  path: candidate.path, findingCode: codes[0], missingSpecifier: specifier,
                  missing: !exact.present, passed: !exact.present,
                  sourceSha256: createHash("sha256").update(readFileSync(sourcePath)).digest("hex")
                }]
              }
            : { status: "inconclusive", checks: [], reason: "python_import_evidence_not_exact" };
        } else {
          verification = { status: "inconclusive", checks: [], reason: "python_import_target_missing_or_unsafe" };
        }
      } else if (codes.length === 1 && codes[0] === "repository_json_invalid") {
        const targetPath = task.payload.diagnostic?.targetPath;
        const candidate = typeof targetPath === "string" && task.payload.paths.length === 1 &&
          task.payload.paths[0] === targetPath && /\.jsonc?$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate) {
          const raw = readFileSync(safeFile(candidate.path));
          let invalid = false;
          let detail = "";
          try {
            const source = raw.toString("utf8");
            if (/\.jsonc$/i.test(candidate.path)) parseJsoncSource(source);
            else JSON.parse(source);
          } catch (error) { invalid = true; detail = String(error?.message || "json_parse_failed").slice(0, 300); }
          verification = {
            status: invalid ? "confirmed" : "not_reproduced",
            checks: [{
              path: candidate.path, findingCode: codes[0], invalid,
              sourceSha256: createHash("sha256").update(raw).digest("hex"),
              passed: invalid, detail
            }]
          };
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_json_target_missing_or_uninspected" };
        }
      } else if (codes.length === 1 && codes[0] === "html_control_accessible_name_missing") {
        const targetPath = task.payload.diagnostic?.targetPath;
        const controlIndex = task.payload.diagnostic?.controlIndex;
        const controlTag = task.payload.diagnostic?.controlTag;
        const controlId = task.payload.diagnostic?.controlId;
        const expectedControlSha = task.payload.diagnostic?.controlSourceSha256;
        const candidate = typeof targetPath === "string" &&
          task.payload.paths.length === 1 && task.payload.paths[0] === targetPath &&
          /\.html$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate && Number.isSafeInteger(controlIndex) && controlIndex > 0 &&
            typeof controlTag === "string" && /^[a-f0-9]{64}$/.test(String(expectedControlSha || ""))) {
          const pageSource = readFileSync(safeFile(candidate.path), "utf8");
          const inventory = inspectHtmlSemanticInventory([candidate.path], () => pageSource);
          const page = inventory.pagesWithUnnamedControls.find(item => item.pagePath === candidate.path);
          const control = page?.controls?.find(item => item.controlIndex === controlIndex);
          const sourceSha256 = createHash("sha256").update(pageSource).digest("hex");
          const exact = Boolean(control && control.tag === controlTag &&
            control.sourceSha256 === expectedControlSha &&
            (controlId === undefined || control.id === controlId));
          verification = exact && inspected.files.find(file => file.path === candidate.path)?.sha256 === sourceSha256 ? {
            status: "confirmed",
            checks: [{
              path: candidate.path, findingCode: codes[0], controlIndex, controlTag,
              ...(controlId !== undefined ? { controlId } : {}),
              controlSourceSha256: control.sourceSha256,
              sourceSha256, unnamed: true, passed: true
            }]
          } : {
            status: exact ? "inconclusive" : "not_reproduced",
            checks: [{
              path: candidate.path, findingCode: codes[0], controlIndex, controlTag,
              ...(controlId !== undefined ? { controlId } : {}),
              controlSourceSha256: expectedControlSha,
              sourceSha256, unnamed: false, passed: false
            }]
          };
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_html_control_evidence_missing_or_unsafe" };
        }
      } else if (codes.length === 1 && codes[0] === "css_asset_target_missing") {
        const targetPath = task.payload.diagnostic?.targetPath;
        const referencedTargetPath = task.payload.diagnostic?.referencedTargetPath;
        const referenceSource = task.payload.diagnostic?.referenceSource;
        const referenceIndex = task.payload.diagnostic?.referenceIndex;
        const inlineStyleIndex = task.payload.diagnostic?.inlineStyleIndex;
        const candidate = typeof targetPath === "string" &&
          task.payload.paths.length === 1 && task.payload.paths[0] === targetPath &&
          /\.(?:html|css)$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate && typeof referencedTargetPath === "string" &&
            typeof referenceSource === "string" && Number.isSafeInteger(referenceIndex) &&
            referenceIndex > 0 &&
            (inlineStyleIndex === undefined || (Number.isSafeInteger(inlineStyleIndex) && inlineStyleIndex > 0))) {
          const source = readFileSync(safeFile(candidate.path), "utf8");
          let cssReferences = [];
          if (/\.html$/i.test(candidate.path)) {
            const inlineStyles = extractInlineHtmlStyles([candidate.path], () => source);
            const selectedStyles = inlineStyleIndex === undefined
              ? [] : inlineStyles.filter(item => Number(/#inline-style(?:-attribute)?-(\d+)$/.exec(item.path)?.[1] || 0) === inlineStyleIndex);
            cssReferences = selectedStyles.flatMap(item =>
              extractCssAssetReferences([item.path], () => item.source));
          } else {
            cssReferences = extractCssAssetReferences([candidate.path], () => source);
          }
          const reference = cssReferences.find(item => item.index === referenceIndex);
          const root = resolve(ROOT());
          const targetAbsolute = resolve(root, referencedTargetPath);
          const targetRelative = relative(root, targetAbsolute);
          const contained = Boolean(targetRelative && targetRelative !== ".." &&
            !targetRelative.startsWith(".." + "/") && !targetRelative.startsWith("/"));
          const exact = reference && reference.targetPath === referencedTargetPath &&
            reference.source === referenceSource &&
            reference.referenceKind === task.payload.diagnostic?.referenceKind &&
            (inlineStyleIndex === undefined || reference.inlineStyleIndex === inlineStyleIndex);
          const missing = contained && exact && !existsSync(targetAbsolute);
          const sourceSha256 = createHash("sha256").update(source).digest("hex");
          verification = exact && contained ? {
            status: missing ? "confirmed" : "not_reproduced",
            checks: [{
              path: candidate.path, findingCode: codes[0], referencedTargetPath,
              referenceSource, referenceKind: reference.referenceKind, referenceIndex,
              ...(inlineStyleIndex !== undefined ? { inlineStyleIndex } : {}),
              sourceSha256, missing, passed: missing
            }]
          } : { status: "inconclusive", checks: [], reason: "css_reference_evidence_mismatch_or_outside_repository" };
          if (inspected.files.find(file => file.path === candidate.path)?.sha256 !== sourceSha256) {
            verification = { status: "inconclusive", checks: [], reason: "css_source_sha_mismatch" };
          }
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_css_reference_target_missing_or_unsafe" };
        }
      } else if (codes.length === 1 &&
          ["html_media_target_missing", "html_script_target_missing"].includes(codes[0])) {
        const targetPath = task.payload.diagnostic?.targetPath;
        const referencedTargetPath = task.payload.diagnostic?.referencedTargetPath;
        const referenceSource = task.payload.diagnostic?.referenceSource;
        const referenceIndex = task.payload.diagnostic?.referenceIndex;
        const referenceTag = task.payload.diagnostic?.referenceTag;
        const referenceAttribute = task.payload.diagnostic?.referenceAttribute;
        const candidate = typeof targetPath === "string" &&
          task.payload.paths.length === 1 && task.payload.paths[0] === targetPath &&
          /\.html$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate && typeof referencedTargetPath === "string" &&
            typeof referenceSource === "string" && Number.isSafeInteger(referenceIndex) &&
            referenceIndex > 0 &&
            (codes[0] === "html_script_target_missing"
              ? referenceTag === "script" && referenceAttribute === "src"
              : typeof referenceTag === "string" && typeof referenceAttribute === "string")) {
          const pageSource = readFileSync(safeFile(candidate.path), "utf8");
          const references = codes[0] === "html_script_target_missing"
            ? extractExternalHtmlScripts([candidate.path], () => pageSource)
            : extractHtmlMediaReferences([candidate.path], () => pageSource);
          const reference = references.find(item => item.index === referenceIndex);
          const root = resolve(ROOT());
          const targetAbsolute = resolve(root, referencedTargetPath);
          const targetRelative = relative(root, targetAbsolute);
          const contained = Boolean(targetRelative && targetRelative !== ".." &&
            !targetRelative.startsWith(".." + "/") && !targetRelative.startsWith("/"));
          const exact = reference && reference.targetPath === referencedTargetPath &&
            reference.source === referenceSource &&
            (codes[0] === "html_script_target_missing"
              ? referenceTag === "script" && referenceAttribute === "src"
              : reference.tag === referenceTag && reference.attribute === referenceAttribute);
          const missing = contained && exact && !existsSync(targetAbsolute);
          const sourceSha256 = createHash("sha256").update(pageSource).digest("hex");
          verification = exact && contained ? {
            status: missing ? "confirmed" : "not_reproduced",
            checks: [{
              path: candidate.path, findingCode: codes[0],
              referencedTargetPath, referenceSource, referenceIndex,
              ...(referenceTag ? { referenceTag } : {}),
              ...(referenceAttribute ? { referenceAttribute } : {}),
              sourceSha256, missing, passed: missing
            }]
          } : { status: "inconclusive", checks: [], reason: "html_reference_evidence_mismatch_or_outside_repository" };
          if (inspected.files.find(file => file.path === candidate.path)?.sha256 !== sourceSha256) {
            verification = { status: "inconclusive", checks: [], reason: "html_source_sha_mismatch" };
          }
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_html_reference_target_missing_or_unsafe" };
        }
      } else if (codes.length === 1 && codes[0] === "embedded_html_script_syntax_invalid") {
        const targetPath = task.payload.diagnostic?.targetPath;
        const scriptIndex = task.payload.diagnostic?.inlineScriptIndex;
        const expectedScriptSha = task.payload.diagnostic?.inlineScriptSha256;
        const moduleScript = task.payload.diagnostic?.scriptModule;
        const candidate = typeof targetPath === "string" &&
          task.payload.paths.length === 1 && task.payload.paths[0] === targetPath &&
          /\.html$/i.test(targetPath)
          ? inspected.files.find(file => file.path === targetPath) : null;
        if (candidate && Number.isSafeInteger(scriptIndex) && scriptIndex > 0 &&
            /^[a-f0-9]{64}$/.test(String(expectedScriptSha || "")) &&
            typeof moduleScript === "boolean") {
          const pageSource = readFileSync(safeFile(candidate.path), "utf8");
          const inlineScripts = extractInlineHtmlScripts([candidate.path], () => pageSource);
          const script = inlineScripts.find(item => item.scriptIndex === scriptIndex);
          if (!script || script.sourceSha256 !== expectedScriptSha || script.module !== moduleScript) {
            verification = { status: "inconclusive", checks: [], reason: "inline_html_script_evidence_mismatch" };
          } else {
            const syntax = spawnSync(process.execPath,
              moduleScript ? ["--check", "--input-type=module", "-"] : ["--check", "-"], {
                cwd: ROOT(), input: script.source, encoding: "utf8", timeout: 15000,
                maxBuffer: 128 * 1024,
                env: { PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test" }
              });
            const syntaxError = syntax.error === undefined && syntax.status === 1 &&
              /(?:SyntaxError:|Unexpected token|Invalid or unexpected token|Unexpected end of input|unterminated string|unterminated template|Invalid regular expression)/i.test(String(syntax.stderr || syntax.stdout || ""));
            const sourceSha256 = createHash("sha256").update(pageSource).digest("hex");
            verification = {
              status: syntaxError ? "confirmed" :
                syntax.status === 0 ? "not_reproduced" : "inconclusive",
              checks: [{
                path: candidate.path + "#inline-script-" + scriptIndex, findingCode: codes[0],
                inlineScriptIndex: scriptIndex, inlineScriptSha256: script.sourceSha256,
                scriptModule: moduleScript, sourceSha256,
                passed: syntaxError, syntaxError,
                exit_code: syntax.status,
                error_code: syntax.error?.code || null,
                detail: String(syntax.stderr || syntax.stdout || "").slice(-500)
              }]
            };
          }
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_inline_html_script_target_missing_or_unsafe" };
        }
      } else if (codes.some(code => ["critical_source_syntax_invalid", "protected_source_syntax_invalid"].includes(code))) {
        const targetPath = task.payload.diagnostic?.targetPath;
        const candidate = typeof targetPath === "string" &&
          task.payload.paths.length === 1 && task.payload.paths[0] === targetPath
          ? inspected.files.find(file => file.path === targetPath) : null;
        const candidates = candidate && /\.(?:mjs|js|cjs|py)$/.test(candidate.path) ? [candidate] : [];
        if (candidates.length) {
          const checks = candidates.map(file => {
            const absolutePath = resolve(ROOT(), file.path);
            const python = /\.py$/i.test(file.path);
            const result = python
              ? spawnSync("python3", ["-c", "import ast,pathlib,sys; ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'), filename=sys.argv[1])", absolutePath], {
                  cwd: ROOT(), encoding: "utf8", timeout: 15000, maxBuffer: 128 * 1024,
                  env: { PATH: process.env.PATH || "", CI: "true", PYTHONDONTWRITEBYTECODE: "1" }
                })
              : spawnSync(process.execPath, ["--check", absolutePath], {
                  cwd: ROOT(), encoding: "utf8", timeout: 15000,
                  maxBuffer: 128 * 1024, env: { PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test" }
                });
            const sourceSha256 = createHash("sha256").update(readFileSync(absolutePath)).digest("hex");
            return { path: file.path, sourceSha256, passed: result.status === 0,
              error_code: result.error?.code || null, exit_code: result.status,
              stderr: String(result.stderr || "").slice(-1200) };
          });
          const syntaxErrors = checks.filter(check =>
            check.error_code === null && check.exit_code === 1 &&
            /(?:(?:SyntaxError|IndentationError|TabError):|Unexpected token|Invalid or unexpected token|Unexpected end of input|unterminated string|unterminated template|Invalid regular expression)/i.test(check.stderr)
          );
          verification = { status: checks.every(check => check.passed) ? "not_reproduced" :
            syntaxErrors.length === checks.length ? "confirmed" :
            syntaxErrors.length > 0 && checks.some(check => check.passed) ? "partially_verified" :
            "inconclusive", checks };
        } else {
          verification = { status: "inconclusive", checks: [], reason: "exact_syntax_target_missing_or_uninspected" };
        }
      } else if (isExactTestFailureTriage) {
        // Reproduce only against the exact test artifact. For an isolated repair
        // failure, also bind the paired source snapshot so a reproduced failure
        // can enter root-cause analysis without treating the test alone as proof
        // that the source is defective.
        verification = verifyExactTestTarget(
          task.payload.diagnostic?.testTargetPath, task.payload.paths, task.base_sha);
        if (task.payload.diagnostic?.failureCodes?.some(code =>
              code === "isolated_repair_tests_failed" || code === "unclassified_test_failure") &&
            verification.status === "test_failure_reproduced") {
          const sourceTargetPath = task.payload.diagnostic?.sourceTargetPath;
          const rawSourceCandidates = task.payload.diagnostic?.sourceCandidatePaths;
          const sourceCandidatePaths = rawSourceCandidates === undefined ? [] : rawSourceCandidates;
          const sourceTargets = [...new Set([
            ...(typeof sourceTargetPath === "string" ? [sourceTargetPath] : []),
            ...(Array.isArray(sourceCandidatePaths) ? sourceCandidatePaths : [])
          ])];
          if ((sourceTargetPath !== undefined && typeof sourceTargetPath !== "string") ||
              !Array.isArray(sourceCandidatePaths) || sourceCandidatePaths.length > 40 ||
              new Set(sourceCandidatePaths).size !== sourceCandidatePaths.length ||
              sourceTargets.some(path => typeof path !== "string" ||
                !isAllowedInspectionPath(path) || !/\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/.test(path) ||
                /\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(path) || /(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(path))) {
            verification = { status: "inconclusive", checks: [], reason: "repair_failure_source_candidates_disallowed" };
          } else if (sourceTargets.length) {
            const sourceSnapshot = inspect(sourceTargets, { ignoreMissing: true });
            const sourceFiles = sourceSnapshot.files.filter(file => sourceTargets.includes(file.path));
            if (sourceFiles.length !== sourceTargets.length) {
              verification = { status: "inconclusive", checks: [], reason: "repair_failure_source_candidate_missing" };
            } else {
              verification = {
                ...verification,
                checks: [...verification.checks, ...sourceFiles.map(sourceFile => ({
                  path: sourceFile.path,
                  findingCode: task.payload.diagnostic.failureCodes[0],
                  verifier: "same_sha_source_identity",
                  passed: true,
                  sourceSha256: sourceFile.sha256
                }))]
              };
            }
          }
        }
      } else if (codes.length === 1 &&
          !["critical_source_syntax_invalid", "protected_source_syntax_invalid", "repository_json_invalid",
            "relative_import_target_missing", "protected_relative_import_target_missing", "python_relative_import_target_missing",
            "python_absolute_import_target_missing", "html_control_accessible_name_missing",
            "css_asset_target_missing", "html_media_target_missing",
            "html_script_target_missing", "embedded_html_script_syntax_invalid"].includes(codes[0]) &&
          !deterministicRuleByCode[codes[0]]) {
        // Generic lane: bind the scanner's exact finding to one inspected source
        // snapshot. The resolver separately requires the same finding in the
        // current diagnostic report and verifies this exact source hash.
        const targetPath = task.payload.diagnostic?.targetPath;
        const targetPaths = Array.isArray(task.payload.diagnostic?.targetPaths)
          ? task.payload.diagnostic.targetPaths : [targetPath];
        const candidates = targetPaths.length >= 1 && targetPaths.length <= MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE &&
          targetPaths[0] === targetPath && task.payload.paths.length === targetPaths.length &&
          [...task.payload.paths].sort().join("\n") === [...targetPaths].sort().join("\n") &&
          new Set(targetPaths).size === targetPaths.length &&
          targetPaths.every(path => typeof path === "string" && task.payload.paths.includes(path))
          ? targetPaths.map(path => inspected.files.find(file => file.path === path)) : [];
        if (targetPaths[0] === targetPath && candidates.length === targetPaths.length &&
            candidates.every(Boolean) && /^[a-z0-9_:-]{1,100}$/.test(String(codes[0] || "")) &&
            ["critical", "high", "medium", "low"].includes(task.payload.diagnostic?.severity)) {
          const checks = candidates.map(candidate => {
            const source = readFileSync(safeFile(candidate.path));
            const sourceSha256 = createHash("sha256").update(source).digest("hex");
            return { path: candidate.path, findingCode: codes[0], sourceSha256,
              passed: sourceSha256 === candidate.sha256,
              verifier: "same_sha_source_identity" };
          });
          verification = checks.every(check => check.passed)
            ? { status: "confirmed", checks }
            : { status: "inconclusive", checks, reason: "generic_source_sha_mismatch" };
        } else {
          verification = { status: "inconclusive", checks: [], reason: "generic_exact_target_missing_or_unsafe" };
        }
      }
      const verificationAccepted = Boolean(
        (verification.status === "confirmed" && !isExactTestFailureTriage) ||
        (isExactTestFailureTriage === true &&
          ["test_failure_reproduced", "not_reproduced"].includes(verification.status))
      );
      if (isExactTestFailureTriage && verificationAccepted) {
        const sourceTargetPath = verification.status === "test_failure_reproduced"
          ? task.payload.diagnostic?.sourceTargetPath : null;
        const sourceCandidatePaths = verification.status === "test_failure_reproduced" &&
          Array.isArray(task.payload.diagnostic?.sourceCandidatePaths)
          ? task.payload.diagnostic.sourceCandidatePaths : [];
        inspected = inspect([
          ...task.payload.paths,
          ...(typeof sourceTargetPath === "string" ? [sourceTargetPath] : []),
          ...sourceCandidatePaths
        ]);
      }
      return { success: verificationAccepted, evidence: { verified: verificationAccepted, baseSha: task.base_sha,
        diagnostic: task.payload.diagnostic, verification, ...inspected } };
    }
    case "run_repository_tests": {
      if (task.payload.baseSha !== task.base_sha) throw new Error("test_base_sha_mismatch");
      const tests = runTests(task.base_sha);
      return { success: tests.passed, evidence: { verified: true, baseSha: task.base_sha, ...tests } };
    }
    default: throw new Error("action_not_allowlisted");
  }
}
export function runOneGithubNativeTask({ taskId = process.env.GITHUB_NATIVE_TASK_ID || "" } = {}) {
  recoverExpiredGithubNativeTaskLeases();
  const claim = claimNextGithubNativeTask({ baseSha: checkedOutSha(), taskId });
  if (!claim) return { executed: false, reason: taskId ? "requested_task_not_queued" : "queue_empty",
    requestedTaskId: taskId || null, summary: githubNativeTaskQueueSummary() };
  try {
    const result = executeGithubNativeTask(claim.task);
    const persisted = result.success
      ? completeGithubNativeTask(claim.task.id, claim.lease_token, result)
      : failGithubNativeTask(claim.task.id, claim.lease_token, "task_checks_failed", JSON.stringify(result.evidence).slice(0, 500));
    if (!persisted.updated) {
      return { executed: true, taskId: claim.task.id, status: "lease_lost",
        reason: persisted.reason || "task_result_not_persisted", result };
    }
    return { executed: true, taskId: claim.task.id, status: result.success ? "completed" : "failed", result };
  } catch (error) {
    try {
      const persisted = failGithubNativeTask(claim.task.id, claim.lease_token, "executor_error", String(error?.message || error));
      if (persisted.updated) {
        return { executed: true, taskId: claim.task.id, status: "failed", error_code: "executor_error" };
      }
      return { executed: true, taskId: claim.task.id, status: "lease_lost",
        reason: persisted.reason || "failure_record_not_persisted", error_code: "executor_error" };
    } catch (persistenceError) {
      return { executed: true, taskId: claim.task.id, status: "failure_persistence_failed",
        error_code: "executor_error", persistence_error: String(persistenceError?.message || persistenceError).slice(0, 240) };
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  console.log(JSON.stringify(runOneGithubNativeTask()));
}
