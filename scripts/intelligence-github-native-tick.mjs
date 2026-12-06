/**
 * GitHub-native autonomy tick (no Cloudflare D1 required).
 *
 * Purpose: keep MEHRAN INTELLIGENCE able to observe, decide, and report
 * even when external D1 quota is exhausted. State and evidence live in
 * GitHub (workflow logs, step summary, optional issue comment).
 *
 * This path is intentionally deterministic and read-mostly against the
 * repository checkout. It does not call Workers AI and does not query D1.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function fileSha256(path) {
  const buf = readFileSync(path);
  return createHash("sha256").update(buf).digest("hex");
}

function safeReadJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Bounded repository self-check without any network or database.
 */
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

  const criticalPaths = [
    "worker.js",
    "wrangler.jsonc",
    ".github/workflows/mehran-intelligence-runner.yml",
    "scripts/intelligence-self-improvement.mjs",
    "scripts/intelligence-routine-planner.mjs",
    "scripts/intelligence-ai-policy.mjs"
  ];

  const inventory = [];
  for (const rel of criticalPaths) {
    if (!existsSync(rel)) {
      inventory.push({ path: rel, present: false });
      continue;
    }
    const stat = readFileSync(rel);
    inventory.push({
      path: rel,
      present: true,
      bytes: stat.length,
      sha256: createHash("sha256").update(stat).digest("hex").slice(0, 16)
    });
  }

  const missing = inventory.filter(row => row.present === false).map(row => row.path);
  const wrangler = existsSync("wrangler.jsonc") ? safeReadJson("wrangler.jsonc") : null;
  const automaticAi =
    wrangler?.vars?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true";
  const cron = Array.isArray(wrangler?.triggers?.crons) ? wrangler.triggers.crons : [];

  // Independence signals: no D1 call is made here; this is pure repo evidence.
  const independence = {
    d1RequiredForThisTick: false,
    cloudflareWorkerRequiredForThisTick: false,
    aiRequiredForThisTick: false,
    storageBackend: "github_checkout",
    automaticAiEnabledInConfig: automaticAi,
    workerCrons: cron
  };

  const findings = [];
  if (missing.length) {
    findings.push({
      severity: "high",
      code: "critical_path_missing",
      detail: missing.join(",")
    });
  }
  if (automaticAi) {
    findings.push({
      severity: "medium",
      code: "automatic_ai_enabled",
      detail: "Routine ticks should keep MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED=false"
    });
  }
  if (cron.some(value => value === "* * * * *")) {
    findings.push({
      severity: "high",
      code: "high_frequency_worker_cron",
      detail: "Minute-level Worker cron burns external DB quota quickly"
    });
  }

  const healthy = findings.every(item => item.severity !== "high");
  const result = {
    success: true,
    mode: "github_native",
    healthy,
    baseSha,
    startedAt,
    finishedAt: new Date().toISOString(),
    independence,
    inventory,
    findings,
    nextActions: healthy
      ? ["continue_github_native_schedule", "use_d1_only_when_quota_available"]
      : ["repair_critical_paths", "keep_ai_automatic_off", "keep_worker_cron_hourly_or_less"]
  };

  if (options.outputPath) {
    writeFileSync(options.outputPath, JSON.stringify(result, null, 2));
  }
  return result;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("intelligence-github-native-tick.mjs")) {
  const result = runGithubNativeIntelligenceTick({
    outputPath: process.env.GITHUB_NATIVE_TICK_OUT || undefined
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.success !== true) process.exitCode = 1;
}
