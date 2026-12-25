import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";

export const GITHUB_NATIVE_PYTHON_TEST_ROOTS = Object.freeze(["ai-singer", "engine", "scripts"]);

function checkedOutSha(cwd) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : (process.env.GITHUB_SHA || "");
}

function discoverPythonTestFiles(cwd) {
  const byRoot = {};
  for (const root of GITHUB_NATIVE_PYTHON_TEST_ROOTS) {
    const directory = resolve(cwd, root);
    let entries;
    try {
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      entries = readdirSync(directory, { withFileTypes: true });
    } catch { continue; }
    byRoot[root] = entries
      .filter(entry => entry.isFile() && /^test_[A-Za-z0-9_]+\.py$/.test(entry.name))
      .map(entry => root + "/" + entry.name)
      .sort();
  }
  return byRoot;
}


function pairedPythonSourcePath(testFile, cwd) {
  if (typeof testFile !== "string") return null;
  const stem = basename(testFile).replace(/^test_/, "").replace(/\.py$/, "");
  const directory = dirname(testFile);
  const candidates = [...new Set([
    directory + "/" + stem + ".py",
    directory + "/" + stem.replaceAll("_", "-") + ".py"
  ])];
  let repositoryRoot;
  try { repositoryRoot = realpathSync(cwd); } catch { return null; }
  for (const candidate of candidates) {
    try {
      const full = resolve(cwd, candidate);
      const info = lstatSync(full);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      const real = realpathSync(full);
      if (real.startsWith(repositoryRoot + "/")) return candidate;
    } catch {}
  }
  return null;
}

export function runGithubNativePythonTestSuites(baseSha, { cwd = process.cwd() } = {}) {
  const actualSha = checkedOutSha(cwd);
  if (actualSha && actualSha !== baseSha) throw new Error("checked_out_sha_mismatch");
  const discovered = discoverPythonTestFiles(cwd);
  const suites = [];
  for (const root of GITHUB_NATIVE_PYTHON_TEST_ROOTS) {
    const testFiles = discovered[root] || [];
    if (!testFiles.length) continue;
    const result = spawnSync("python3", [
      "-m", "unittest", "discover", "-s", root, "-p", "test_*.py", "-v"
    ], {
      cwd, encoding: "utf8", timeout: 4 * 60 * 1000, maxBuffer: 2 * 1024 * 1024,
      env: {
        PATH: process.env.PATH || "", CI: "true", NODE_ENV: "test",
        PYTHONPATH: resolve(cwd, root), PYTHONDONTWRITEBYTECODE: "1",
        PYTHONHASHSEED: "0", PYTHONNOUSERSITE: "1"
      }
    });
    const stdout = String(result.stdout || "");
    const stderr = String(result.stderr || result.error?.message || "");
    const output = stdout + "\n" + stderr;
    const timedOut = result.error?.code === "ETIMEDOUT";
    const totalMatch = output.match(/^Ran (\d+) tests? in /m);
    const total = totalMatch ? Number(totalMatch[1]) : 0;
    const summaryMatch = output.match(/^FAILED \(([^)]*)\)$/m);
    const failureCount = summaryMatch
      ? [...summaryMatch[1].matchAll(/(?:failures|errors)=(\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0)
      : 0;
    const passed = result.status === 0 && !result.error && total > 0;
    const failedTests = [...output.matchAll(/^(?:FAIL|ERROR): (.+?) \(([^)]+)\)$/gm)]
      .slice(0, 20).map(match => {
        const failedModule = match[2].includes("unittest.loader._FailedTest.")
          ? match[2].split("unittest.loader._FailedTest.")[1].split(".")[0]
          : match[2].split(".")[0];
        return {
          test_id: match[2],
          test_file: /^[A-Za-z_][A-Za-z0-9_]*$/.test(failedModule) ? root + "/" + failedModule + ".py" : null,
          outcome: match[0].startsWith("ERROR:") ? "error" : "failure"
        };
      });
    const failureClass = passed ? "none"
      : timedOut ? "timeout"
      : result.error ? "python_runtime_unavailable"
      : /ModuleNotFoundError|ImportError/.test(output) ? "module_import"
      : /SyntaxError|IndentationError|TabError/.test(output) ? "syntax"
      : /AssertionError/.test(output) ? "assertion"
      : /TypeError/.test(output) ? "type_error"
      : /FAILED \(/.test(output) ? "test_failure"
      : "python_test_runner_failed";
    const testsFailed = passed ? 0 : Math.max(1, failureCount);
    const testTotal = Math.max(total, testsFailed);
    const testsPassed = Math.max(0, testTotal - testsFailed);
    const sourceLocations = [...output.matchAll(/File ["']([^"']+\.py)["'], line (\d+)/g)]
      .map(match => ({ path: relative(cwd, resolve(cwd, match[1])).replaceAll("\\", "/"), line: Number(match[2]) }))
      .filter(item => /^(?:ai-singer|engine|scripts)\//.test(item.path) &&
        !/\/test_[^/]+\.py$/.test(item.path) && !testFiles.includes(item.path));
    const failureDetails = failedTests.map(item => ({
      test: item.test_id, test_file: item.test_file,
      ...(pairedPythonSourcePath(item.test_file, cwd) ? { source_file: pairedPythonSourcePath(item.test_file, cwd) } : {}),
      failureType: failureClass,
      diagnostic: sourceLocations.map(location => "location: '" + location.path + ":" + location.line + ":1'").join("\n")
    }));
    if (!passed && !failureDetails.length) failureDetails.push({
      test: root, test_file: null, failureType: failureClass,
      diagnostic: sourceLocations.map(location => "location: '" + location.path + ":" + location.line + ":1'").join("\n")
    });
    suites.push({
      root, test_file_count: testFiles.length, test_files: testFiles,
      passed, exit_code: result.status, timed_out: timedOut,
      runner_error: result.error && !timedOut ? String(result.error.code || "runner_error") : null,
      test_total: testTotal, tests_passed: testsPassed, tests_failed: testsFailed,
      failure_class: failureClass, failed_tests: failedTests, failure_details: failureDetails,
      failed_tests_truncated: Math.max(0, [...output.matchAll(/^(?:FAIL|ERROR): /gm)].length - failedTests.length),
      ...(passed ? {} : { stdout_tail: stdout.slice(-3000), stderr_tail: stderr.slice(-3000) })
    });
  }
  const testFiles = Object.values(discovered).flat().sort();
  return {
    passed: suites.every(suite => suite.passed),
    test_file_count: testFiles.length, test_files: testFiles, test_suites: suites,
    test_total: suites.reduce((sum, suite) => sum + suite.test_total, 0),
    tests_passed: suites.reduce((sum, suite) => sum + suite.tests_passed, 0),
    tests_failed: suites.reduce((sum, suite) => sum + suite.tests_failed, 0),
    failure_class: suites.find(suite => !suite.passed)?.failure_class || "none",
    failed_tests: suites.flatMap(suite => suite.failed_tests).slice(0, 20),
    failure_details: suites.flatMap(suite => suite.failure_details).slice(0, 20),
    roots_checked: suites.map(suite => suite.root),
    dependency_managed_suite: "ai-singer/tests (executed by ai-singer-test-suite.yml with pinned requirements)"
  };
}
