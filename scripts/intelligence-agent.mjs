import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { sep } from "node:path";
import { createHash } from "node:crypto";
import { isAllowedPatchPath, isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";
import { filterRepositoryInventoryPaths, getRepositoryModuleKey } from "./intelligence-repository-inventory.mjs";
import { readBoundedResponse } from "./intelligence-bounded-response.mjs";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";
import { buildIntelligenceStaticSecurityAudit } from "./intelligence-static-security-audit.mjs";
import { serializeExecutorFailure, extractSafeExecutorStage } from "./intelligence-executor-diagnostics.mjs";
import { shouldRetryIntelligenceTaskResult } from "./intelligence-error-quarantine.mjs";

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
  if (path === "/agent/v1/tasks/next") return "task_claim";
  if (path === "/agent/v1/patch-proposals/generate") return "patch_generation";
  if (path.startsWith("/agent/v1/tasks/") && path.endsWith("/result") && path.split("/").length === 6) return "commit_task_result";
  return "agent_api_request";
}

async function request(path, options = {}) {
  const safeStage = requestFailureStage(path);
  let response;
  try {
    response = await fetch(new URL(path, WORKER), {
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
      error.safeStage = extractSafeExecutorStage(text, safeStage);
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
    throw error;
  }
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
  // Read only an allowlisted regular file inside this immutable checkout.
  // Refuse symlinks, path escapes, oversized files, and blobs not belonging to baseSha.
  let source;
  try {
    const workspaceRoot = realpathSync(".");
    const resolvedPath = realpathSync(targetPath);
    const stat = lstatSync(targetPath);
    if (!resolvedPath.startsWith(workspaceRoot + sep) || !stat.isFile() || stat.isSymbolicLink() ||
        stat.size < 1 || stat.size > 128 * 1024) throw new Error("unsafe_source");
    const expectedBlobSha = execFileSync("git", ["rev-parse", requestedSha + ":" + targetPath], {
      encoding: "utf8", timeout: 10000
    }).trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(expectedBlobSha)) throw new Error("unverified_blob");
    source = readFileSync(resolvedPath, "utf8");
    if (Buffer.byteLength(source, "utf8") !== stat.size) throw new Error("source_size_changed");
    const workingBlobSha = execFileSync("git", ["hash-object", "--stdin"], {
      input: source, encoding: "utf8", timeout: 10000, maxBuffer: 256 * 1024
    }).trim().toLowerCase();
    if (workingBlobSha !== expectedBlobSha) throw new Error("unverified_blob");
  } catch {
    return { status: "blocked", result: "The deterministic repair source could not be safely verified against the immutable checkout. No AI request was made." };
  }
  // Prefer a deterministic repair when exactly one bounded rule matches.
  // Otherwise route the same immutable, allowlisted source through the existing
  // quota-guarded AI proposal path for complex failures. Both paths remain
  // proposal-only: isolated tests and draft review are required before application.
  const repairRoute = planIntelligenceRepairRoute({ baseSha: requestedSha, targetPath, source, objective });
  if (!repairRoute.ok) {
    return { status: "blocked", result: "Repair routing rejected the source before inference: " + bounded(repairRoute.reason, 100) };
  }
  const requestId = taskId;
  const proposalPayload = { baseSha: requestedSha, objective, targetPath, requestId };
  if (repairRoute.repairRuleId) proposalPayload.repairRuleId = repairRoute.repairRuleId;
  const proposal = await request("/agent/v1/patch-proposals/generate", {
    method: "POST",
    body: JSON.stringify(proposalPayload)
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
function inspectRepository(payload) {
  const paths = payload.paths;
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 6 ||
      new Set(paths).size !== paths.length ||
      paths.some(path => !isAllowedInspectionPath(path))) {
    return { status: "blocked", result: "Repository inspection paths must be unique allowlisted application source files. No file was read." };
  }
  const inventoryMode = paths.length === 1 && INSPECTION_PATHS.includes(paths[0]);
  let inspectionPaths = paths;
  if (inventoryMode) {
    try {
      const tracked = execFileSync("git", ["ls-files", "-z"], {
        encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 15000
      }).split("\0").filter(Boolean);
      inspectionPaths = filterRepositoryInventoryPaths(tracked);
    } catch {
      return { status: "blocked", result: "The tracked application source inventory could not be enumerated. No fallback path scan was attempted." };
    }
  }
  if (!inspectionPaths.length || inspectionPaths.length > 5000) {
    return { status: "blocked", result: "The application source inventory is empty or exceeds the 5,000-file safety bound." };
  }
  const commitSha = String(process.env.GITHUB_SHA || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    return { status: "blocked", result: "The immutable runner commit identity is unavailable. No inventory was reported." };
  }
  const files = [];
  let sampleBytes = 0;
  let totalBytes = 0;
  const moduleCounts = {};
  const inventoryHasher = createHash("sha256");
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
      const bytes = Buffer.byteLength(source, "utf8");
      const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
      totalBytes += bytes;
      const module = getRepositoryModuleKey(path);
      moduleCounts[module] = (moduleCounts[module] || 0) + 1;
      inventoryHasher.update(path + ":" + sha256 + "\n");
      if (files.length < 6) {
        const blobSha = execFileSync("git", ["rev-parse", commitSha + ":" + path], {
          encoding: "utf8", timeout: 10000
        }).trim().toLowerCase();
        if (!/^[a-f0-9]{40}$/.test(blobSha)) throw new Error("A source blob identity was not verified.");
        files.push({
          path,
          blobSha,
          bytes,
          lineCount: source.split("\n").length - (source.endsWith("\n") ? 1 : 0),
          symbols: []
        });
        sampleBytes += bytes;
      }
    } catch {
      return { status: "blocked", result: "An inventory source file could not be safely read within the configured bounds. No partial inventory was reported." };
    }
  }
  const sortedModules = Object.entries(moduleCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const compactModuleCounts = Object.fromEntries(sortedModules.slice(0, 24));
  return {
    status: "completed",
    result: JSON.stringify({
      mode: "bounded_read_only_repository_inspection",
      repository: REPOSITORY,
      commitSha,
      files,
      summary: { filesInspected: files.length, totalBytes: sampleBytes },
      inventory: inventoryMode,
      inventorySummary: {
        filesInspected: inspectionPaths.length,
        totalBytes,
        moduleCounts: compactModuleCounts,
        moduleGroupCount: sortedModules.length,
        inventorySha256: inventoryHasher.digest("hex")
      },
      analysis: {
        summary: "A deterministic inventory of the tracked safe application source tree was completed.",
        findings: [],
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
  const claimed = await request("/agent/v1/tasks/next");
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
      const baseSha = String(process.env.GITHUB_SHA || "").toLowerCase();
      if (!/^[a-f0-9]{40}$/.test(baseSha)) {
        outcome = { status: "blocked", result: "Static security audit requires an immutable runner commit. No source was read." };
      } else {
        const paths = ["worker.js", ".github/workflows/mehran-intelligence-runner.yml", "docs/INTELLIGENCE_EXECUTION_PROTOCOL.md"];
        const snapshots = {};
        try {
          for (const path of paths) {
            const blobSha = execFileSync("git", ["rev-parse", baseSha + ":" + path], { encoding: "utf8", timeout: 10000 }).trim().toLowerCase();
            if (!/^[a-f0-9]{40}$/.test(blobSha)) throw new Error("unverified_source_blob");
            const source = execFileSync("git", ["show", baseSha + ":" + path], { encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024 });
            if (!source.length || Buffer.byteLength(source, "utf8") > 1024 * 1024) throw new Error("source_size_invalid");
            snapshots[path] = source;
          }
          const audit = buildIntelligenceStaticSecurityAudit({
            workerSource: snapshots["worker.js"],
            runnerSource: snapshots[".github/workflows/mehran-intelligence-runner.yml"],
            protocolSource: snapshots["docs/INTELLIGENCE_EXECUTION_PROTOCOL.md"]
          });
          outcome = audit.ok
            ? { status: "completed", result: JSON.stringify({ ...audit.report, generatedAt: new Date().toISOString(), baseSha }) }
            : { status: "blocked", result: "Static security audit rejected its source snapshots: " + bounded(audit.code, 100) };
        } catch {
          outcome = { status: "blocked", result: "Static security audit could not verify all three allowlisted source snapshots. No partial audit was reported." };
        }
      }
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

main().catch(error => {
  console.error(bounded(error.message || error, 1000));
  process.exitCode = 1;
});
