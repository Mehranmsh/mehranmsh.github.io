/**
 * Isolated executor for the GitHub-native test_authoring lane.
 * It can add one new allowlisted test file, never edit an existing file.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { validatePatchProposal, isAllowedTestAuthoringSource, isAllowedTestAuthoringTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { generateGithubNativeAIProposal, safeWorkerDiagnostic } from "./intelligence-github-native-ai-transport.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";
import { MAX_TEST_AUTHORING_SOURCE_BYTES, hasTestableExports } from "./intelligence-patch-generation-service.mjs";

const ROOT = "intelligence/github-native";
const QUEUE = join(ROOT, "queue");
const AWAITING = join(ROOT, "awaiting_merge");
const FAILED = join(ROOT, "failed");
const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const DOCKER = process.env.MEHRAN_REPAIR_DOCKER_BIN || "docker";
const TEST_AUTHORING_CORRECTION_VERSION = "failure-evidence-v4";

function run(command, args, { cwd, timeout = 120000, allowFailure = false } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.MEHRAN_ORCHESTRATOR_TOKEN;
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024, env });
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(String(result.error?.message || result.stderr || result.stdout || command + "_failed").slice(-1600));
  }
  return result;
}

function readQueuedTestMissions() {
  if (!existsSync(QUEUE)) return [];
  return readdirSync(QUEUE).sort().flatMap(name => {
    const path = join(QUEUE, name);
    try {
      const stat = lstatSync(path);
      if (!name.endsWith(".json") || !stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) return [];
      const mission = JSON.parse(readFileSync(path, "utf8"));
      return isBoundedTestAuthoringMission(mission) ? [{ name, path, mission }] : [];
    } catch { return []; }
  });
}

function testTargetPathForSource(sourcePath) {
  if (typeof sourcePath !== "string" || !/^(?:scripts|ai-singer|engine)\//.test(sourcePath)) return null;
  const directory = sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1);
  const filename = sourcePath.slice(sourcePath.lastIndexOf("/") + 1);
  if (filename.endsWith(".py")) return directory + "test_" + filename.replace(/-/g, "_");
  for (const extension of [".mjs", ".cjs", ".js"]) {
    if (filename.endsWith(extension)) return sourcePath.slice(0, -extension.length) + ".test" + extension;
  }
  return null;
}


export function buildIsolatedPythonTestCommand(targetPath) {
  if (typeof targetPath !== "string" ||
      !isAllowedTestAuthoringTarget(targetPath) ||
      !targetPath.endsWith(".py")) return null;
  const loader = [
    "import importlib.util, pathlib, sys, unittest",
    "sys.dont_write_bytecode = True",
    "path = str(pathlib.Path(sys.argv[1]).resolve())",
    "sys.path.insert(0, str(pathlib.Path(path).parent))",
    "spec = importlib.util.spec_from_file_location(\"mehran_test_module\", path)",
    "if spec is None or spec.loader is None: raise SystemExit(\"test_module_load_failed\")",
    "module = importlib.util.module_from_spec(spec)",
    "sys.modules[spec.name] = module",
    "spec.loader.exec_module(module)",
    "test_case_types = [value for value in vars(module).values() if isinstance(value, type) and issubclass(value, unittest.TestCase) and value is not unittest.TestCase]",
    "if not test_case_types: raise SystemExit(\"no_python_test_case_classes\")",
    "suite = unittest.defaultTestLoader.loadTestsFromModule(module)",
    "count = suite.countTestCases()",
    "print(\"PYTHON_TEST_TARGET_BYTES=\" + str(pathlib.Path(path).stat().st_size))",
    "print(\"PYTHON_TEST_CASE_CLASSES=\" + str(len(test_case_types)))",
    "print(\"PYTHON_TEST_DISCOVERED_CASES=\" + str(count))",
    "if count < 1: raise SystemExit(\"no_python_tests_discovered\")",
    "result = unittest.TextTestRunner(verbosity=2).run(suite)",
    "raise SystemExit(0 if result.wasSuccessful() else 1)"
  ].join("\n");
  return "python3 -c '" + loader + "' " + JSON.stringify(targetPath) +
    " >/tmp/python-test.log 2>&1; status=$?; cat /tmp/python-test.log; " +
    "if [ $status -eq 0 ] && grep -Eq 'Ran [1-9][0-9]* tests?' /tmp/python-test.log; then " +
    "printf 'TAP version 13\\n1..1\\nok 1 - Python unittest target\\n# tests 1\\n# suites 0\\n# pass 1\\n# fail 0\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n# duration_ms 0\\n'; " +
    "else printf 'TAP version 13\\n1..1\\nnot ok 1 - Python unittest target\\n# tests 1\\n# suites 0\\n# pass 0\\n# fail 1\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n# duration_ms 0\\n'; exit 1; fi";
}

export function buildDeterministicPythonStaticContractTest({ sourceContent, sourcePath, targetPath } = {}) {
  if (typeof sourceContent !== "string" || Buffer.byteLength(sourceContent, "utf8") > MAX_TEST_AUTHORING_SOURCE_BYTES ||
      !isAllowedTestAuthoringSource(sourcePath) || !isAllowedTestAuthoringTarget(targetPath) ||
      !targetPath.endsWith(".py") || testTargetPathForSource(sourcePath) !== targetPath) {
    return { ok: false, code: "deterministic_python_contract_input_invalid" };
  }
  const declarations = [...sourceContent.matchAll(/^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)]
    .map(match => match[1]).filter(name => !name.startsWith("_"));
  if (!declarations.length || declarations.length > 24 ||
      new Set(declarations).size !== declarations.length) {
    return { ok: false, code: "deterministic_python_contract_declarations_unsupported" };
  }
  const filename = sourcePath.slice(sourcePath.lastIndexOf("/") + 1);
  const targetName = targetPath.slice(targetPath.lastIndexOf("/") + 1)
    .slice("test_".length, -".py".length);
  const className = "Test" + targetName.split(/[-_]+/).filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1)).join("") + "StaticContract";
  const content = [
    "import ast",
    "import pathlib",
    "import unittest",
    "",
    "SOURCE_PATH = pathlib.Path(__file__).with_name(" + JSON.stringify(filename) + ")",
    "EXPECTED_PUBLIC_DECLARATIONS = " + JSON.stringify(declarations),
    "",
    "class " + className + "(unittest.TestCase):",
    "    def test_source_parses_as_python(self):",
    "        tree = ast.parse(SOURCE_PATH.read_text(encoding=\"utf-8\"))",
    "        self.assertIsInstance(tree, ast.Module)",
    "",
    "    def test_public_top_level_api_is_stable(self):",
    "        tree = ast.parse(SOURCE_PATH.read_text(encoding=\"utf-8\"))",
    "        declarations = [node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and not node.name.startswith(\"_\")]",
    "        self.assertEqual(declarations, EXPECTED_PUBLIC_DECLARATIONS)",
    "",
    "if __name__ == \"__main__\":",
    "    unittest.main()",
    ""
  ].join("\n");
  const lines = content.slice(0, -1).split("\n");
  const summary = "Add deterministic AST-based static contract tests for " + sourcePath + " without Workers AI.";
  const diff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map(line => "+" + line),
    ""
  ].join("\n");
  return { ok: true, summary, content, diff, publicDeclarations: declarations };
}



export function buildDeterministicJavaScriptStaticSourceContractTest({ sourceContent, sourcePath, targetPath } = {}) {
  if (typeof sourceContent !== "string" || Buffer.byteLength(sourceContent, "utf8") > MAX_TEST_AUTHORING_SOURCE_BYTES ||
      !isAllowedTestAuthoringSource(sourcePath) || !isAllowedTestAuthoringTarget(targetPath) ||
      !sourcePath.endsWith(".mjs") || !targetPath.endsWith(".test.mjs") ||
      testTargetPathForSource(sourcePath) !== targetPath) {
    return { ok: false, code: "deterministic_javascript_contract_input_invalid" };
  }
  if (!sourceContent.trim()) return { ok: false, code: "deterministic_javascript_contract_source_empty" };
  if (hasTestableExports(sourceContent)) {
    return { ok: false, code: "deterministic_javascript_contract_exports_not_supported" };
  }
  const filename = sourcePath.slice(sourcePath.lastIndexOf("/") + 1);
  const content = [
    'import assert from "node:assert/strict";',
    'import { spawnSync } from "node:child_process";',
    'import { readFileSync, statSync } from "node:fs";',
    'import { dirname, join } from "node:path";',
    'import { fileURLToPath } from "node:url";',
    'import test from "node:test";',
    "",
    "const SOURCE_PATH = join(dirname(fileURLToPath(import.meta.url)), " + JSON.stringify(filename) + ");",
    "",
    'test("source remains a non-empty, non-exporting JavaScript module", () => {',
    "  const stat = statSync(SOURCE_PATH);",
    "  assert.equal(stat.isFile(), true);",
    "  assert.ok(stat.size > 0);",
    '  const source = readFileSync(SOURCE_PATH, "utf8");',
    "  assert.ok(source.trim().length > 0);",
    '  const hasExports = source.split("\\n").some(line => {',
    "    const trimmed = line.trimStart();",
    '    return trimmed.startsWith("export ") || trimmed.startsWith("export{") || trimmed.startsWith("export*");',
    "  });",
    "  assert.equal(hasExports, false);",
    "});",
    "",
    'test("source passes Node syntax validation without executing module code", () => {',
    '  const result = spawnSync(process.execPath, ["--check", SOURCE_PATH], { encoding: "utf8", timeout: 5000 });',
    '  assert.equal(result.error, undefined, result.error?.message || "node syntax checker failed to start");',
    '  assert.equal(result.status, 0, String(result.stderr || result.stdout || "").slice(-2000));',
    "});",
    ""
  ].join("\n");
  const lines = content.slice(0, -1).split("\n");
  const summary = "Add deterministic static-source contract tests for non-exporting JavaScript module " + sourcePath + " without Workers AI.";
  const diff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map(line => "+" + line),
    ""
  ].join("\n");
  return { ok: true, summary, content, diff };
}

export function validatePythonTestContent(content) {
  if (typeof content !== "string" || !content.trim() ||
      Buffer.byteLength(content, "utf8") > 128 * 1024) return false;
  const validator = "import ast,sys; tree=ast.parse(sys.stdin.read()); cases=[n for n in tree.body if isinstance(n,ast.ClassDef) and any((isinstance(b,ast.Name) and b.id=='TestCase') or (isinstance(b,ast.Attribute) and b.attr=='TestCase') for b in n.bases)]; assert any(any(isinstance(m,(ast.FunctionDef,ast.AsyncFunctionDef)) and m.name.startswith('test') for m in c.body) for c in cases)";
  const result = spawnSync("python3", ["-c", validator], {
    input: content, encoding: "utf8", timeout: 5000, maxBuffer: 256 * 1024
  });
  return !result.error && result.status === 0;
}

export async function generateTestAuthoringArtifact({
  baseSha, objective, targetPath, sourcePath, sourceContent, attempt = 0,
  authoringMode = "workers_ai_test_authoring", requiresAI = true,
  generateAIProposal = generateGithubNativeAIProposal
} = {}) {
  const isPython = typeof targetPath === "string" && targetPath.endsWith(".py");
  const isDeterministicJavaScript = authoringMode === "deterministic_no_ai_static_source_contract";
  const deterministic = isPython
    ? buildDeterministicPythonStaticContractTest({ sourceContent, sourcePath, targetPath })
    : isDeterministicJavaScript
      ? buildDeterministicJavaScriptStaticSourceContractTest({ sourceContent, sourcePath, targetPath })
      : null;

  if (isDeterministicJavaScript && requiresAI !== false) {
    throw new Error("deterministic_javascript_contract_requires_ai_disabled");
  }
  if (authoringMode === "deterministic_no_ai_static_contract" && requiresAI !== false) {
    throw new Error("deterministic_python_contract_requires_ai_disabled");
  }
  if (isDeterministicJavaScript && !deterministic?.ok) {
    throw new Error(deterministic?.code || "deterministic_javascript_contract_unavailable");
  }
  if (authoringMode === "deterministic_no_ai_static_contract" && !deterministic?.ok) {
    throw new Error(deterministic?.code || "deterministic_python_contract_unavailable");
  }

  // Prefer deterministic static contracts when explicitly routed. The JS lane
  // never imports or executes the source module; it checks file identity and
  // asks Node to parse the exact source with --check.
  if (deterministic?.ok) {
    const applied = applyValidatedNewTestFilePatch({
      baseSha, expectedBaseSha: baseSha, targetPath,
      summary: deterministic.summary, diff: deterministic.diff
    });
    if (!applied.ok) throw new Error("deterministic_test_patch_rejected:" + applied.code);
    const deterministicAuthoringMode = isDeterministicJavaScript
      ? "deterministic_no_ai_static_source_contract"
      : "deterministic_no_ai_static_contract";
    return {
      ok: true, aiRequired: false,
      generated: {
        artifact: { summary: deterministic.summary, diff: deterministic.diff },
        executionMode: "deterministic_no_ai",
        authoringMode: deterministicAuthoringMode
      },
      applied
    };
  }

  if (requiresAI !== true) {
    throw new Error("deterministic_test_authoring_contract_unavailable");
  }
  const nodeAssertionContract = [
    "Node.js tests must use the built-in node:test and node:assert/strict APIs.",
    "Do not use Chai, Jest, Mocha, expect, or assert.notOk; assert.notOk is not part of node:assert/strict.",
    "For negative assertions use assert.ok(!condition) or assert.equal(condition, false)."
  ].join(" ");
  const baseObjective = String(objective || "").trim();
  const alreadyHasNodeAssertionContract = /node:assert\/strict/i.test(baseObjective) &&
    /assert\.notOk/i.test(baseObjective) && /assert\.ok\(!condition\)/i.test(baseObjective);
  const maxBaseObjectiveLength = Math.max(12, 800 - nodeAssertionContract.length - 1);
  const generationObjective = isPython
    ? baseObjective.slice(0, 800)
    : alreadyHasNodeAssertionContract
      ? baseObjective.slice(0, 800)
      : [baseObjective.slice(0, maxBaseObjectiveLength), nodeAssertionContract].filter(Boolean).join(" ");
  const result = await generateAIProposal({
    baseSha, objective: generationObjective, targetPaths: [targetPath], attempt, lane: "test_authoring"
  });
  if (!result.ok) {
    if (isPython && result.code === "intelligence_ai_operation_not_complex") {
      throw new Error(deterministic?.code || "deterministic_python_contract_unavailable");
    }
    return { ok: false, result };
  }

  const applied = applyValidatedNewTestFilePatch({
    baseSha, expectedBaseSha: baseSha, targetPath,
    summary: result.artifact?.summary, diff: result.artifact?.diff
  });
  if (!applied.ok) throw new Error("new_test_patch_rejected:" + applied.code);
  if (isPython && !validatePythonTestContent(applied.content)) {
    throw new Error("generated_python_test_contract_invalid");
  }
  return {
    ok: true, aiRequired: true,
    generated: { ...result, executionMode: "workers_ai", authoringMode: "workers_ai_test_authoring" },
    applied
  };
}

function safeFailureText(value) {
  return String(value || "")
    .replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
    .replace(/(authorization\s*:\s*bearer\s+)[^\s]+/gi, "$1[redacted]")
    .replace(/(token|secret|password)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[redacted]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .slice(-2000);
}


export function buildSafeIsolatedTestFailureEvidence(test = {}, evidence = {}) {
  const allowedFailureClasses = new Set([
    "module_resolution", "syntax", "assertion", "type_error", "reference_error", "test_framework_import_missing", "timeout",
    "test_failure_unclassified", "tap_summary_missing_or_invalid",
    "test_output_unverified", "runner_exit_nonzero", "none"
  ]);
  const failedTests = Array.isArray(evidence.failedTests)
    ? evidence.failedTests.slice(0, 8).filter(name =>
        typeof name === "string" && name.length > 0 &&
        !/(?:secret|token|credential|wallet|authorization|bearer)/i.test(name)
      ).map(name => name.slice(0, 180))
    : [];
  return {
    exitCode: Number.isInteger(test.status) ? test.status : 1,
    spawnError: test.error?.code || null,
    valid: evidence.valid === true,
    passed: evidence.passed === true,
    summary: evidence.summary || null,
    failureClass: allowedFailureClasses.has(evidence.failureClass) ? evidence.failureClass : "test_failure_unclassified",
    failedTests,
    stderrTail: safeFailureText(test.stderr || test.error?.message),
    stdoutTail: safeFailureText(test.stdout)
  };
}

/** Carry bounded, redacted Docker output across the test-summary boundary for one correction attempt. */
export function attachSafeIsolatedTestOutput(evidence = {}, test = {}) {
  const safe = buildSafeIsolatedTestFailureEvidence(test, evidence);
  return { ...evidence, stderrTail: safe.stderrTail, stdoutTail: safe.stdoutTail };
}

/** Recover only the structured, already-redacted isolated-test evidence from a known failure prefix. */
export function extractSafeIsolatedTestFailureEvidence(error) {
  const message = String(error?.message || error || "");
  const prefix = "isolated_new_test_not_verified_pass:";
  if (!message.startsWith(prefix)) return null;
  try {
    const value = JSON.parse(message.slice(prefix.length));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const allowed = new Set([
      "module_resolution", "syntax", "assertion", "type_error", "reference_error", "test_framework_import_missing", "timeout",
      "test_failure_unclassified", "tap_summary_missing_or_invalid",
      "test_output_unverified", "runner_exit_nonzero", "none"
    ]);
    return {
      exitCode: Number.isInteger(value.exitCode) ? value.exitCode : 1,
      spawnError: typeof value.spawnError === "string" ? safeFailureText(value.spawnError).slice(0, 120) : null,
      valid: value.valid === true,
      passed: value.passed === true,
      summary: value.summary && typeof value.summary === "object" ? {
        total: Number.isSafeInteger(value.summary.total) ? value.summary.total : 0,
        passed: Number.isSafeInteger(value.summary.passed) ? value.summary.passed : 0,
        failed: Number.isSafeInteger(value.summary.failed) ? value.summary.failed : 0
      } : null,
      failureClass: allowed.has(value.failureClass) ? value.failureClass : "test_failure_unclassified",
      failedTests: Array.isArray(value.failedTests) ? value.failedTests.slice(0, 8)
        .filter(name => typeof name === "string" && !/(?:secret|token|credential|wallet|authorization|bearer)/i.test(name))
        .map(name => safeFailureText(name).slice(0, 180)) : [],
      stderrTail: safeFailureText(value.stderrTail),
      stdoutTail: safeFailureText(value.stdoutTail)
    };
  } catch { return null; }
}

export function canAttemptSyntaxCorrection({ evidence = {}, correctionUsed = false } = {}) {
  return evidence?.failureClass === "syntax" && correctionUsed !== true;
}

export function buildNodeTestImportRecoveryObjective(objective) {
  const safeObjective = safeFailureText(objective).trim().slice(0, 180);
  return [
    safeObjective,
    "The previous generated test was rejected because its Node.js test imports were missing or invalid.",
    "Return one complete, syntactically valid .mjs test file. Declare each import exactly once at the top.",
    'Use `import test from "node:test";` and, when assertions are used, `import assert from "node:assert/strict";`.',
    "Do not redeclare imported identifiers, use unsupported test frameworks, or import a source module that has no exports.",
    "For a non-exporting CLI/source-contract target, read the source as text and assert its observable contracts; do not import or execute private functions.",
    "Preserve meaningful assertions and all scope restrictions. Edit only the new test file."
  ].join(" ");
}

export function buildSyntaxCorrectionObjective(objective, evidence = {}) {
  // Bound untrusted context first so mandatory syntax and safety instructions
  // cannot be truncated by a long mission objective or verifier output.
  const safeObjective = safeFailureText(objective).trim().slice(0, 180);
  const stderr = safeFailureText(evidence.stderrTail || "").slice(-180);
  const syntaxMessage = stderr.match(/SyntaxError:\s*([^\r\n]+)/i)?.[1] ||
    "Node.js rejected the generated test syntax";
  const lineNumber = stderr.match(/\.mjs:(\d+)\b/)?.[1];
  const instructions = [
    "One bounded syntax-correction attempt only.",
    "The previous generated test failed Node.js syntax validation" +
      (lineNumber ? " near generated test line " + lineNumber : "") + ": " + syntaxMessage.slice(0, 100) + ".",
    "Return a complete syntactically valid Node.js test file.",
    "Do not copy source statements into regular-expression literals; represent source snippets as escaped strings and use RegExp only when correctly delimited.",
    "Preserve the original test objective and all test-authoring restrictions.",
    "Edit only the newly generated test file; never modify source files or weaken, remove, or skip meaningful assertions."
  ].join(" ");
  const objectiveContext = safeObjective.slice(0, 120);
  const evidencePrefix = stderr ? "Redacted verifier tail: " : "";
  const fixedContext = [objectiveContext, instructions].filter(Boolean).join(" ");
  const evidenceBudget = Math.max(0, 780 - fixedContext.length -
    (evidencePrefix ? 1 + evidencePrefix.length : 0));
  const evidenceContext = stderr.slice(-evidenceBudget);
  return [objectiveContext, instructions, evidenceContext ? evidencePrefix + evidenceContext : ""]
    .filter(Boolean).join(" ");
}

function extractAssertionFailureDetails(value) {
  const output = safeFailureText(value).replace(/\r\n/g, "\n");
  const blocks = [...output.matchAll(/(?:^|\n)(not ok \d+ - [^\n]+)([\s\S]*?)(?=\n(?:# Subtest:|not ok \d+ -|1\.\.\d+|# tests \d+)|$)/g)]
    .slice(0, 2);
  const details = blocks.map(([, heading, body]) => {
    const failureType = body.match(/^\s*failureType:\s*['"]?([^'"\n]+)['"]?/m)?.[1];
    const error = body.match(/^\s*error:\s*(['"])(.*?)\1\s*$/m)?.[2] ||
      body.match(/^\s*error:\s*(.+)$/m)?.[1];
    return [heading, failureType, error].filter(Boolean).join(" — ").slice(0, 150);
  });
  return details.join(" | ").slice(0, 260);
}

export function buildAssertionCorrectionObjective(objective, evidence = {}) {
  // Preserve the actual failing assertions and derive execution semantics from this source.
  const safeObjective = safeFailureText(objective).trim().slice(0, 120);
  const failureDetails = extractAssertionFailureDetails(evidence.stderrTail || evidence.stdoutTail || "");
  const source = safeFailureText(evidence.sourceContent || "").slice(0, 12000);
  const cliReportsExitStatus = /\bprocess\.exitCode\s*=|\bprocess\.stderr\.write\s*\(/.test(source);
  const instructions = [
    "One bounded assertion correction. Inspect the source and exact failures; edit only the new test file, never source.",
    "Derive expected behavior from the supplied source; do not invent APIs, helpers, or fixtures.",
    cliReportsExitStatus
      ? "This CLI reports errors via stderr/process.exitCode; test a child process and assert exit status and stderr."
      : "Choose invocation from source; do not assume errors throw.",
    "Use await/assert.rejects for async and assert.throws only for sync.",
    "Use only Node's node:assert/strict API; never Chai/Jest/Mocha/expect/assert.notOk.",
    "For negative checks use assert.ok(!condition) or assert.equal(condition, false).",
    "Keep meaningful assertions; never weaken, delete, skip, or smoke-test them. If source is defective, keep the failing assertion; return a complete Node test file."
  ].join(" ");
  const prefix = [
    failureDetails ? "Observed failures: " + failureDetails : "",
    safeObjective ? "Objective: " + safeObjective : ""
  ].filter(Boolean).join(" ");
  return instructions + (prefix ? " " + prefix.slice(0, Math.max(0, 780 - instructions.length - 1)) : "");
}

export function shouldAttemptTestAuthoringCorrection(evidence = {}) {
  if (evidence.failureClass === "assertion") return true;
  const output = String(evidence.stderrTail || "") + "\n" + String(evidence.stdoutTail || "");
  // A generated test may use a Chai-only assertion despite importing node:assert/strict.
  // Correct only this exact, known API mismatch; unrelated TypeErrors remain manual.
  if (evidence.failureClass === "type_error" &&
      /assert\.notOk\s+is not a function/i.test(output)) return true;
  // This known runtime error came from the generated "valid response" fixture
  // declaring a body length above the helper's configured bound. Permit one
  // test-only correction; all other unclassified runtime failures stay manual.
  return evidence.failureClass === "test_failure_unclassified" &&
    /Response exceeded the configured byte limit\./.test(output);
}

/** A correction is a separate one-shot budget from cross-SHA generation retries. */
export function canAttemptBoundedTestCorrection({
  mission = {}, evidence = {}, correctionUsed = false,
  correctionVersion = TEST_AUTHORING_CORRECTION_VERSION
} = {}) {
  const hasTypedCorrectionBudget = typeof mission.ai_syntax_correction_used === "boolean" ||
    typeof mission.ai_assertion_correction_used === "boolean";
  const alreadyUsedForCurrentVersion = mission.ai_assertion_correction_used === true ||
    (!hasTypedCorrectionBudget && mission.ai_correction_used === true &&
      mission.ai_correction_version === correctionVersion);
  return correctionUsed !== true && !alreadyUsedForCurrentVersion &&
    shouldAttemptTestAuthoringCorrection(evidence);
}

export function isBoundedTestAuthoringMission(mission) {
  const targetPath = mission?.scope?.test_target_path;
  const sourcePath = mission?.scope?.source_target_path;
  const aiAssisted = mission?.ai_required === true &&
    !["deterministic_no_ai_static_contract", "deterministic_no_ai_static_source_contract"].includes(mission?.authoring_mode);
  const deterministicPython = mission?.ai_required === false &&
    mission?.authoring_mode === "deterministic_no_ai_static_contract" &&
    mission?.scope?.deterministic_python_static_contract === true &&
    typeof sourcePath === "string" && sourcePath.endsWith(".py") &&
    typeof targetPath === "string" && targetPath.endsWith(".py");
  const deterministicJavaScript = mission?.ai_required === false &&
    mission?.authoring_mode === "deterministic_no_ai_static_source_contract" &&
    mission?.scope?.deterministic_static_source_contract === true &&
    mission?.scope?.source_has_exports === false &&
    typeof sourcePath === "string" && sourcePath.endsWith(".mjs") &&
    typeof targetPath === "string" && targetPath.endsWith(".test.mjs");
  return Boolean(mission && mission.status === "queued" && mission.mode === "bounded_test_authoring" &&
    (aiAssisted || deterministicPython || deterministicJavaScript) &&
    mission.scope?.lane === "test_authoring" &&
    Array.isArray(mission.scope?.allowed_actions) && mission.scope.allowed_actions.includes("propose_code_patch") &&
    isAllowedTestAuthoringTarget(targetPath) && testTargetPathForSource(sourcePath) === targetPath &&
    isAllowedTestAuthoringSource(sourcePath));
}

/** Repair one omitted '+' marker only when the complete diff proves a pure new-file addition. */
export function canonicalizeSingleUnprefixedTestAddition(diff, targetPath) {
  if (typeof diff !== "string" || diff.includes("\r") || diff.includes("\u0000")) return { ok: false, code: "patch_encoding_invalid" };
  // Provider output may omit only the terminal newline; canonicalize it before strict re-validation.
  const lines = (diff.endsWith("\n") ? diff.slice(0, -1) : diff).split("\n");
  if (lines.length < 4 || lines[0] !== "--- a/" + targetPath || lines[1] !== "+++ b/" + targetPath) {
    return { ok: false, code: "patch_path_mismatch" };
  }
  const hunk = /^@@ -0,0 \+1,(\d+) @@$/.exec(lines[2]);
  if (!hunk || Number(hunk[1]) < 1 || Number(hunk[1]) > 100 || lines.length !== 3 + Number(hunk[1])) {
    return { ok: false, code: "new_file_hunk_must_add_only" };
  }
  let missingMarkerCount = 0;
  const payload = lines.slice(3).map(line => {
    if (line.startsWith("+") && !line.startsWith("+++")) return line;
    if (line.startsWith("-") || line.startsWith(" ") || line.startsWith("\\") ||
        /^(?:diff --git |index |GIT binary patch|Binary files |rename |copy |(?:old|new) mode |deleted file mode |new file mode |similarity index |\\ No newline)/.test(line) ||
        !line.trim()) return line;
    missingMarkerCount++;
    return "+" + line;
  });
  if (missingMarkerCount !== 1) return { ok: false, code: "contains_non_addition" };
  return { ok: true, diff: [lines[0], lines[1], lines[2], ...payload, ""].join("\n"), canonicalizedLines: 1 };
}

/** Accept only a pure add-file unified diff with no context or deletion lines. */
export function applyValidatedNewTestFilePatch({ baseSha, expectedBaseSha, targetPath, summary, diff } = {}) {
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) || baseSha !== expectedBaseSha) {
    return { ok: false, code: "stale_base_sha" };
  }
  if (!isAllowedTestAuthoringTarget(targetPath)) return { ok: false, code: "test_target_not_allowlisted" };
  if (typeof diff !== "string" || Buffer.byteLength(diff, "utf8") > 16384) return { ok: false, code: "patch_size_invalid" };
  if (diff.includes("\r") || diff.includes("\u0000")) return { ok: false, code: "patch_encoding_invalid" };
  // Artifact transport may omit only the final newline. Restore that delimiter
  // before strict validation; all path, hunk, count, and add-only checks remain.
  let candidateDiff = diff.endsWith("\n") ? diff : diff + "\n";
  let checked = validatePatchProposal({ baseSha, targetPaths: [targetPath], summary, diff: candidateDiff });
  let canonicalizedLines = 0;
  if (!checked.ok && ["contains_non_addition", "invalid_hunk_line"].includes(checked.code)) {
    const normalized = canonicalizeSingleUnprefixedTestAddition(candidateDiff, targetPath);
    if (!normalized.ok) return checked;
    candidateDiff = normalized.diff;
    canonicalizedLines = normalized.canonicalizedLines;
    checked = validatePatchProposal({ baseSha, targetPaths: [targetPath], summary, diff: candidateDiff });
  }
  if (!checked.ok) return checked;
  const lines = candidateDiff.slice(0, -1).split("\n");
  const header = /^@@ -0,0 \+1,(\d+) @@$/.exec(lines[2]);
  if (!header || Number(header[1]) < 1 || Number(header[1]) > 100 || Buffer.byteLength(candidateDiff, "utf8") > 16384 || lines.length !== 3 + Number(header[1])) {
    return { ok: false, code: "new_file_hunk_must_add_only" };
  }
  const contentLines = [];
  for (const line of lines.slice(3)) {
    if (!line.startsWith("+") || line.startsWith("+++")) return { ok: false, code: "new_file_must_contain_additions_only" };
    contentLines.push(line.slice(1));
  }
  const content = contentLines.join("\n") + "\n";
  if (!content.trim() || Buffer.byteLength(content, "utf8") > 128 * 1024) return { ok: false, code: "new_test_content_invalid" };
  return { ok: true, content, targetPath, baseSha, additions: checked.additions, deletions: 0, canonicalizedLines };
}

export function validateNewTestTarget(root, targetPath) {
  if (!isAllowedTestAuthoringTarget(targetPath)) return { ok: false, code: "test_target_not_allowlisted" };
  const rootReal = realpathSync(root);
  const absolute = join(rootReal, targetPath);
  if (existsSync(absolute)) return { ok: false, code: "test_target_already_exists" };
  let parent = dirname(absolute);
  while (parent !== rootReal && parent.startsWith(rootReal + sep)) {
    if (existsSync(parent)) {
      const stat = lstatSync(parent);
      const real = realpathSync(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink() || !real.startsWith(rootReal + sep)) {
        return { ok: false, code: "test_target_parent_not_safe" };
      }
    }
    parent = dirname(parent);
  }
  return { ok: true, absolute };
}

export function normalizeNodeTestImports(source) {
  let content = String(source ?? "");
  const original = content;
  const addedImports = [];
  let correctedAssertImport = false;

  content = content.replace(
    /import\s*\{\s*assert\s*\}\s*from\s*(["'])node:assert\/strict\1\s*;?/g,
    () => {
      correctedAssertImport = true;
      return 'import assert from "node:assert/strict";';
    }
  );

  const nodeTestApis = ["test", "describe", "it", "before", "after", "beforeEach", "afterEach"];
  const importedNodeTestNames = new Set();
  for (const match of content.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']node:test["']\s*;?/g)) {
    for (const item of match[1].split(",")) {
      const parts = item.trim().split(/\s+as\s+/);
      if (parts[0]) importedNodeTestNames.add((parts[1] || parts[0]).trim());
    }
  }
  for (const match of content.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s*["']node:test["']\s*;?/g)) {
    importedNodeTestNames.add(match[1]);
  }

  const usedNodeTestApis = nodeTestApis.filter(name =>
    new RegExp("\\b" + name + "(?:\\.(?:only|skip|todo|each))?\s*\\(").test(content)
  );
  const missingNodeTestApis = usedNodeTestApis.filter(name => {
    if (importedNodeTestNames.has(name)) return false;
    const localBinding = new RegExp(
      "(?:\\bfunction\s+|\\bclass\s+|\\b(?:const|let|var)\s+|\\bimport\s+)" + name + "\\b"
    );
    return !localBinding.test(content);
  });
  if (missingNodeTestApis.length) {
    addedImports.push('import { ' + [...new Set(missingNodeTestApis)].join(", ") + ' } from "node:test";');
  }

  const usesAssert = /\bassert\s*(?:\(|\.)/.test(content);
  const namespaceAssert = /import\s+\*\s+as\s+assert\s+from\s*["']node:assert(?:\/strict)?["']/.test(content);
  if (usesAssert && namespaceAssert && /\bassert\s*\(/.test(content)) {
    content = content.replace(
      /import\s+\*\s+as\s+assert\s+from\s*(["'])node:assert(?:\/strict)?\1\s*;?/,
      'import assert from "node:assert/strict";'
    );
    correctedAssertImport = true;
  }
  const hasCallableAssertImport =
    /import\s+assert\s+from\s*["']node:assert(?:\/strict)?["']/.test(content) ||
    /import\s*\{\s*strict\s+as\s+assert\s*\}\s*from\s*["']node:assert["']/.test(content);
  if (usesAssert && !hasCallableAssertImport && !namespaceAssert) {
    addedImports.push('import assert from "node:assert/strict";');
  }

  if (addedImports.length) {
    const insertion = content.startsWith("#!") ? Math.max(0, content.indexOf("\n") + 1) : 0;
    content = content.slice(0, insertion) + addedImports.join("\n") + "\n" + content.slice(insertion);
  }
  return { content, changed: content !== original, addedImports, correctedAssertImport };
}

function moveMission(entry, status, outcome) {
  const directory = status === "awaiting_merge" ? AWAITING : FAILED;
  mkdirSync(directory, { recursive: true });
  writeFileSync(entry.path, JSON.stringify({ ...entry.mission, status, outcome }, null, 2) + "\n");
  const destination = join(directory, entry.name);
  if (entry.path !== destination) renameSync(entry.path, destination);
}

export async function executeNextGithubNativeTestAuthoring({ baseSha, runId = "" } = {}) {
  const candidates = readQueuedTestMissions();
  if (!candidates.length) return { success: true, skipped: true, reason: "no_test_authoring_mission" };
  const matching = candidates.filter(entry => entry.mission.base_sha === baseSha);
  // Never claim or fail an immutable mission from a different checkout.
  // Stale records remain durable history; only an exact-base mission executes.
  if (!matching.length) {
    return { success: true, skipped: true, reason: "no_current_base_test_authoring_mission",
      stale_queued_missions: candidates.length };
  }
  const entry = matching[0];
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  let workspace = "";
  let tempRoot = "";
  let providerDiagnostic = null;
  try {
    if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) throw new Error("invalid_checked_out_base_sha");
    if (mission.base_sha !== baseSha) throw new Error("stale_mission_base_sha");
    const targetPath = mission.scope.test_target_path;
    const sourcePath = mission.scope.source_target_path;
    const checkoutRoot = realpathSync(process.cwd());
    const sourceAbsolute = join(checkoutRoot, sourcePath);
    const sourceStat = lstatSync(sourceAbsolute);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() ||
        !realpathSync(sourceAbsolute).startsWith(checkoutRoot + sep)) throw new Error("source_target_must_be_regular_file");
    const sourceContent = readFileSync(sourceAbsolute, "utf8");
    if (Buffer.byteLength(sourceContent, "utf8") > MAX_TEST_AUTHORING_SOURCE_BYTES) throw new Error("source_target_exceeds_test_authoring_limit");
    const targetCheck = validateNewTestTarget(process.cwd(), targetPath);
    if (!targetCheck.ok) throw new Error(targetCheck.code);

    let generationAttempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
    const hasTypedCorrectionBudget = typeof mission.ai_syntax_correction_used === "boolean" ||
      typeof mission.ai_assertion_correction_used === "boolean";
    let syntaxCorrectionUsed = mission.ai_syntax_correction_used === true ||
      (!hasTypedCorrectionBudget && mission.ai_correction_used === true &&
        mission.ai_correction_version === TEST_AUTHORING_CORRECTION_VERSION);
    let assertionCorrectionUsed = mission.ai_assertion_correction_used === true ||
      (!hasTypedCorrectionBudget && mission.ai_correction_used === true &&
        mission.ai_correction_version === TEST_AUTHORING_CORRECTION_VERSION);
    const generateTest = async (objective, attempt) => {
      const outcome = await generateTestAuthoringArtifact({
        baseSha, objective, targetPath, sourcePath, sourceContent, attempt,
        authoringMode: mission.authoring_mode || "workers_ai_test_authoring",
        requiresAI: mission.ai_required === true
      });
      if (!outcome.ok) {
        providerDiagnostic = safeWorkerDiagnostic(outcome.result?.diagnostic);
        const error = new Error(outcome.result?.code || "test_authoring_generation_failed");
        error.code = outcome.result?.code || "test_authoring_generation_failed";
        error.deferred = outcome.result?.deferred === true;
        error.advanceRequestId = outcome.result?.advanceRequestId === true;
        error.diagnostic = providerDiagnostic;
        throw error;
      }
      if (outcome.aiRequired === false) {
        mission.ai_required = false;
        mission.ai_quota_consumed = false;
        mission.authoring_mode = outcome.generated.authoringMode ||
          "deterministic_no_ai_static_contract";
      }
      return { generated: outcome.generated, applied: outcome.applied };
    };

    const initialObjective = mission.ai_node_test_import_recovery_used === true
      ? buildNodeTestImportRecoveryObjective(mission.objective)
      : mission.objective;
    let { generated, applied } = await generateTest(initialObjective, generationAttempt);
    tempRoot = mkdtempSync(join(tmpdir(), "mehran-test-authoring-"));
    workspace = join(tempRoot, "repo");
    run("git", ["worktree", "add", "--detach", workspace, baseSha]);
    const workspaceRoot = realpathSync(workspace);
    const workSource = join(workspaceRoot, sourcePath);
    const workSourceStat = lstatSync(workSource);
    if (!workSourceStat.isFile() || workSourceStat.isSymbolicLink() ||
        !realpathSync(workSource).startsWith(workspaceRoot + sep) ||
        readFileSync(workSource, "utf8") !== sourceContent) throw new Error("immutable_source_snapshot_mismatch");
    const workTarget = validateNewTestTarget(workspace, targetPath);
    if (!workTarget.ok) throw new Error("worktree_" + workTarget.code);
    mkdirSync(dirname(workTarget.absolute), { recursive: true });

    const isPythonTest = targetPath.endsWith(".py");
    const testCommand = isPythonTest
      ? buildIsolatedPythonTestCommand(targetPath)
      : "node --check worker.js && node --check " + targetPath + " && node --test --test-reporter=tap " + targetPath;
    if (typeof testCommand !== "string" || !testCommand) throw new Error("python_test_command_invalid");

    const dockerArgs = [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=/workspace",
      "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
      "--cpus", "1", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=64m",
      "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
      "--workdir", "/workspace", IMAGE, "sh", "-c", testCommand
    ];
    const writeAndVerify = (patch, writeFlag) => {
      const normalized = isPythonTest
        ? { content: patch.content, addedImports: [], correctedAssertImport: false }
        : normalizeNodeTestImports(patch.content);
      const lineCount = normalized.content.endsWith("\n")
        ? normalized.content.split("\n").length - 1
        : normalized.content.split("\n").length;
      if (lineCount > 102) throw new Error("normalized_test_file_exceeds_line_limit");
      writeFileSync(workTarget.absolute, normalized.content, { encoding: "utf8", flag: writeFlag });
      const test = run(DOCKER, dockerArgs, { timeout: 240000, allowFailure: true });
      const evidence = summarizeIntelligenceTestOutput({
        stdout: String(test.stdout || ""), stderr: String(test.stderr || test.error?.message || ""),
        exitCode: Number.isInteger(test.status) ? test.status : 1
      });
      // The summary parser intentionally returns metadata only. Reattach a bounded,
      // redacted copy of the actual runner output so correction sees the root cause.
      return { normalized, test, evidence: attachSafeIsolatedTestOutput(evidence, test) };
    };

    let verified = writeAndVerify(applied, "wx");
    let normalizedTest = verified.normalized;
    let test = verified.test;
    let evidence = verified.evidence;

    // Syntax errors are defects in the model-authored file, not repository failures.
    // Permit exactly one quota-gated correction on the same immutable base, then re-run
    // the same network-isolated verifier. Assertions/runtime failures are never retried.
    if (generated.executionMode !== "deterministic_no_ai" &&
        (!evidence.valid || !evidence.passed || !evidence.summary?.total) &&
        canAttemptSyntaxCorrection({ evidence, correctionUsed: syntaxCorrectionUsed })) {
      syntaxCorrectionUsed = true;
      mission.ai_syntax_correction_used = true;
      mission.ai_correction_used = true;
      mission.ai_correction_version = TEST_AUTHORING_CORRECTION_VERSION;
      const correctionObjective = buildSyntaxCorrectionObjective(mission.objective, evidence);
      generationAttempt += 1;
      mission.ai_request_attempt = generationAttempt;
      writeFileSync(entry.path, JSON.stringify({ ...mission, status: "queued" }, null, 2) + "\n");
      const corrected = await generateTest(correctionObjective, generationAttempt);
      generated = corrected.generated;
      applied = corrected.applied;
      verified = writeAndVerify(applied, "w");
      normalizedTest = verified.normalized;
      test = verified.test;
      evidence = verified.evidence;
    }

    // Assertion failures can be caused by an invalid model-authored expectation,
    // but may also expose a real source defect. Allow one quota-gated correction
    // on the same immutable SHA; the model must preserve meaningful assertions
    // and may edit only the newly generated test file. Never loop or patch source.
    if (generated.executionMode !== "deterministic_no_ai" &&
        (!evidence.valid || !evidence.passed || !evidence.summary?.total) &&
        canAttemptBoundedTestCorrection({ mission, evidence, correctionUsed: assertionCorrectionUsed })) {
      assertionCorrectionUsed = true;
      mission.ai_assertion_correction_used = true;
      mission.ai_correction_used = true;
      mission.ai_correction_version = TEST_AUTHORING_CORRECTION_VERSION;
      const correctionObjective = buildAssertionCorrectionObjective(mission.objective, {
        ...evidence, sourceContent
      });
      generationAttempt += 1;
      mission.ai_request_attempt = generationAttempt;
      writeFileSync(entry.path, JSON.stringify({ ...mission, status: "queued" }, null, 2) + "\n");
      const corrected = await generateTest(correctionObjective, generationAttempt);
      generated = corrected.generated;
      applied = corrected.applied;
      verified = writeAndVerify(applied, "w");
      normalizedTest = verified.normalized;
      test = verified.test;
      evidence = verified.evidence;
    }

    if (!evidence.valid || !evidence.passed || !evidence.summary?.total) {
      throw new Error("isolated_new_test_not_verified_pass:" + JSON.stringify(
        buildSafeIsolatedTestFailureEvidence(test, evidence)
      ));
    }

    const safeId = String(mission.id).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    const branch = "intelligence/github-native-" + safeId;
    run("git", ["switch", "-c", branch], { cwd: workspace });
    run("git", ["add", "--", targetPath], { cwd: workspace });
    run("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-m", "INTELLIGENCE: add focused regression tests"], { cwd: workspace });
    run("git", ["push", "origin", "HEAD:refs/heads/" + branch], { cwd: workspace, timeout: 120000 });
    const existing = run("gh", ["pr", "list", "--repo", REPOSITORY, "--head", branch, "--state", "open", "--json", "url,number"], { allowFailure: true });
    let prUrl = "";
    if (existing.status === 0) {
      try { prUrl = JSON.parse(existing.stdout || "[]")[0]?.url || ""; } catch {}
    }
    if (!prUrl) {
      const deterministicNoAi = generated.executionMode === "deterministic_no_ai";
      const authoringMode = deterministicNoAi
        ? generated.authoringMode || mission.authoring_mode || "deterministic_no_ai_static_contract"
        : "workers_ai_test_authoring";
      const deterministicHeading = authoringMode === "deterministic_no_ai_static_source_contract"
        ? "## Deterministic JavaScript static-source test authoring"
        : "## Deterministic Python static-contract test authoring";
      const body = [
        deterministicNoAi ? deterministicHeading : "## GitHub-native AI-assisted test authoring",
        "", generated.artifact.summary, "",
        "Mission: " + mission.id, "Backlog candidate: " + mission.backlog_id,
        "Immutable base: " + baseSha, "Existing source inspected: " + sourcePath,
        "New test file: " + targetPath,
        "Authoring mode: " + authoringMode,
        "Workers AI quota consumed: " + (deterministicNoAi ? "no" : "quota-gated"),
        "D1: not used", "Isolated new-test validation: " + evidence.summary.passed + " passed, 0 failed", "",
        "Only one new allowlisted test file is added. No existing source file is modified. Auto-merge is disabled; the independent exact-SHA verifier and required GitHub checks govern merge."
      ].join("\n");
      const created = run("gh", ["pr", "create", "--repo", REPOSITORY, "--base", "main",
        "--head", branch, "--title", "[INTELLIGENCE] Add focused tests for " + sourcePath,
        "--body", body], { timeout: 60000 });
      prUrl = String(created.stdout || "").trim();
    }
    if (!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/\d+$/.test(prUrl)) {
      throw new Error("test_authoring_pull_request_url_unverified");
    }
    const deterministicNoAi = generated.executionMode === "deterministic_no_ai";
    const authoringMode = deterministicNoAi
      ? generated.authoringMode || mission.authoring_mode || "deterministic_no_ai_static_contract"
      : "workers_ai_test_authoring";
    const outcome = {
      success: true, proposal_created: true, mission_id: mission.id, backlog_id: mission.backlog_id,
      mode: deterministicNoAi ? "github_native_deterministic_test_authoring" : "github_native_ai_test_authoring",
      d1_required: false, ai_required: !deterministicNoAi, ai_quota_consumed: deterministicNoAi ? false : null,
      authoring_mode: authoringMode,
      lane: "test_authoring",
      source_path: sourcePath, target_path: targetPath, base_sha: baseSha, pr_url: prUrl,
      test_file_imports_added: normalizedTest.addedImports,
      test_file_assert_import_corrected: normalizedTest.correctedAssertImport,
      pr_number: Number(prUrl.match(/\/pull\/(\d+)/)?.[1] || 0),
      isolated_tests: { passed: evidence.summary.passed, failed: evidence.summary.failed },
      auto_merge_queued: false, repair_merged: false,
      run_id: String(runId).slice(0, 40), started_at: startedAt, finished_at: new Date().toISOString()
    };
    moveMission(entry, "awaiting_merge", outcome);
    return outcome;
  } catch (error) {
    const deferred = error?.deferred === true || [
      "ai_worker_not_configured", "ai_worker_unreachable", "ai_budget_exhausted",
      "ai_worker_http_401", "ai_worker_http_403", "ai_worker_http_408",
      "ai_worker_http_425", "ai_worker_http_429", "ai_worker_http_500",
      "ai_worker_http_502", "ai_worker_http_503", "ai_worker_http_504",
      "private_reports_store_unavailable", "ai_patch_generation_disabled_by_owner_policy"
    ].includes(String(error?.code || ""));
    if (deferred) {
      if (error?.advanceRequestId === true) {
        mission.ai_request_attempt = Math.min(10000, (Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0) + 1);
        mission.ai_last_retry_reason = String(error?.code || "worker_request_failed").slice(0, 80);
        if (providerDiagnostic) mission.ai_last_provider_diagnostic = providerDiagnostic;
        writeFileSync(entry.path, JSON.stringify({ ...mission, status: "queued" }, null, 2) + "\n");
      }
      return { success: false, skipped: true, deferred: true, queued: true,
        mission_id: mission.id, ai_required: true, d1_required: false,
        reason: String(error?.code || error?.message || "ai_test_authoring_deferred").slice(0, 120),
        ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {}) };
    }
    const failureEvidence = extractSafeIsolatedTestFailureEvidence(error);
    const outcome = {
      success: false, mission_id: mission.id, backlog_id: mission.backlog_id,
      mode: "github_native_ai_test_authoring", ai_required: true, d1_required: false,
      error: failureEvidence
        ? "isolated_new_test_not_verified_pass:" + failureEvidence.failureClass
        : String(error?.message || error).slice(0, 900),
      ...(failureEvidence ? { failure_evidence: failureEvidence } : {}),
      ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {}),
      started_at: startedAt, finished_at: new Date().toISOString()
    };
    moveMission(entry, "failed", outcome);
    return outcome;
  } finally {
    if (workspace) {
      try { run("git", ["worktree", "remove", "--force", workspace], { allowFailure: true }); } catch {}
    }
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("intelligence-github-native-test-authoring.mjs")) {
  const baseSha = run("git", ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  const outcome = await executeNextGithubNativeTestAuthoring({ baseSha, runId: process.env.GITHUB_RUN_ID || "" });
  process.stdout.write(JSON.stringify(outcome, null, 2) + "\n");
  if (outcome?.success === false && outcome?.deferred !== true && outcome?.skipped !== true) process.exitCode = 1;
}
