import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runner = readFileSync(
  new URL("./intelligence-github-native-root-cause-analysis-runner.mjs", import.meta.url),
  "utf8"
);

test("root-cause runner accepts only an exact reproduced failure on the current commit", () => {
  for (const contract of [
    "taskResult?.executed !== true",
    'taskResult?.status !== "completed"',
    "taskResult?.result?.success !== true",
    'verification?.status !== "test_failure_reproduced"',
    "evidence?.baseSha !== process.env.GITHUB_SHA?.toLowerCase()",
    "!Number.isSafeInteger(testCheck?.total)",
    "testCheck.total < 1",
    "!Number.isSafeInteger(testCheck?.failed)",
    "testCheck.failed < 1"
  ]) {
    assert.ok(runner.includes(contract), `missing reproduced-failure gate: ${contract}`);
  }
  assert.match(runner, /repository_tests_failed.*isolated_repair_tests_failed.*unclassified_test_failure/);
});

test("root-cause evidence paths reject traversal, symlinks, and realpath escapes", () => {
  assert.ok(runner.includes("!isAllowedInspectionPath(path)"));
  assert.ok(runner.includes("!SOURCE_EXTENSION.test(path)"));
  assert.ok(runner.includes('part === ".."'));
  assert.ok(runner.includes("lstatSync(absolute)"));
  assert.ok(runner.includes("stat.isSymbolicLink()"));
  assert.ok(runner.includes("realpathSync(absolute)"));
  assert.ok(runner.includes('realRel.startsWith(".." + "/")'));
});

test("truncated source evidence preserves original line numbering and full-source identity", () => {
  assert.ok(runner.includes("sourceSha256: sha256(source)"));
  assert.ok(runner.includes("const content = truncated ? source.slice(0, maxChars) : source;"));
  assert.ok(runner.includes("contentSha256: sha256(content)"));
  assert.doesNotMatch(runner, /const content = truncated \? source\.slice\(-maxChars\)/);
});

test("source candidate and dependency evidence stay within explicit bounds", () => {
  assert.ok(runner.includes("sourceCandidatePathsTruncated"));
  assert.ok(runner.includes("sourceCandidatePaths.length > 40"));
  assert.ok(runner.includes("new Set(sourceCandidatePaths).size !== sourceCandidatePaths.length"));
  assert.ok(runner.includes("files.length > 81"));
  assert.ok(runner.includes("maxPending: 160"));
  assert.ok(runner.includes("!dependencyGraph.complete"));
  assert.ok(runner.includes("hasUnresolvedDynamicPythonImports(source)"));
  assert.ok(runner.includes("hasUnresolvedDynamicJavaScriptImports(source)"));
});

test("root-cause Worker requests require verified failure output and an HTTPS configured endpoint", () => {
  assert.ok(runner.includes("!/^https:\\/\\//i.test(workerBase)"));
  assert.ok(runner.includes("token.length < 40"));
  assert.ok(runner.includes("testCheck.outputTruncated !== false"));
  assert.ok(runner.includes("github_pat_"));
  assert.ok(runner.includes("Bearer\\s+"));
  assert.ok(runner.includes(".slice(-5500)"));
  assert.ok(runner.includes('"/agent/v1/github-native/root-cause/analyze"'));
});

test("root-cause cache reuse is bound to the exact evidence identity", () => {
  assert.ok(runner.includes("isValidGithubNativeRootCauseCacheEntry(cached, body, cacheKey)"));
  assert.ok(runner.includes("testSourceSha256: body.testSourceSha256"));
  assert.ok(runner.includes("failureOutputSha256: sha256(body.failureOutput)"));
  assert.ok(runner.includes("const requestId = cacheKey"));
});

test("root-cause analysis never authorizes a patch and defers safely on failures", () => {
  assert.ok(runner.includes("patchAuthorized: false"));
  assert.ok(runner.includes('status: "deferred"'));
  assert.ok(runner.includes('"root_cause_analysis_script_failed"'));
  assert.ok(runner.includes("main().catch(() =>"));
});
