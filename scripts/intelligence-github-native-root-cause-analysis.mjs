import { isAllowedInspectionPath, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const ROOT_CAUSE_TEST_ROOTS = new Set([
  "scripts", "src", "tests", "api", "lib", "server", "services", "functions",
  "routes", "utils", "hooks", "store", "state", "config", "styles", "themes",
  "data", "locales", "i18n", "workers", "pages", "components", "modules",
  "social", "nexus", "ai", "music-studio", "studio", "assets", "public",
  "ai-singer", "engine"
]);
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const FAILURE_CLASSES = new Set(["module_resolution", "syntax", "assertion", "type_error", "reference_error", "test_framework_import_missing", "module_import", "module_export_mismatch", "timeout", "d1_internal_error", "d1_json1_unsupported", "d1_schema_mismatch", "d1_quota_exceeded", "d1_binding_missing", "d1_query_timeout", "d1_transaction_conflict", "environment_network", "environment_dns", "environment_tls", "environment_proxy", "environment_rate_limit", "environment_quota", "environment_http_gateway", "environment_permission", "environment_resource", "environment_container", "environment_authentication", "environment_service", "environment_storage", "environment_database", "environment_dependency_registry", "environment_clock", "build_toolchain", "dependency_integrity", "configuration", "migration", "data_integrity", "serialization", "concurrency_conflict", "race_condition", "cache_consistency", "api_contract", "worker_runtime", "platform_compatibility", "filesystem", "database", "process_crash", "validation_failure", "test_discovery", "test_framework", "test_failure_unclassified", "tap_summary_missing_or_invalid", "test_output_unverified", "runner_exit_nonzero"]);

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function fail(code) { return { ok: false, code }; }

export function isSupportedGithubNativeRootCauseTestPath(value) {
  if (typeof value !== "string" || !isAllowedInspectionPath(value) ||
      !isTestSourcePath(value) || !/\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts|py)$/i.test(value)) return false;
  const segments = value.split("/");
  if (!ROOT_CAUSE_TEST_ROOTS.has(segments[0])) return false;
  const filename = segments.at(-1) || "";
  const stem = filename.replace(/\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts|py)$/i, "");
  const explicitlyNamedTest = /^test[-_]/i.test(stem) ||
    /\.(?:test|spec)$/i.test(stem);
  const dedicatedTestDirectory = segments.some(segment => /^__tests__$/i.test(segment));
  return explicitlyNamedTest || dedicatedTestDirectory;
}
export const GITHUB_NATIVE_ROOT_CAUSE_RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "classification", "confidence", "summary", "causalChain", "candidateTargets", "missingEvidence", "repairDisposition"],
  properties: {
    schemaVersion: { type: "integer", enum: [1] },
    classification: { type: "string", enum: ["source_defect", "test_defect", "environmental", "inconclusive"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    summary: { type: "string", minLength: 12, maxLength: 600 },
    causalChain: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", minLength: 8, maxLength: 300 } },
    candidateTargets: {
      type: "array", maxItems: 40,
      items: {
        type: "object", additionalProperties: false,
        required: ["path", "sourceSha256", "rationale", "evidenceLines"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 240 },
          sourceSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
          rationale: { type: "string", minLength: 8, maxLength: 300 },
          evidenceLines: { type: "array", maxItems: 20, items: { type: "integer", minimum: 1 } }
        }
      }
    },
    missingEvidence: { type: "array", maxItems: 16, items: { type: "string", minLength: 4, maxLength: 240 } },
    repairDisposition: { type: "string", enum: ["separate_source_verification_required", "manual_review", "no_repair"] }
  }
});

function validateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !["baseSha,failureClass,failureCode,failureOutput,files,requestId,testSourceSha256,testSummary,testTargetPath", "baseSha,failureClass,failureCode,failureOutput,files,requestId,sourceTargetPath,testSourceSha256,testSummary,testTargetPath", "baseSha,failureClass,failureClasses,failureCode,failureOutput,files,requestId,testSourceSha256,testSummary,testTargetPath", "baseSha,failureClass,failureClasses,failureCode,failureOutput,files,requestId,sourceTargetPath,testSourceSha256,testSummary,testTargetPath"].includes(Object.keys(body).sort().join(",")) ||
      !SHA40.test(String(body.baseSha || "")) ||
      !SHA64.test(String(body.requestId || "")) ||
      !["repository_tests_failed", "isolated_repair_tests_failed", "unclassified_test_failure"].includes(body.failureCode) ||
      !isSupportedGithubNativeRootCauseTestPath(body.testTargetPath) ||
      (body.sourceTargetPath !== undefined && (typeof body.sourceTargetPath !== "string" || body.sourceTargetPath === body.testTargetPath || isTestSourcePath(body.sourceTargetPath) || !isAllowedInspectionPath(body.sourceTargetPath))) ||
      !SHA64.test(String(body.testSourceSha256 || "")) ||
      !FAILURE_CLASSES.has(body.failureClass) ||
      (body.failureClasses !== undefined && (!Array.isArray(body.failureClasses) || body.failureClasses.length < 1 || body.failureClasses.length > 32 || body.failureClasses[0] !== body.failureClass || new Set(body.failureClasses).size !== body.failureClasses.length || !body.failureClasses.every(item => FAILURE_CLASSES.has(item)))) ||
      !body.testSummary || typeof body.testSummary !== "object" || Array.isArray(body.testSummary) ||
      Object.keys(body.testSummary).sort().join(",") !== "failed,passed,total" ||
      !Number.isSafeInteger(body.testSummary.total) || body.testSummary.total < 1 ||
      !Number.isSafeInteger(body.testSummary.failed) || body.testSummary.failed < 1 ||
      !Number.isSafeInteger(body.testSummary.passed) || body.testSummary.passed < 0 ||
      body.testSummary.failed + body.testSummary.passed !== body.testSummary.total ||
      typeof body.failureOutput !== "string" || body.failureOutput.length > 6000 ||
      !Array.isArray(body.files) || body.files.length < 1 || body.files.length > 81) return false;
  const paths = new Set();
  let totalContent = 0;
  let testFile = null;
  for (const file of body.files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        Object.keys(file).sort().join(",") !== "content,contentSha256,path,sourceSha256,truncated" ||
        typeof file.path !== "string" || !isAllowedInspectionPath(file.path) ||
        !SHA64.test(String(file.sourceSha256 || "")) ||
        !SHA64.test(String(file.contentSha256 || "")) ||
        typeof file.content !== "string" || file.content.length < 1 || file.content.length > 6000 ||
        typeof file.truncated !== "boolean" || paths.has(file.path)) return false;
    paths.add(file.path);
    totalContent += file.content.length;
    if (totalContent > 200000) return false;
    if (file.path === body.testTargetPath) testFile = file;
  }
  const sourceFile = body.sourceTargetPath ? body.files.some(file => file?.path === body.sourceTargetPath) : true;
  return Boolean(testFile && testFile.sourceSha256 === body.testSourceSha256 && sourceFile);
}


/** Stable cache identity for the same immutable, reproduced test failure. */
export async function createGithubNativeRootCauseCacheKey(body) {
  if (!validateBody(body)) return null;
  const identity = {
    baseSha: body.baseSha,
    failureCode: body.failureCode,
    failureClass: body.failureClass,
    failureClasses: body.failureClasses || [body.failureClass],
    testTargetPath: body.testTargetPath,
    testSourceSha256: body.testSourceSha256,
    testSummary: body.testSummary,
    failureOutputSha256: await sha256(body.failureOutput),
    sourceTargetPath: body.sourceTargetPath || null,
    files: body.files.map(file => ({
      path: file.path, sourceSha256: file.sourceSha256,
      contentSha256: file.contentSha256, truncated: file.truncated
    })).sort((a, b) => a.path.localeCompare(b.path))
  };
  return sha256(JSON.stringify(identity));
}

export function isValidGithubNativeRootCauseCacheEntry(entry, body, cacheKey) {
  return Boolean(entry && typeof entry === "object" && !Array.isArray(entry) &&
    entry.schemaVersion === 1 && SHA64.test(String(entry.cacheKey || "")) && entry.cacheKey === cacheKey &&
    entry.baseSha === body.baseSha && entry.failureCode === body.failureCode &&
    entry.failureClass === body.failureClass && JSON.stringify(entry.failureClasses || [entry.failureClass]) === JSON.stringify(body.failureClasses || [body.failureClass]) && entry.testTargetPath === body.testTargetPath &&
    (entry.sourceTargetPath ?? null) === (body.sourceTargetPath ?? null) &&
    entry.testSourceSha256 === body.testSourceSha256 &&
    SHA64.test(String(entry.failureOutputSha256 || "")) && entry.result?.ok === true &&
    entry.result?.baseSha === body.baseSha &&
    entry.result?.testTargetPath === body.testTargetPath &&
    (entry.result?.sourceTargetPath ?? null) === (body.sourceTargetPath ?? null) &&
    entry.result?.patchAuthorized === false &&
    entry.result?.analysis && typeof entry.result.analysis === "object");
}

function validateAnalysis(value, body, fileMap) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "candidateTargets,causalChain,classification,confidence,missingEvidence,repairDisposition,schemaVersion,summary" ||
      value.schemaVersion !== 1 ||
      !["source_defect", "test_defect", "environmental", "inconclusive"].includes(value.classification) ||
      typeof value.confidence !== "number" || value.confidence < 0 || value.confidence > 1 ||
      typeof value.summary !== "string" || value.summary.length < 12 || value.summary.length > 600 ||
      !Array.isArray(value.causalChain) || value.causalChain.length < 1 || value.causalChain.length > 16 ||
      !value.causalChain.every(item => typeof item === "string" && item.length >= 8 && item.length <= 300) ||
      !Array.isArray(value.candidateTargets) || value.candidateTargets.length > 40 ||
      !Array.isArray(value.missingEvidence) || value.missingEvidence.length > 16 ||
      !value.missingEvidence.every(item => typeof item === "string" && item.length >= 4 && item.length <= 240) ||
      !["separate_source_verification_required", "manual_review", "no_repair"].includes(value.repairDisposition)) return false;
  const seen = new Set();
  for (const target of value.candidateTargets) {
    if (!target || typeof target !== "object" || Array.isArray(target) ||
        Object.keys(target).sort().join(",") !== "evidenceLines,path,rationale,sourceSha256" ||
        typeof target.path !== "string" || target.path === body.testTargetPath ||
        isTestSourcePath(target.path) || !isAllowedInspectionPath(target.path) ||
        typeof target.rationale !== "string" || target.rationale.length < 8 || target.rationale.length > 300 ||
        !Array.isArray(target.evidenceLines) || target.evidenceLines.length > 20 ||
        !target.evidenceLines.every(line => Number.isSafeInteger(line) && line >= 1) ||
        seen.has(target.path)) return false;
    const supplied = fileMap.get(target.path);
    if (!supplied || supplied.sourceSha256 !== target.sourceSha256) return false;
    const lineCount = supplied.content.split(/\r?\n/).length;
    if (target.evidenceLines.some(line => line > lineCount)) return false;
    seen.add(target.path);
  }
  if (value.classification === "source_defect") {
    if (value.candidateTargets.length < 1) return false;
    if (value.confidence >= 0.8) {
      return value.repairDisposition === "separate_source_verification_required";
    }
    return value.repairDisposition !== "separate_source_verification_required";
  }
  return value.repairDisposition !== "separate_source_verification_required";
}

/**
 * Analyze a reproduced test failure. This produces diagnosis only: it never
 * creates a patch, approves a target, or bypasses the independent source
 * verification and isolated-test gates in the repair runner.
 */
export async function analyzeGithubNativeRootCause({ body, runAI } = {}) {
  if (typeof runAI !== "function" || !validateBody(body)) return fail("invalid_root_cause_analysis_request");
  const fileMap = new Map();
  for (const file of body.files) {
    if (await sha256(file.content) !== file.contentSha256) return fail("root_cause_evidence_digest_mismatch");
    fileMap.set(file.path, file);
  }
  const testFile = fileMap.get(body.testTargetPath);
  if (!testFile || !isSupportedGithubNativeRootCauseTestPath(testFile.path)) return fail("exact_test_evidence_missing");
  const prompt = [
    "Perform a cross-file root-cause analysis of a test failure reproduced on one immutable repository SHA.",
    "Classify the cause as source_defect, test_defect, environmental, or inconclusive.",
    "Use only the supplied files and failure output. Do not invent paths, hashes, stack frames, or evidence.",
    "If sourceTargetPath is supplied, inspect that exact same-SHA source file as a primary candidate. If multiple non-test source files are supplied from stack evidence, compare them without privileging their order; cite only supplied lines and hashes.",
    "Do not generate code, diffs, patches, or commit instructions. This analysis never authorizes repair.",
    "A source candidate must be a supplied non-test file and cite line numbers from its supplied excerpt.",
    "If the evidence does not establish a source defect, choose manual_review or no_repair.",
    "Return only the requested JSON schema.",
    JSON.stringify({
      baseSha: body.baseSha, failureCode: body.failureCode, failureClass: body.failureClass, failureClasses: body.failureClasses || [body.failureClass],
      sourceTargetPath: body.sourceTargetPath || null,
      testTargetPath: body.testTargetPath, testSummary: body.testSummary,
      failureOutput: body.failureOutput, files: body.files.map(file => ({
        path: file.path, sourceSha256: file.sourceSha256,
        truncated: file.truncated, content: file.content
      }))
    })
  ].join("\n\n");
  let generated;
  try { generated = await runAI({ messages: [
    { role: "system", content: "You are a repository reliability analyst. Be conservative and evidence-bound." },
    { role: "user", content: prompt }
  ], responseSchema: GITHUB_NATIVE_ROOT_CAUSE_RESPONSE_SCHEMA, maxTokens: 4200, temperature: 0 }); }
  catch { return fail("root_cause_analysis_provider_failed"); }
  if (!generated || generated.ok !== true || typeof generated.text !== "string") {
    return fail(/^[a-z0-9_]{1,80}$/.test(String(generated?.code || "")) ? generated.code : "root_cause_analysis_provider_failed");
  }
  let analysis;
  try { analysis = JSON.parse(generated.text); }
  catch { return fail("root_cause_analysis_output_invalid"); }
  if (!validateAnalysis(analysis, body, fileMap)) return fail("root_cause_analysis_evidence_validation_failed");
  return {
    ok: true, baseSha: body.baseSha, requestId: body.requestId,
    failureCode: body.failureCode, failureClasses: body.failureClasses || [body.failureClass], testTargetPath: body.testTargetPath,
    ...(body.sourceTargetPath ? { sourceTargetPath: body.sourceTargetPath } : {}),
    testSourceSha256: body.testSourceSha256,
    analysis, sourceVerificationRequired: true, patchAuthorized: false
  };
}
