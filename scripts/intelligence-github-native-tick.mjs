/**
 * GitHub-native autonomy tick (routine diagnosis never uses D1 or AI quota).
 * Diagnosis covers source syntax, required paths, runtime configuration,
 * workflow permissions/scheduling, queue integrity, and repair isolation.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import {
  buildGithubNativeSelfRepairMission, enqueueGithubNativeMission,
  claimNextGithubNativeMission, executeGithubNativeMission,
  githubNativeQueueDigest, listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}
function safeReadJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}
function addFinding(findings, severity, code, detail) {
  findings.push({ severity, code, detail: String(detail || "").slice(0, 240) });
}
function inspectQueueIntegrity(findings) {
  const root = "intelligence/github-native";
  const result = { queued: 0, completed: 0, failed: 0, malformed: [], statusMismatches: [] };
  for (const status of ["queue", "completed", "failed"]) {
    const dir = join(root, status);
    if (!existsSync(dir)) continue;
    let names = [];
    try { names = readdirSync(dir).filter(name => name.endsWith(".json")).sort().slice(0, 100); }
    catch (error) {
      addFinding(findings, "high", "queue_directory_unreadable", status + ": " + error.message);
      continue;
    }
    result[status === "queue" ? "queued" : status] += names.length;
    for (const name of names) {
      try {
        const value = safeReadJson(join(dir, name));
        if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.id !== "string") {
          result.malformed.push(status + "/" + name);
          continue;
        }
        const expected = status === "queue" ? "queued" : status;
        if (value.status !== expected) result.statusMismatches.push(status + "/" + name);
      } catch {
        result.malformed.push(status + "/" + name);
      }
    }
  }
  if (result.malformed.length) addFinding(findings, "high", "queue_json_corrupt", result.malformed.slice(0, 5).join(","));
  if (result.statusMismatches.length) addFinding(findings, "medium", "queue_status_mismatch", result.statusMismatches.slice(0, 5).join(","));
  return result;
}

export function observeGithubNativeFindings() {
  const findings = [];
  const criticalPaths = [
    "worker.js", "wrangler.jsonc",
    ".github/workflows/mehran-intelligence-runner.yml",
    ".github/workflows/intelligence-github-native.yml",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-routine-planner.mjs",
    "scripts/intelligence-ai-policy.mjs",
    "scripts/intelligence-ai-budget-policy.mjs",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-github-native-queue.mjs",
    "scripts/intelligence-github-native-inbox-bridge.mjs",
    "scripts/intelligence-inbox-schema.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-deterministic-repair.mjs",
    "scripts/intelligence-patch-apply.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ];
  const inventory = criticalPaths.map(path => {
    if (!existsSync(path)) {
      addFinding(findings, "high", "critical_path_missing", path);
      return { path, present: false };
    }
    const buf = readFileSync(path);
    return { path, present: true, bytes: buf.length,
      sha256: createHash("sha256").update(buf).digest("hex").slice(0, 16) };
  });

  const syntaxTargets = criticalPaths.filter(path => /\.(?:mjs|js)$/.test(path));
  const syntaxChecks = syntaxTargets.map(path => {
    try {
      execFileSync(process.execPath, ["--check", path], {
        encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"]
      });
      return { path, passed: true };
    } catch (error) {
      const detail = String(error?.stderr || error?.message || "syntax_check_failed")
        .replace(/\s+/g, " ").slice(0, 180);
      addFinding(findings, "high", "critical_source_syntax_invalid", path + ": " + detail);
      return { path, passed: false, detail };
    }
  });

  const importChecks = [];
  for (const sourcePath of syntaxTargets) {
    if (!existsSync(sourcePath)) continue;
    const source = readFileSync(sourcePath, "utf8");
    const pattern = /\\bfrom\\s*["'](\\.{1,2}\\/[^"']+)["']|\\bimport\\s*\\(\\s*["'](\\.{1,2}\\/[^"']+)["']\\s*\\)/g;
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] || match[2];
      const target = join(dirname(sourcePath), specifier);
      const present = existsSync(target) || [".mjs", ".js", ".json"].some(ext => existsSync(target + ext));
      importChecks.push({ source: sourcePath, target: specifier, present });
      if (!present) addFinding(findings, "high", "relative_import_target_missing", sourcePath + " -> " + specifier);
    }
  }

  const wrangler = existsSync("wrangler.jsonc") ? safeReadJson("wrangler.jsonc") : null;
  if (!wrangler) addFinding(findings, "high", "wrangler_config_invalid", "wrangler.jsonc is missing or is not valid JSON/JSONC-compatible JSON");
  const cron = Array.isArray(wrangler?.triggers?.crons) ? wrangler.triggers.crons : [];
  if (cron.some(value => value === "* * * * *")) {
    addFinding(findings, "high", "high_frequency_worker_cron", "Minute-level Worker cron can cause unnecessary external service and quota use");
  }

  const workflowPath = ".github/workflows/intelligence-github-native.yml";
  const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, "utf8") : "";
  const workflowChecks = [];
  const workflowCheck = (name, passed, detail) => {
    workflowChecks.push({ name, passed, detail: passed ? "ok" : detail });
    if (!passed) addFinding(findings, "high", "github_native_workflow_invalid", name + ": " + detail);
  };
  workflowCheck("scheduled_trigger", /schedule:[\s\S]{0,180}cron:/m.test(workflow), "hourly schedule trigger missing");
  workflowCheck("bounded_timeout", /timeout-minutes:\s*(?:[1-9]|1[0-5])\b/.test(workflow), "job timeout must be bounded to 1-15 minutes");
  workflowCheck("serialized_runs", /concurrency:[\s\S]{0,180}cancel-in-progress:\s*false/.test(workflow), "workflow concurrency guard missing");
  workflowCheck("contents_write_permission", /permissions:[\s\S]{0,120}contents:\s*write/.test(workflow), "contents write permission missing for queue persistence");
  workflowCheck("pull_request_write_permission", /permissions:[\s\S]{0,160}pull-requests:\s*write/.test(workflow), "pull request permission missing");
  workflowCheck("routine_has_no_cloudflare_credentials", !/CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|wrangler\s+deploy/i.test(workflow), "routine workflow references Cloudflare credentials or deployment");
  workflowCheck("routine_has_no_ai_provider_credentials", !/(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|CLOUDFLARE_AI_TOKEN)/i.test(workflow), "routine workflow references an AI provider credential");

  const runnerPath = "scripts/intelligence-github-native-repair-runner.mjs";
  const runner = existsSync(runnerPath) ? readFileSync(runnerPath, "utf8") : "";
  const isolationChecks = [
    { name: "network_disabled", passed: runner.includes('"--network", "none"') },
    { name: "read_only_container", passed: runner.includes('"--read-only"') },
    { name: "bounded_timeout", passed: /timeout:\s*240000/.test(runner) || runner.includes("timeout: 240000") },
    { name: "no_d1_or_ai_fallback", passed: /d1_required:\s*false/.test(runner) && /ai_required:\s*false/.test(runner) && !/CLOUDFLARE_API_TOKEN|OPENAI_API_KEY/.test(runner) }
  ];
  for (const check of isolationChecks) {
    if (!check.passed) addFinding(findings, "high", "repair_isolation_contract_broken", check.name);
  }

  const queueIntegrity = inspectQueueIntegrity(findings);
  const independence = {
    d1RequiredForThisTick: false,
    cloudflareWorkerRequiredForThisTick: false,
    aiRequiredForThisTick: false,
    storageBackend: "github_checkout",
    automaticAiEnabledInConfig: wrangler?.vars?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true",
    workerCrons: cron
  };
  return { inventory, syntaxChecks, importChecks, workflowChecks, isolationChecks, queueIntegrity, findings, independence };
}

export function runGithubNativeIntelligenceTick(options = {}) {
  const startedAt = new Date().toISOString();
  const baseSha = (options.baseSha || runGit(["rev-parse", "HEAD"])).toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(baseSha)) {
    return { success: false, mode: "github_native", reason: "invalid_base_sha",
      startedAt, finishedAt: new Date().toISOString() };
  }
  const observed = observeGithubNativeFindings();
  const healthy = observed.findings.length === 0;
  let enqueueResult = { skipped: true, reason: "not_attempted" };
  const queued = listGithubNativeMissions("queued");
  if (!queued.length) {
    const planned = buildGithubNativeSelfRepairMission({ baseSha, findings: observed.findings, runId: options.runId || "" });
    if (planned.skipped) enqueueResult = planned;
    else enqueueResult = { skipped: false, ...enqueueGithubNativeMission(planned.mission) };
  } else {
    enqueueResult = { skipped: true, reason: "active_work_package_exists", queued: queued.length };
  }
  let execution = null;
  const next = claimNextGithubNativeMission();
  if (next) execution = executeGithubNativeMission(next, { baseSha });
  const result = {
    success: true, mode: "github_native", healthy, baseSha,
    startedAt, finishedAt: new Date().toISOString(),
    independence: observed.independence, inventory: observed.inventory,
    diagnostics: {
      syntaxChecks: observed.syntaxChecks, importChecks: observed.importChecks, workflowChecks: observed.workflowChecks,
      isolationChecks: observed.isolationChecks, queueIntegrity: observed.queueIntegrity
    },
    findings: observed.findings, selfRepair: enqueueResult, execution,
    queue: githubNativeQueueDigest(),
    nextActions: healthy ? ["continue_github_native_schedule"] : ["repair_reported_diagnostic_findings"]
  };
  if (options.outputPath) writeFileSync(options.outputPath, JSON.stringify(result, null, 2));
  return result;
}
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("intelligence-github-native-tick.mjs")) {
  const result = runGithubNativeIntelligenceTick({
    outputPath: process.env.GITHUB_NATIVE_TICK_OUT || undefined,
    runId: process.env.GITHUB_RUN_ID || ""
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.success !== true) process.exitCode = 1;
}
