import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createGithubNativeRootCauseCacheKey, isValidGithubNativeRootCauseCacheEntry } from "./intelligence-github-native-root-cause-analysis.mjs";
import { buildRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";
import { importedLocalPythonPaths } from "./intelligence-python-import-resolution.mjs";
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
  // Keep excerpts anchored at byte/line zero. Concatenating a tail excerpt
  // shifts its line numbers and makes model-cited evidence point at the wrong
  // lines in the immutable source file. A prefix preserves exact source lines.
  const content = truncated ? source.slice(0, maxChars) : source;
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
    ? failureCodes.find(code => ["repository_tests_failed", "isolated_repair_tests_failed", "unclassified_test_failure"].includes(code))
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
  const sourceTargetPath = diagnostic?.sourceTargetPath;
  if (sourceTargetPath !== undefined) {
    const sourceFile = typeof sourceTargetPath === "string" && sourceTargetPath !== testTargetPath &&
      !isTestPath(sourceTargetPath) ? makeEvidenceFile(root, sourceTargetPath, 1200) : null;
    if (!sourceFile) return skip("exact_source_target_identity_unavailable");
    files.push(sourceFile);
  }
  const testSource = readFileSync(safeAbsolutePath(root, testTargetPath), "utf8");
  const pending = testTargetPath.endsWith(".py")
    ? importedLocalPythonPaths(root, testTargetPath, testSource, path => Boolean(safeAbsolutePath(root, path)))
    : importedLocalPaths(root, testTargetPath, testSource);
  const seen = new Set([testTargetPath, ...(sourceTargetPath ? [sourceTargetPath] : [])]);
  while (pending.length && files.length < 12) {
    const next = pending.shift();
    if (seen.has(next) || isTestPath(next)) continue;
    seen.add(next);
    const file = makeEvidenceFile(root, next, 900);
    if (!file) continue;
    files.push(file);
    const absolute = safeAbsolutePath(root, next);
    if (absolute) {
      const childSource = readFileSync(absolute, "utf8");
      const children = next.endsWith(".py")
        ? importedLocalPythonPaths(root, next, childSource, path => Boolean(safeAbsolutePath(root, path)))
        : importedLocalPaths(root, next, childSource);
      for (const child of children) {
        if (!seen.has(child) && pending.length < 40) pending.push(child);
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
  const failureEvidence = buildRootCauseFailureEvidence({
    output: failureOutput, failureClass: String(testCheck.failureClass || "test_failure_unclassified"),
    total: testCheck.total, failed: testCheck.failed, root
  });
  if (!failureEvidence) return skip("failure_evidence_unavailable");
  const body = {
    baseSha, requestId: sha256(baseSha + ":" + testTargetPath + ":" + testFile.sourceSha256), failureCode, testTargetPath,
    ...(sourceTargetPath ? { sourceTargetPath } : {}),
    testSourceSha256: testFile.sourceSha256,
    failureClass: String(testCheck.failureClass || "test_failure_unclassified"),
    testSummary: { total: testCheck.total,
      passed: Number.isSafeInteger(testCheck.passed) ? testCheck.passed : Math.max(0, testCheck.total - testCheck.failed),
      failed: testCheck.failed },
    failureOutput, files
  };
  const cacheKey = await createGithubNativeRootCauseCacheKey(body);
  const cacheDirectory = resolve(root, "intelligence", "github-native", "root-cause-cache");
  let cachePath = "";
  try {
    let current = root;
    for (const segment of ["intelligence", "github-native", "root-cause-cache"]) {
      current = resolve(current, segment);
      try {
        const stat = lstatSync(current);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("unsafe_root_cause_cache_directory");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        mkdirSync(current);
      }
    }
    cachePath = resolve(cacheDirectory, sha256(testTargetPath) + ".json");
    const rel = relative(root, cachePath);
    if (!rel || rel.startsWith("..") || rel.startsWith("/")) cachePath = "";
    if (cachePath && existsSync(cachePath)) {
      const stat = lstatSync(cachePath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("unsafe_root_cause_cache_file");
      let cached = null;
      try { cached = JSON.parse(readFileSync(cachePath, "utf8")); } catch {}
      if (isValidGithubNativeRootCauseCacheEntry(cached, body, cacheKey)) {
        return writeResult(outputPath, {
          status: "analyzed", baseSha, testTargetPath, failureCode,
          result: cached.result, failureEvidence, patchAuthorized: false, cacheHit: true
        });
      }
    }
  } catch { cachePath = ""; }
  const requestId = cacheKey;
  body.requestId = requestId;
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
    if (cachePath && cacheKey && payload?.ok === true &&
        payload?.baseSha === baseSha && payload?.testTargetPath === testTargetPath &&
        (payload?.sourceTargetPath ?? null) === (sourceTargetPath ?? null) && payload?.patchAuthorized === false) {
      try {
        writeFileSync(cachePath, JSON.stringify({
          schemaVersion: 1, cacheKey, baseSha, failureCode,
          failureClass: body.failureClass, testTargetPath, sourceTargetPath: body.sourceTargetPath || null,
          testSourceSha256: body.testSourceSha256,
          failureOutputSha256: sha256(body.failureOutput),
          result: payload
        }) + "\n");
      } catch {}
    }
    return writeResult(outputPath, {
      status: "analyzed", baseSha, testTargetPath, failureCode,
      result: payload, failureEvidence, patchAuthorized: false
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
