/**
 * Isolated executor for the GitHub-native test_authoring lane.
 * It can add one new allowlisted test file, never edit an existing file.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { validatePatchProposal, isAllowedInspectionPath, isAllowedTestAuthoringTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { generateGithubNativeAIProposal, safeWorkerDiagnostic } from "./intelligence-github-native-ai-transport.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";
import { listGithubNativeMissions } from "./intelligence-github-native-queue.mjs";

const AWAITING = join("intelligence/github-native", "awaiting_merge");
const FAILED = join("intelligence/github-native", "failed");
const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const DOCKER = process.env.MEHRAN_REPAIR_DOCKER_BIN || "docker";

function run(command, args, { cwd, timeout = 120000, allowFailure = false } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.MEHRAN_ORCHESTRATOR_TOKEN;
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024, env });
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(String(result.error?.message || result.stderr || result.stdout || command + "_failed").slice(-1600));
  }
  return result;
}

function readQueuedTestAuthoringEntries() {
  // Share the canonical queue reader so corrupt JSON, identity mismatches,
  // lifecycle collisions, and interrupted atomic writes are handled uniformly.
  return listGithubNativeMissions("queued").filter(entry =>
    entry?.mission?.mode === "bounded_test_authoring" ||
    entry?.mission?.scope?.lane === "test_authoring"
  );
}

function readQueuedTestMissions() {
  return readQueuedTestAuthoringEntries()
    .filter(entry => isBoundedTestAuthoringMission(entry.mission));
}

function sourcePathForTestTarget(targetPath) {
  if (typeof targetPath !== "string") return null;
  for (const extension of [".mjs", ".cjs", ".js"]) {
    if (targetPath.endsWith(".test" + extension)) return targetPath.slice(0, -(".test" + extension).length) + extension;
  }
  return null;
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
  // Preserve the actual failing assertions; a tail-only summary hides the root cause.
  const safeObjective = safeFailureText(objective).trim().slice(0, 45);
  const failureDetails = extractAssertionFailureDetails(evidence.stderrTail || evidence.stdoutTail || "");
  const instructions = [
    "One correction only. Inspect source and failures; edit only the new test file, never source.",
    "Async tests and await calls are required; assert.rejects checks Promise rejection, not assert.throws.",
    "For every success-path response fixture, encode the body first, compute its actual UTF-8 byteLength, set Content-Length to that exact byteLength, and choose maxBytes >= byteLength. Oversized responses reject.",
    "A test for a positive safe integer must validate the bound argument itself; it must not accidentally become an oversized-response test. Only the explicit oversized-response case may set maxBytes below actual streamed bytes.",
    "Keep meaningful assertions; never weaken, delete, skip, or replace with smoke tests. If source is defective, keep a failing assertion. Return complete Node tests."
  ].join(" ");
  const prefix = [safeObjective ? "Objective: " + safeObjective : "",
    failureDetails ? "Observed failures: " + failureDetails : ""].filter(Boolean).join(" ");
  return instructions + (prefix ? " " + prefix.slice(0, Math.max(0, 780 - instructions.length - 1)) : "");
}

export function shouldAttemptTestAuthoringCorrection(evidence = {}) {
  if (evidence.failureClass === "assertion") return true;
  // This known runtime error came from the generated "valid response" fixture
  // declaring a body length above the helper's configured bound. Permit one
  // test-only correction; all other unclassified runtime failures stay manual.
  const output = String(evidence.stderrTail || "") + "\n" + String(evidence.stdoutTail || "");
  return evidence.failureClass === "test_failure_unclassified" &&
    /Response exceeded the configured byte limit\./.test(output);
}

/** A correction is a separate one-shot budget from cross-SHA generation retries. */
export function canAttemptBoundedTestCorrection({ mission = {}, evidence = {}, correctionUsed = false } = {}) {
  return correctionUsed !== true && mission.ai_correction_used !== true &&
    shouldAttemptTestAuthoringCorrection(evidence);
}

export function isBoundedTestAuthoringMission(mission) {
  const targetPath = mission?.scope?.test_target_path;
  const sourcePath = mission?.scope?.source_target_path;
  return Boolean(mission && mission.status === "queued" && mission.mode === "bounded_test_authoring" && mission.ai_required === true &&
    mission.scope?.lane === "test_authoring" &&
    Array.isArray(mission.scope?.allowed_actions) && mission.scope.allowed_actions.includes("propose_code_patch") &&
    isAllowedTestAuthoringTarget(targetPath) && sourcePath === sourcePathForTestTarget(targetPath) &&
    isAllowedInspectionPath(sourcePath) && !isTestSourcePath(sourcePath));
}

/** Accept only a pure add-file unified diff with no context or deletion lines. */
export function applyValidatedNewTestFilePatch({ baseSha, expectedBaseSha, targetPath, summary, diff } = {}) {
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) || baseSha !== expectedBaseSha) {
    return { ok: false, code: "stale_base_sha" };
  }
  if (!isAllowedTestAuthoringTarget(targetPath)) return { ok: false, code: "test_target_not_allowlisted" };
  const checked = validatePatchProposal({ baseSha, targetPaths: [targetPath], summary, diff });
  if (!checked.ok) return checked;
  const lines = diff.slice(0, -1).split("\n");
  const header = /^@@ -0,0 \+1,(\d+) @@$/.exec(lines[2]);
  if (!header || Number(header[1]) < 1 || Number(header[1]) > 100 || Buffer.byteLength(diff, "utf8") > 16384 || lines.length !== 3 + Number(header[1])) {
    return { ok: false, code: "new_file_hunk_must_add_only" };
  }
  const contentLines = [];
  for (const line of lines.slice(3)) {
    if (!line.startsWith("+") || line.startsWith("+++")) return { ok: false, code: "new_file_must_contain_additions_only" };
    contentLines.push(line.slice(1));
  }
  const content = contentLines.join("\n") + "\n";
  if (!content.trim() || Buffer.byteLength(content, "utf8") > 128 * 1024) return { ok: false, code: "new_test_content_invalid" };
  return { ok: true, content, targetPath, baseSha, additions: checked.additions, deletions: 0 };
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
    new RegExp("\\b" + name + "(?:\\.(?:only|skip|todo|each))?\\s*\\(").test(content)
  );
  const missingNodeTestApis = usedNodeTestApis.filter(name => {
    if (importedNodeTestNames.has(name)) return false;
    const localBinding = new RegExp(
      "(?:\\bfunction\\s+|\\bclass\\s+|\\b(?:const|let|var)\\s+|\\bimport\\s+)" + name + "\\b"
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

function canonicalMissionIntent(mission) {
  const normalize = value => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  };
  const { status, outcome, ...intent } = mission || {};
  return JSON.stringify(normalize(intent));
}

function writeMissionAtomic(path, mission) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(mission, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function moveMission(entry, status, outcome) {
  const directory = status === "awaiting_merge" ? AWAITING : FAILED;
  mkdirSync(directory, { recursive: true });
  const destination = join(directory, entry.name);
  const nextMission = { ...entry.mission, status, outcome };
  if (existsSync(destination)) {
    let existing = null;
    try { existing = JSON.parse(readFileSync(destination, "utf8")); } catch {}
    if (existing?.id === entry.mission?.id && existing?.status === status &&
        canonicalMissionIntent(existing) === canonicalMissionIntent(nextMission)) {
      try { unlinkSync(entry.path); } catch (error) { if (error?.code !== "ENOENT") return; }
      return;
    }
    const collision = entry.path + ".collision." + randomUUID();
    try { renameSync(entry.path, collision); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    const conflict = new Error("test_authoring_terminal_record_conflict");
    conflict.code = "test_authoring_terminal_record_conflict";
    throw conflict;
  }
  const temporary = destination + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(nextMission, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  // Destination-first transition is recoverable if source retirement is
  // interrupted: the queue reconciler compares the exact mission intent.
  try { unlinkSync(entry.path); } catch (error) { if (error?.code !== "ENOENT") return; }
}

export async function executeNextGithubNativeTestAuthoring({ baseSha, runId = "" } = {}) {
  const queuedTestEntries = readQueuedTestAuthoringEntries();
  const invalidTestEntries = queuedTestEntries.filter(entry =>
    !isBoundedTestAuthoringMission(entry.mission)
  );
  let invalidMissionsQuarantined = 0;
  let invalidMissionRetirementConflicts = 0;
  for (const entry of invalidTestEntries) {
    try {
      moveMission(entry, "failed", {
        success: false,
        error: "invalid_bounded_test_authoring_mission",
        reason: "test_authoring_intent_did_not_satisfy_the_bounded_mission_contract",
        mission_id: entry.mission?.id || null,
        finished_at: new Date().toISOString()
      });
      invalidMissionsQuarantined++;
    } catch (error) {
      if (error?.code !== "test_authoring_terminal_record_conflict") throw error;
      invalidMissionRetirementConflicts++;
    }
  }
  const candidates = queuedTestEntries.filter(entry =>
    isBoundedTestAuthoringMission(entry.mission)
  );
  if (!candidates.length) return {
    success: true, skipped: true, reason: "no_test_authoring_mission",
    invalid_missions_quarantined: invalidMissionsQuarantined,
    invalid_mission_retirement_conflicts: invalidMissionRetirementConflicts
  };
  // Immutable missions from earlier commits can never execute on this checkout.
  // Retire them durably so the queue does not accumulate stale work forever.
  const stale = candidates.filter(entry =>
    /^[a-f0-9]{40}$/.test(String(baseSha || "")) &&
    /^[a-f0-9]{40}$/.test(String(entry.mission.base_sha || "")) &&
    entry.mission.base_sha !== baseSha
  );
  let staleRetirementConflicts = 0;
  for (const entry of stale) {
    try {
      moveMission(entry, "failed", {
        success: false, error: "stale_mission_base_sha",
        base_sha: entry.mission.base_sha, current_base_sha: baseSha,
        finished_at: new Date().toISOString()
      });
    } catch (error) {
      if (error?.code !== "test_authoring_terminal_record_conflict") throw error;
      staleRetirementConflicts++;
    }
  }
  const matching = candidates.filter(entry => entry.mission.base_sha === baseSha);
  // Never claim or fail an immutable mission from a different checkout.
  // Stale records remain durable history; only an exact-base mission executes.
  if (!matching.length) {
    return { success: true, skipped: true, reason: "no_current_base_test_authoring_mission",
      stale_queued_missions: stale.length, stale_retirement_conflicts: staleRetirementConflicts };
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
    if (Buffer.byteLength(sourceContent, "utf8") > 64 * 1024) throw new Error("source_target_exceeds_test_authoring_limit");
    const targetCheck = validateNewTestTarget(process.cwd(), targetPath);
    if (!targetCheck.ok) throw new Error(targetCheck.code);

    let generationAttempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
    let correctionUsed = mission.ai_correction_used === true;
    const generateTest = async (objective, attempt) => {
      const result = await generateGithubNativeAIProposal({
        baseSha, objective, targetPaths: [targetPath], attempt, lane: "test_authoring"
      });
      if (!result.ok) {
        providerDiagnostic = safeWorkerDiagnostic(result.diagnostic);
        const error = new Error(result.code);
        error.code = result.code;
        error.deferred = result.deferred === true;
        error.advanceRequestId = result.advanceRequestId === true;
        error.diagnostic = providerDiagnostic;
        throw error;
      }
      const patch = applyValidatedNewTestFilePatch({
        baseSha, expectedBaseSha: baseSha, targetPath,
        summary: result.artifact.summary, diff: result.artifact.diff
      });
      if (!patch.ok) throw new Error("new_test_patch_rejected:" + patch.code);
      return { generated: result, applied: patch };
    };

    let { generated, applied } = await generateTest(mission.objective, generationAttempt);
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

    const dockerArgs = [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=/workspace",
      "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
      "--cpus", "1", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=64m",
      "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
      "--workdir", "/workspace", IMAGE, "sh", "-c",
      "node --check worker.js && node --check " + targetPath + " && node --test --test-reporter=tap " + targetPath
    ];
    const writeAndVerify = (patch, writeFlag) => {
      const normalized = normalizeNodeTestImports(patch.content);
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
    if ((!evidence.valid || !evidence.passed || !evidence.summary?.total) &&
        evidence.failureClass === "syntax" && !correctionUsed && generationAttempt === 0) {
      correctionUsed = true;
      mission.ai_correction_used = true;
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
    if ((!evidence.valid || !evidence.passed || !evidence.summary?.total) &&
        canAttemptBoundedTestCorrection({ mission, evidence, correctionUsed })) {
      correctionUsed = true;
      mission.ai_correction_used = true;
      const correctionObjective = buildAssertionCorrectionObjective(mission.objective, evidence);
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
      const body = [
        "## GitHub-native AI-assisted test authoring", "", generated.artifact.summary, "",
        "Mission: " + mission.id, "Backlog candidate: " + mission.backlog_id,
        "Immutable base: " + baseSha, "Existing source inspected: " + sourcePath,
        "New test file: " + targetPath, "AI lane: test_authoring (Cloudflare Workers AI quota-gated)",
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
    const outcome = {
      success: true, proposal_created: true, mission_id: mission.id, backlog_id: mission.backlog_id,
      mode: "github_native_ai_test_authoring", d1_required: false, ai_required: true, lane: "test_authoring",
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
        writeMissionAtomic(entry.path, { ...mission, status: "queued" });
      }
      return { success: false, skipped: true, deferred: true, queued: true,
        mission_id: mission.id, ai_required: true, d1_required: false,
        reason: String(error?.code || error?.message || "ai_test_authoring_deferred").slice(0, 120),
        ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {}) };
    }
    if (error?.code === "test_authoring_terminal_record_conflict") {
      return {
        success: false, skipped: true, reason: "terminal_record_conflict",
        mission_id: mission.id, ai_required: true, d1_required: false
      };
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
