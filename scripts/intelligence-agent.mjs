import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { sep } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isAllowedPatchPath, isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";
import { filterRepositoryInventoryPaths, getRepositoryModuleKey } from "./intelligence-repository-inventory.mjs";
import { readBoundedResponse } from "./intelligence-bounded-response.mjs";
import { serializeExecutorFailure, extractSafeExecutorStage } from "./intelligence-executor-diagnostics.mjs";
import { shouldRetryIntelligenceTaskResult } from "./intelligence-error-quarantine.mjs";
import { areAutomaticIntelligenceAIPatchTasksEnabled } from "./intelligence-ai-policy.mjs";
import { auditRepositoryDependencies, auditRegressionCoverage, auditIntelligenceToolchain, auditIntelligenceSafetyBoundaries } from "./intelligence-dependency-audit.mjs";
import { auditIntelligenceAutonomy } from "./intelligence-autonomy-readiness.mjs";
import { auditPlatformSurface } from "./intelligence-platform-audit.mjs";
import { summarizeSourceSecurityAudit } from "./intelligence-source-security-audit.mjs";

const run = promisify(execFile);
const WORKER = "https://mehran-msh-auth.mehran79mehran.workers.dev";
const APP = "https://mehranmsh.github.io";
const token = process.env.MEHRAN_AGENT_TOKEN;
const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const INSPECTION_PATHS = Object.freeze(["@app-inventory"]);

function bounded(value, max = 2500) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, max);
}

function requestFailureStage(path) {
  const route = String(path).split("?")[0];
  if (route === "/agent/v1/tasks/next") return "task_claim";
  if (route === "/agent/v1/patch-proposals/generate") return "patch_generation";
  if (route.startsWith("/agent/v1/tasks/") && route.endsWith("/result") && route.split("/").length === 6) return "commit_task_result";
  return "agent_api_request";
}

async function request(path, options = {}) {
  const safeStage = requestFailureStage(path);
  const method = String(options.method || "GET").toUpperCase();
  // Only retry read-only GET requests. POST mutations (claims, checkpoints,
  // patch generation, and task results) are never replayed without an
  // explicit idempotency contract.
  const retrySafe = method === "GET" && safeStage !== "task_claim";
  const maxAttempts = retrySafe ? 3 : 1;
  const retryableTransportCodes = new Set([
    "ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND",
    "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"
  ]);
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(new URL(path, WORKER), {
        ...options,
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...options.headers
        }
      });
      const text = await readBoundedResponse(response, 65536);
      // Never propagate an upstream response body into task diagnostics. The
      // HTTP status is sufficient for the allowlisted failure classifier.
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        error.safeStage = extractSafeExecutorStage(text, safeStage);
        if (attempt < maxAttempts && (
          response.status === 408 || response.status === 429 ||
          (response.status >= 500 && response.status <= 599)
        )) {
          await new Promise(resolve => setTimeout(resolve, 250 * attempt));
          continue;
        }
        throw error;
      }
      try { return text ? JSON.parse(text) : {}; }
      catch {
        const error = new Error(`Invalid JSON response from Worker (HTTP ${response.status}).`);
        error.safeStage = safeStage;
        throw error;
      }
    } catch (error) {
      if (error && typeof error === "object" && !error.safeStage) error.safeStage = safeStage;
      const transportRetryable = retryableTransportCodes.has(error?.cause?.code) ||
        retryableTransportCodes.has(error?.code) ||
        (error?.name === "TypeError" && /fetch failed|network error|socket hang up/i.test(String(error?.message || ""))) ||
        error?.name === "TimeoutError";
      if (attempt < maxAttempts && transportRetryable) {
        await new Promise(resolve => setTimeout(resolve, 250 * attempt));
        continue;
      }
      throw error;
    }
  }
  throw new Error("Worker API request exhausted its bounded retry attempts.");
}

function readTaskPayload(task) {
  const value = task?.action_payload ?? task?.actionPayload ?? task?.payload;
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string" && value.length <= 12000) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {}
  }
  return {};
}

async function runQualityChecks() {
  const steps = [
    ["Python and HTML/JavaScript quality checks", "python", ["scripts/quality-check.py"]],
    ["Worker API smoke tests", "node", ["--test", "scripts/worker-smoke.test.mjs"]],
    ["Dynamic repository inventory tests", "node", ["--test", "scripts/intelligence-repository-inventory.test.mjs"]],
    ["Music Studio control-plane tests", "python", ["-m", "unittest", "discover", "-s", "engine", "-p", "test_*.py", "-v"]]
  ];
  const output = [];
  for (const [label, executable, args] of steps) {
    try {
      const result = await run(executable, args, { timeout: 120000, maxBuffer: 1024 * 1024 });
      output.push(`PASS: ${label}\n${bounded(result.stdout, 450)}`);
      if (result.stderr) output.push(bounded(result.stderr, 250));
    } catch (error) {
      output.push(`FAIL: ${label}\n${bounded(error.stdout, 500)}\n${bounded(error.stderr, 700)}`);
      return { status: "blocked", result: output.join("\n\n") };
    }
  }
  return { status: "completed", result: output.join("\n\n") };
}

async function runRepositoryTests(payload) {
  const requestedSha = typeof payload.baseSha === "string" ? payload.baseSha.toLowerCase() : "";
  const checkedOutSha = String(process.env.GITHUB_SHA || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(requestedSha) || !/^[a-f0-9]{40}$/.test(checkedOutSha) ||
      requestedSha !== checkedOutSha) {
    return { status: "blocked", result: "Repository tests require an exact baseSha matching this immutable runner checkout. No tests were started." };
  }
  return runQualityChecks();
}

async function generatePatchProposal(taskId, payload) {
  const objective = typeof payload.objective === "string" ? payload.objective.trim() : "";
  const targetPath = typeof payload.targetPath === "string" ? payload.targetPath : "";
  const requestedSha = typeof payload.baseSha === "string" ? payload.baseSha.toLowerCase() : "";
  const checkedOutSha = String(process.env.GITHUB_SHA || "").toLowerCase();
  if (objective.length < 12 || objective.length > 800 || !isAllowedPatchPath(targetPath) ||
      !/^[a-f0-9]{40}$/.test(requestedSha) ||
      !/^[a-f0-9]{40}$/.test(checkedOutSha) || requestedSha !== checkedOutSha) {
    return { status: "blocked", result: "Patch generation requires a bounded objective and an exact immutable baseSha matching this runner checkout. No AI request was made." };
  }
  const requestId = taskId;
  const proposal = await request("/agent/v1/patch-proposals/generate", {
    method: "POST",
    body: JSON.stringify({ baseSha: requestedSha, objective, targetPath, requestId })
  });
  const safe = {
    type: "propose_code_patch",
    applied: false,
    requestId: bounded(proposal.requestId, 160),
    requestHash: bounded(proposal.requestHash, 64),
    path: bounded(proposal.path, 240),
    artifactSha256: bounded(proposal.artifactSha256, 64),
    diffSha256: bounded(proposal.diffSha256, 64),
    baseSha: bounded(proposal.baseSha, 40),
    summary: bounded(proposal.summary, 500),
    generatedAt: bounded(proposal.generatedAt, 40),
    proposalId: bounded(proposal.proposalId, 80),
    status: bounded(proposal.status, 40),
    targetPath: bounded(proposal.targetPath, 160),
    validationMode: bounded(proposal.validationMode, 80)
  };
  if (proposal.success !== true || proposal.status !== "stored" ||
      !safe.proposalId || safe.targetPath !== targetPath) {
    return { status: "blocked", result: "Patch generation did not produce a verified stored proposal: " + JSON.stringify(safe) };
  }
  return { status: "completed", result: JSON.stringify(safe) };
}
export function inspectRepository(payload) {
  const paths = payload.paths;
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 6 ||
      new Set(paths).size !== paths.length ||
      paths.some(path => !isAllowedInspectionPath(path))) {
    return { status: "blocked", result: "Repository inspection paths must be unique allowlisted application source files. No file was read." };
  }
  const inventoryMode = paths.length === 1 && INSPECTION_PATHS.includes(paths[0]);
  let inspectionPaths = paths;
  let trackedPaths = [];
  if (inventoryMode) {
    try {
      trackedPaths = execFileSync("git", ["ls-files", "-z"], {
        encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 15000
      }).split("\0").filter(Boolean);
      inspectionPaths = filterRepositoryInventoryPaths(trackedPaths);
    } catch {
      return { status: "blocked", result: "REPOSITORY_INVENTORY_ENUMERATION_FAILED: The tracked application source inventory could not be enumerated. No fallback path scan was attempted." };
    }
  }
  if (!inspectionPaths.length || inspectionPaths.length > 5000) {
    return { status: "blocked", result: "REPOSITORY_INVENTORY_OUT_OF_BOUNDS: The application source inventory is empty or exceeds the 5,000-file safety bound." };
  }
  const commitSha = String(process.env.GITHUB_SHA || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    return { status: "blocked", result: "REPOSITORY_COMMIT_IDENTITY_UNAVAILABLE: The immutable runner commit identity is unavailable. No inventory was reported." };
  }
  const files = [];
  let sampleBytes = 0;
  let totalBytes = 0;
  const moduleCounts = {};
  const inventoryHasher = createHash("sha256");
  const dependencySources = [];
  for (const [index, path] of inspectionPaths.entries()) {
    try {
      const workspaceRoot = realpathSync(".");
      const targetPath = realpathSync(path);
      const targetStat = lstatSync(path);
      if (!targetPath.startsWith(workspaceRoot + sep) || !targetStat.isFile() || targetStat.isSymbolicLink() ||
          targetStat.size > 1024 * 1024 || totalBytes + targetStat.size > 32 * 1024 * 1024) {
        throw new Error("Inspection target exceeded the regular-file or byte bound.");
      }
      const source = readFileSync(targetPath, "utf8");
      dependencySources.push({ path, source });
      const bytes = Buffer.byteLength(source, "utf8");
      const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
      totalBytes += bytes;
      const module = getRepositoryModuleKey(path);
      moduleCounts[module] = (moduleCounts[module] || 0) + 1;
      inventoryHasher.update(path + ":" + sha256 + "\n");
      const lineCount = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
      if (files.length < 6 && bytes <= 700000 && lineCount <= 20000) {
        const blobSha = execFileSync("git", ["rev-parse", commitSha + ":" + path], {
          encoding: "utf8", timeout: 10000
        }).trim().toLowerCase();
        if (!/^[a-f0-9]{40}$/.test(blobSha)) throw new Error("A source blob identity was not verified.");
        files.push({ path, blobSha, bytes, lineCount, symbols: [] });
        sampleBytes += bytes;
      }
    } catch {
      return { status: "blocked", result: "REPOSITORY_INSPECTION_SOURCE_UNAVAILABLE: An inventory source file could not be safely read within the configured bounds. No partial inventory was reported." };
    }
  }
  if (inventoryMode) {
    for (const controlPath of [
      ".github/workflows/mehran-intelligence-runner.yml",
      ".github/workflows/intelligence-proposal-pr-runner.yml",
      "scripts/intelligence-proposal-pr-runner.mjs",
      "scripts/intelligence-recovery-supervisor.cjs"
    ]) {
      try {
        const workspaceRoot = realpathSync(".");
        const targetPath = realpathSync(controlPath);
        const targetStat = lstatSync(controlPath);
        if (!targetPath.startsWith(workspaceRoot + sep) || !targetStat.isFile() ||
            targetStat.isSymbolicLink() || targetStat.size > 1024 * 1024 ||
            totalBytes + targetStat.size > 32 * 1024 * 1024) {
          throw new Error("Explicit control-plane source exceeded the bounded read policy.");
        }
        const source = readFileSync(targetPath, "utf8");
        const bytes = Buffer.byteLength(source, "utf8");
        if (!dependencySources.some(item => item.path === controlPath)) {
          totalBytes += bytes;
          dependencySources.push({ path: controlPath, source });
          inventoryHasher.update(controlPath + ":" + createHash("sha256").update(source, "utf8").digest("hex") + "\\n");
        }
      } catch {
        return { status: "blocked", result: "REPOSITORY_CONTROL_PLANE_SOURCE_UNAVAILABLE: A required allowlisted control-plane source could not be safely read. No partial autonomy audit was reported." };
      }
    }
  }
  const dependencyAudit = auditRepositoryDependencies(dependencySources);
  const regressionCoverage = auditRegressionCoverage(dependencySources);
  const toolchainAudit = auditIntelligenceToolchain(dependencySources);
  const safetyBoundaryAudit = auditIntelligenceSafetyBoundaries(dependencySources);
  const autonomyReadiness = auditIntelligenceAutonomy(dependencySources);
  const migrationPaths = inventoryMode
    ? trackedPaths.filter(path => /(?:^|\/)(?:migrations?|schema)\/.*\.(?:sql|js|mjs)$/i.test(path))
    : [];
  const platformAudit = auditPlatformSurface(dependencySources, migrationPaths);
  const sourceFileEvidence = {};
  if (inventoryMode) {
    for (const requiredPath of ["worker.js", ".github/workflows/mehran-intelligence-runner.yml"]) {
      const evidence = dependencySources.find(item => item.path === requiredPath);
      if (!evidence) return { status: "blocked", result: "REPOSITORY_SECURITY_EVIDENCE_MISSING: A required source-security evidence file is missing from the bounded inventory." };
      sourceFileEvidence[requiredPath] = {
        sha: createHash("sha256").update(evidence.source, "utf8").digest("hex"),
        bytes: Buffer.byteLength(evidence.source, "utf8")
      };
    }
  }
  const sortedModules = Object.entries(moduleCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (sortedModules.length > 500) return { status: "blocked", result: "REPOSITORY_MODULE_SUMMARY_OUT_OF_BOUNDS: The application inventory exceeds the 500-module summary safety bound." };
  const compactModuleCounts = Object.fromEntries(sortedModules.slice(0, 24));
  return {
    status: "completed",
    result: JSON.stringify({
      type: "inspect_repository",
      mode: "bounded_read_only_repository_inspection",
      repository: REPOSITORY,
      commitSha,
      files,
      summary: { filesInspected: files.length, totalBytes: sampleBytes },
      inventory: inventoryMode,
      sourceFileEvidence,
      inventorySummary: {
        filesInspected: inspectionPaths.length,
        totalBytes,
        moduleCounts: compactModuleCounts,
        moduleGroupCount: sortedModules.length,
        inventorySha256: inventoryHasher.digest("hex")
      },
      dependencyAudit,
      regressionCoverage,
      toolchainAudit,
      safetyBoundaryAudit,
      autonomyReadiness,
      platformAudit,
      analysis: {
        summary: "A deterministic inventory and local dependency audit of the tracked safe application source tree was completed.",
        findings: [
          ...(dependencyAudit.status === "completed" && dependencyAudit.unresolvedCount ? [{ severity: "medium", category: "unresolved_local_imports", count: dependencyAudit.unresolvedCount }] : []),
          ...(dependencyAudit.status === "completed" && dependencyAudit.cycleCount ? [{ severity: "medium", category: "dependency_cycles", count: dependencyAudit.cycleCount }] : []),
          ...(regressionCoverage.status === "completed" && regressionCoverage.candidateCount ? [{ severity: "low", category: "test_coverage_candidates", count: regressionCoverage.candidateCount }] : []),
          ...(toolchainAudit.status === "completed" && toolchainAudit.findingCount ? [{ severity: "high", category: "intelligence_toolchain_contract_drift", count: toolchainAudit.findingCount }] : []),
          ...(safetyBoundaryAudit.status === "completed" && safetyBoundaryAudit.findingCount ? [{ severity: "critical", category: "privileged_capability_boundary_drift", count: safetyBoundaryAudit.findingCount }] : []),
          ...(autonomyReadiness.status === "completed" && autonomyReadiness.blockers.length ? [{ severity: "high", category: "autonomy_readiness_contract_gaps", count: autonomyReadiness.blockers.length }] : []),
          ...(platformAudit.status === "completed" && platformAudit.findingCount ? [{ severity: "high", category: "platform_surface_findings", count: platformAudit.findingCount }] : [])
        ].slice(0, 8).map(item => ({
          severity: item.severity,
          title: item.category,
          rootCause: "Static repository audit identified " + item.count + " candidate issue(s) in " + item.category + ".",
          recommendation: "Review the corresponding structured audit section before proposing any source change.",
          evidence: [],
          regressionTests: []
        })),
        limitations: ["This task records source inventory only; semantic code review is a separate, quota-controlled mission."]
      }
    })
  };
}

async function runServiceHealth() {
  const response = await fetch(new URL("/health", WORKER), { signal: AbortSignal.timeout(15000) });
  const healthText = await readBoundedResponse(response, 8192);
  const health = JSON.parse(healthText);
  const pageResponse = await fetch(APP, { signal: AbortSignal.timeout(15000), redirect: "follow" });
  const details = [
    `Worker HTTP: ${response.status}`,
    `Worker status: ${health.status || "unknown"}`,
    `Database: ${health.database === true ? "connected" : "not confirmed"}`,
    `App HTTP: ${pageResponse.status}`
  ];
  const ok = response.ok && health.status === "online" && health.database === true && pageResponse.ok;
  return { status: ok ? "completed" : "blocked", result: details.join("\n") };
}

async function main() {
  if (!token || token.length < 40) throw new Error("MEHRAN_AGENT_TOKEN is missing or too short.");
  const deterministicClaim = await request("/agent/v1/tasks/next?mode=deterministic");
  let claimed = deterministicClaim;
  if (!claimed.task && areAutomaticIntelligenceAIPatchTasksEnabled(process.env)) {
    claimed = await request("/agent/v1/tasks/next?mode=patch-proposals-only");
  }
  const task = claimed.task;
  if (!task) {
    console.log("No approved Intelligence task is waiting.");
    return;
  }

  const taskId = typeof task.id === "string" ? task.id : "";
  const claimToken = typeof task.claimToken === "string" ? task.claimToken : "";
  const allowedActions = new Set([
    "repository_quality_check", "service_health_report", "source_security_audit",
    "inspect_repository", "run_repository_tests", "propose_code_patch"
  ]);
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(taskId) || !/^[A-Za-z0-9_-]{43}$/.test(claimToken) ||
      typeof task.actionType !== "string" || !allowedActions.has(task.actionType)) {
    throw new Error("Claimed task envelope is invalid; no task action was executed.");
  }

  console.log(`Claimed task ${bounded(taskId, 80)}: ${bounded(task.title, 160)}`);
  const payload = readTaskPayload(task);
  let outcome;
  let failureStage = "execute_task";
  try {
    if (task.actionType === "repository_quality_check") {
      failureStage = "execute_task";
      outcome = await runQualityChecks();
    } else if (task.actionType === "service_health_report") {
      failureStage = "execute_task";
      outcome = await runServiceHealth();
    } else if (task.actionType === "source_security_audit") {
      failureStage = "source_security_audit";
      outcome = summarizeSourceSecurityAudit(inspectRepository({ paths: ["@app-inventory"] }));
    } else if (task.actionType === "inspect_repository") {
      failureStage = "input_validation";
      outcome = inspectRepository(payload);
    } else if (task.actionType === "run_repository_tests") {
      failureStage = "verify_report";
      outcome = await runRepositoryTests(payload);
    } else if (task.actionType === "propose_code_patch") {
      failureStage = "patch_generation";
      outcome = await generatePatchProposal(taskId, payload);
    } else {
      outcome = {
        status: "blocked",
        result: `This runner does not yet support action type "${bounded(task.actionType || "(empty)", 100)}". No external change was made.`
      };
    }
  } catch (error) {
    if (typeof error?.safeStage === "string") failureStage = error.safeStage;
    outcome = { status: "blocked", result: bounded(error.message || error) };
  }

  if (outcome.status === "blocked") {
    outcome.result = serializeExecutorFailure({ actionType: task.actionType, stage: failureStage, message: outcome.result });
  }

  await request(`/agent/v1/tasks/${encodeURIComponent(taskId)}/result`, {
    method: "POST",
    body: JSON.stringify({
      claimToken,
      status: outcome.status,
      result: bounded(outcome.result, 2900),
      retryable: shouldRetryIntelligenceTaskResult(outcome.status, outcome.result)
    })
  });
  console.log(`Task ${bounded(taskId, 80)} finished with status: ${outcome.status}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(bounded(error.message || error, 1000));
  process.exitCode = 1;
});
