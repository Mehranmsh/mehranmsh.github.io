import { isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";

const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const TEST_PATH = /^(?:scripts\/.+\.test\.(?:mjs|js|cjs)|(?:scripts|ai-singer|engine)\/test_[A-Za-z0-9_]+\.py)$/;

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function fail(code) { return { ok: false, code }; }

export const GITHUB_NATIVE_ROOT_CAUSE_RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "classification", "confidence", "summary", "causalChain", "candidateTargets", "missingEvidence", "repairDisposition"],
  properties: {
    schemaVersion: { type: "integer", enum: [1] },
    classification: { type: "string", enum: ["source_defect", "test_defect", "environmental", "inconclusive"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    summary: { type: "string", minLength: 12, maxLength: 600 },
    causalChain: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", minLength: 8, maxLength: 300 } },
    candidateTargets: {
      type: "array", maxItems: 4,
      items: {
        type: "object", additionalProperties: false,
        required: ["path", "sourceSha256", "rationale", "evidenceLines"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 240 },
          sourceSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
          rationale: { type: "string", minLength: 8, maxLength: 300 },
          evidenceLines: { type: "array", maxItems: 8, items: { type: "integer", minimum: 1 } }
        }
      }
    },
    missingEvidence: { type: "array", maxItems: 6, items: { type: "string", minLength: 4, maxLength: 240 } },
    repairDisposition: { type: "string", enum: ["separate_source_verification_required", "manual_review", "no_repair"] }
  }
});

function validateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "baseSha,failureCode,failureClass,failureOutput,files,requestId,testSourceSha256,testSummary,testTargetPath" ||
      !SHA40.test(String(body.baseSha || "")) ||
      !SHA64.test(String(body.requestId || "")) ||
      !["repository_tests_failed", "isolated_repair_tests_failed"].includes(body.failureCode) ||
      !TEST_PATH.test(String(body.testTargetPath || "")) ||
      !SHA64.test(String(body.testSourceSha256 || "")) ||
      !["module_resolution", "syntax", "assertion", "type_error", "reference_error", "test_framework_import_missing", "timeout", "test_failure_unclassified", "tap_summary_missing_or_invalid", "test_output_unverified", "runner_exit_nonzero"].includes(body.failureClass) ||
      !body.testSummary || typeof body.testSummary !== "object" || Array.isArray(body.testSummary) ||
      Object.keys(body.testSummary).sort().join(",") !== "failed,passed,total" ||
      !Number.isSafeInteger(body.testSummary.total) || body.testSummary.total < 1 ||
      !Number.isSafeInteger(body.testSummary.failed) || body.testSummary.failed < 1 ||
      !Number.isSafeInteger(body.testSummary.passed) || body.testSummary.passed < 0 ||
      body.testSummary.failed + body.testSummary.passed !== body.testSummary.total ||
      typeof body.failureOutput !== "string" || body.failureOutput.length > 4000 ||
      !Array.isArray(body.files) || body.files.length < 1 || body.files.length > 6) return false;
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
    if (totalContent > 9000) return false;
    if (file.path === body.testTargetPath) testFile = file;
  }
  return Boolean(testFile && testFile.sourceSha256 === body.testSourceSha256);
}

function validateAnalysis(value, body, fileMap) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "candidateTargets,causalChain,classification,confidence,missingEvidence,repairDisposition,schemaVersion,summary" ||
      value.schemaVersion !== 1 ||
      !["source_defect", "test_defect", "environmental", "inconclusive"].includes(value.classification) ||
      typeof value.confidence !== "number" || value.confidence < 0 || value.confidence > 1 ||
      typeof value.summary !== "string" || value.summary.length < 12 || value.summary.length > 600 ||
      !Array.isArray(value.causalChain) || value.causalChain.length < 1 || value.causalChain.length > 6 ||
      !value.causalChain.every(item => typeof item === "string" && item.length >= 8 && item.length <= 300) ||
      !Array.isArray(value.candidateTargets) || value.candidateTargets.length > 4 ||
      !Array.isArray(value.missingEvidence) || value.missingEvidence.length > 6 ||
      !value.missingEvidence.every(item => typeof item === "string" && item.length >= 4 && item.length <= 240) ||
      !["separate_source_verification_required", "manual_review", "no_repair"].includes(value.repairDisposition)) return false;
  const seen = new Set();
  for (const target of value.candidateTargets) {
    if (!target || typeof target !== "object" || Array.isArray(target) ||
        Object.keys(target).sort().join(",") !== "evidenceLines,path,rationale,sourceSha256" ||
        typeof target.path !== "string" || target.path === body.testTargetPath ||
        TEST_PATH.test(target.path) || !isAllowedInspectionPath(target.path) ||
        typeof target.rationale !== "string" || target.rationale.length < 8 || target.rationale.length > 300 ||
        !Array.isArray(target.evidenceLines) || target.evidenceLines.length > 8 ||
        !target.evidenceLines.every(line => Number.isSafeInteger(line) && line >= 1) ||
        seen.has(target.path)) return false;
    const supplied = fileMap.get(target.path);
    if (!supplied || supplied.sourceSha256 !== target.sourceSha256) return false;
    const lineCount = supplied.content.split(/\r?\n/).length;
    if (target.evidenceLines.some(line => line > lineCount)) return false;
    seen.add(target.path);
  }
  if (value.classification === "source_defect" && value.confidence >= 0.8 &&
      value.candidateTargets.length > 0) {
    return value.repairDisposition === "separate_source_verification_required";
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
  if (!testFile || !TEST_PATH.test(testFile.path)) return fail("exact_test_evidence_missing");
  const prompt = [
    "Perform a cross-file root-cause analysis of a test failure reproduced on one immutable repository SHA.",
    "Classify the cause as source_defect, test_defect, environmental, or inconclusive.",
    "Use only the supplied files and failure output. Do not invent paths, hashes, stack frames, or evidence.",
    "Do not generate code, diffs, patches, or commit instructions. This analysis never authorizes repair.",
    "A source candidate must be a supplied non-test file and cite line numbers from its supplied excerpt.",
    "If the evidence does not establish a source defect, choose manual_review or no_repair.",
    "Return only the requested JSON schema.",
    JSON.stringify({
      baseSha: body.baseSha, failureCode: body.failureCode, failureClass: body.failureClass,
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
  ], responseSchema: GITHUB_NATIVE_ROOT_CAUSE_RESPONSE_SCHEMA, maxTokens: 1200, temperature: 0 }); }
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
    failureCode: body.failureCode, testTargetPath: body.testTargetPath,
    testSourceSha256: body.testSourceSha256,
    analysis, sourceVerificationRequired: true, patchAuthorized: false
  };
}


import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const TEST_PATH = /^(?:scripts\/.+\.test\.(?:mjs|js|cjs)|(?:scripts|ai-singer|engine)\/test_[A-Za-z0-9_]+\.py)$/;
const SOURCE_PATH = /^(?:scripts|src|tests|pages|components|modules|social|nexus|ai|music-studio|studio|assets\/(?:js|css)|public\/(?:js|css)|ai-singer|engine)\/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|py)$/;
const IMPORTS = /\bfrom\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*["'](\.{1,2}\/[^"']+)["']|\brequire\s*\(\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']/g;

function sha256(value) { return createHash("sha256").update(value, "utf8").digest("hex"); }
function isTestPath(path) { return TEST_PATH.test(path) || /(?:^|\/)[^/]+\.test\.(?:mjs|js|cjs)$/i.test(path); }
function safeAbsolutePath(root, path) {
  if (typeof path !== "string" || !SOURCE_PATH.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return null;
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  if (!rel || rel === ".." || rel.startsWith(".." + "/") || rel.startsWith("/")) return null;
  try {
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const real = realpathSync(absolute);
    const realRel = relative(root, real);
    if (!realRel || realRel === ".." || realRel.startsWith(".." + "/") || realRel.startsWith("/")) return null;
    return absolute;
  } catch { return null; }
}
function resolveImport(root, importer, specifier) {
  const base = resolve(root, dirname(importer), specifier);
  const rel = relative(root, base).replaceAll("\\", "/");
  const candidates = [rel, rel + ".mjs", rel + ".js", rel + ".cjs", rel + ".py"];
  for (const candidate of candidates) {
    const absolute = safeAbsolutePath(root, candidate);
    if (absolute) return candidate;
  }
  return null;
}
function importedLocalPaths(root, path, source) {
  const found = [];
  for (const match of source.matchAll(IMPORTS)) {
    const specifier = match[1] || match[2] || match[3] || match[4];
    const resolved = resolveImport(root, path, specifier);
    if (resolved && !isTestPath(resolved) && !found.includes(resolved)) found.push(resolved);
  }
  return found;
}
function makeEvidenceFile(root, path, maxChars) {
  const absolute = safeAbsolutePath(root, path);
  if (!absolute) return null;
  const source = readFileSync(absolute, "utf8");
  const truncated = source.length > maxChars;
  const content = truncated
    ? source.slice(0, Math.floor(maxChars * 0.8)) + "\n/* excerpt truncated */\n" + source.slice(-Math.floor(maxChars * 0.2))
    : source;
  return {
    path, sourceSha256: sha256(source), content, contentSha256: sha256(content), truncated
  };
}
function writeResult(path, result) {
  if (path) writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
  else process.stdout.write(JSON.stringify(result) + "\n");
}

async function main() {
  const taskResultPath = process.env.GITHUB_NATIVE_TASK_RESULT_PATH || "";
  const outputPath = process.env.GITHUB_NATIVE_ROOT_CAUSE_RESULT_PATH || "";
  const skip = reason => writeResult(outputPath, { status: "skipped", reason, patchAuthorized: false });
  if (!taskResultPath || !existsSync(taskResultPath)) return skip("task_result_unavailable");
  let taskResult;
  try { taskResult = JSON.parse(readFileSync(taskResultPath, "utf8")); }
  catch { return skip("task_result_invalid"); }
  const evidence = taskResult?.result?.evidence;
  const diagnostic = evidence?.diagnostic;
  const verification = evidence?.verification;
  const failureCodes = diagnostic?.failureCodes;
  const failureCode = Array.isArray(failureCodes)
    ? failureCodes.find(code => ["repository_tests_failed", "isolated_repair_tests_failed"].includes(code))
    : null;
  const testCheck = verification?.checks?.[0];
  if (taskResult?.executed !== true || taskResult?.status !== "completed" ||
      taskResult?.result?.success !== true || verification?.status !== "test_failure_reproduced" ||
      !failureCode || !TEST_PATH.test(String(diagnostic?.testTargetPath || "")) ||
      evidence?.baseSha !== process.env.GITHUB_SHA?.toLowerCase() ||
      !Number.isSafeInteger(testCheck?.total) || testCheck.total < 1 ||
      !Number.isSafeInteger(testCheck?.failed) || testCheck.failed < 1) {
    return skip("no_exact_reproduced_test_failure");
  }
  const root = realpathSync(process.cwd());
  const testTargetPath = diagnostic.testTargetPath;
  const testFile = makeEvidenceFile(root, testTargetPath, 4500);
  if (!testFile || !TEST_PATH.test(testTargetPath)) return skip("exact_test_source_unavailable");
  const files = [testFile];
  const pending = importedLocalPaths(root, testTargetPath, readFileSync(safeAbsolutePath(root, testTargetPath), "utf8"));
  const seen = new Set([testTargetPath]);
  while (pending.length && files.length < 6) {
    const next = pending.shift();
    if (seen.has(next) || isTestPath(next)) continue;
    seen.add(next);
    const file = makeEvidenceFile(root, next, 900);
    if (!file) continue;
    files.push(file);
    const absolute = safeAbsolutePath(root, next);
    if (absolute) {
      for (const child of importedLocalPaths(root, next, readFileSync(absolute, "utf8"))) {
        if (!seen.has(child) && pending.length < 20) pending.push(child);
      }
    }
  }
  const baseSha = String(evidence.baseSha).toLowerCase();
  const workerBase = String(process.env.MEHRAN_WORKER_BASE_URL || "").replace(/\/+$/, "");
  const token = String(process.env.MEHRAN_ORCHESTRATOR_TOKEN || "");
  if (!/^https:\/\//i.test(workerBase) || token.length < 40) return skip("root_cause_worker_not_configured");
  const failureOutput = String(testCheck.outputExcerpt || (testCheck.failureDetails || []).join("\n"))
    .replace(/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .slice(-3500);
  const requestId = sha256(baseSha + ":" + testTargetPath + ":" +
    String(process.env.GITHUB_RUN_ID || "") + ":" + String(Date.now()));
  const body = {
    baseSha, requestId, failureCode, testTargetPath,
    testSourceSha256: testFile.sourceSha256,
    failureClass: String(testCheck.failureClass || "test_failure_unclassified"),
    testSummary: { total: testCheck.total, passed: testCheck.passed, failed: testCheck.failed },
    failureOutput, files
  };
  try {
    const response = await fetch(workerBase + "/agent/v1/github-native/root-cause/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000)
    });
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok || payload?.ok !== true) {
      return writeResult(outputPath, { status: "deferred",
        reason: String(payload?.code || "root_cause_worker_http_" + response.status).slice(0, 100),
        baseSha, testTargetPath, patchAuthorized: false });
    }
    return writeResult(outputPath, {
      status: "analyzed", baseSha, testTargetPath, failureCode,
      result: payload, patchAuthorized: false
    });
  } catch (error) {
    return writeResult(outputPath, {
      status: "deferred", reason: String(error?.name || "root_cause_worker_unavailable").slice(0, 80),
      baseSha, testTargetPath, patchAuthorized: false
    });
  }
}
main().catch(() => {
  writeResult(process.env.GITHUB_NATIVE_ROOT_CAUSE_RESULT_PATH || "", {
    status: "deferred", reason: "root_cause_analysis_script_failed", patchAuthorized: false
  });
});
