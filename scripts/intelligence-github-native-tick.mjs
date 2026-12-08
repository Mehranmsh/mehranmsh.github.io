/**
 * GitHub-native autonomy tick (no Cloudflare D1 required).
 *
 * 1) Observe repository independence signals
 * 2) Enqueue self-repair mission when findings exist
 * 3) Execute at most one queued mission deterministically
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  buildGithubNativeSelfRepairMission,
  enqueueGithubNativeMission,
  claimNextGithubNativeMission,
  executeGithubNativeMission,
  githubNativeQueueDigest,
  listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function safeReadJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function observeGithubNativeFindings() {
  const criticalPaths = [
    "worker.js",
    "wrangler.jsonc",
    ".github/workflows/mehran-intelligence-runner.yml",
    ".github/workflows/intelligence-github-native.yml",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-routine-planner.mjs",
    "scripts/intelligence-ai-policy.mjs",
    "scripts/intelligence-github-native-queue.mjs"
  ];

  const inventory = [];
  for (const rel of criticalPaths) {
    if (!existsSync(rel)) {
      inventory.push({ path: rel, present: false });
      continue;
    }
    const buf = readFileSync(rel);
    inventory.push({
      path: rel,
      present: true,
      bytes: buf.length,
      sha256: createHash("sha256").update(buf).digest("hex").slice(0, 16)
    });
  }

  const syntaxTargets = [
    "worker.js",
    "scripts/intelligence-github-native-tick.mjs",
    "scripts/intelligence-github-native-queue.mjs",
    "scripts/intelligence-github-native-repair-runner.mjs",
    "scripts/intelligence-repair-routing.mjs",
    "scripts/intelligence-deterministic-repair.mjs",
    "scripts/intelligence-patch-apply.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ];
  const syntaxChecks = syntaxTargets.map(path => {
    try {
      execFileSync(process.execPath, ["--check", path], {
        encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"]
      });
      return { path, passed: true };
    } catch (error) {
      const detail = String(error?.stderr || error?.message || "syntax_check_failed")
        .replace(/\\s+/g, " ").slice(0, 180);
      findings.push({
        severity: "high",
        code: "critical_source_syntax_invalid",
        detail: path + ": " + detail
      });
      return { path, passed: false, detail };
    }
  });

  const missing = inventory.filter(row => row.present === false).map(row => row.path);
  const wrangler = existsSync("wrangler.jsonc") ? safeReadJson("wrangler.jsonc") : null;
  const cron = Array.isArray(wrangler?.triggers?.crons) ? wrangler.triggers.crons : [];

  const findings = [];
  if (missing.length) {
    findings.push({
      severity: "high",
      code: "critical_path_missing",
      detail: missing.join(",")
    });
  }
  if (cron.some(value => value === "* * * * *")) {
    findings.push({
      severity: "high",
      code: "high_frequency_worker_cron",
      detail: "Minute-level Worker cron burns external DB quota quickly"
    });
  }

  return {
    inventory,
    syntaxChecks,
    findings,
    independence: {
      d1RequiredForThisTick: false,
      cloudflareWorkerRequiredForThisTick: false,
      aiRequiredForThisTick: false,
      storageBackend: "github_checkout",
      automaticAiEnabledInConfig: wrangler?.vars?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true",
      workerCrons: cron
    }
  };
}

export function runGithubNativeIntelligenceTick(options = {}) {
  const startedAt = new Date().toISOString();
  const baseSha = (options.baseSha || runGit(["rev-parse", "HEAD"])).toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(baseSha)) {
    return {
      success: false,
      mode: "github_native",
      reason: "invalid_base_sha",
      startedAt,
      finishedAt: new Date().toISOString()
    };
  }

  const observed = observeGithubNativeFindings();
  const healthy = observed.findings.every(item => item.severity !== "high");

  // Self-repair enqueue: only if queue empty and findings exist
  let enqueueResult = { skipped: true, reason: "not_attempted" };
  const queued = listGithubNativeMissions("queued");
  if (!queued.length) {
    const planned = buildGithubNativeSelfRepairMission({
      baseSha,
      findings: observed.findings,
      runId: options.runId || ""
    });
    if (planned.skipped) {
      enqueueResult = planned;
    } else {
      const enqueued = enqueueGithubNativeMission(planned.mission);
      enqueueResult = { skipped: false, ...enqueued };
    }
  } else {
    enqueueResult = {
      skipped: true,
      reason: "active_work_package_exists",
      queued: queued.length
    };
  }

  // Execute at most one mission
  let execution = null;
  const next = claimNextGithubNativeMission();
  if (next) {
    execution = executeGithubNativeMission(next, { baseSha });
  }

  const digest = githubNativeQueueDigest();
  const result = {
    success: true,
    mode: "github_native",
    healthy,
    baseSha,
    startedAt,
    finishedAt: new Date().toISOString(),
    independence: observed.independence,
    inventory: observed.inventory,
    findings: observed.findings,
    selfRepair: enqueueResult,
    execution,
    queue: digest,
    nextActions: healthy
      ? ["continue_github_native_schedule", "optional_d1_when_quota_available"]
      : ["repair_critical_paths", "keep_ai_automatic_off", "keep_worker_cron_hourly_or_less"]
  };

  if (options.outputPath) {
    writeFileSync(options.outputPath, JSON.stringify(result, null, 2));
  }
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
