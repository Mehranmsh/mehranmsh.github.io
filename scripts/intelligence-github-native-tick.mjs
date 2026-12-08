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

function collectRepositorySourceFiles() {
  const found = [];
  const roots = ["worker.js", "instrument-sampler.js", "scripts", "engine", "ai-singer"];
  const visit = (path) => {
    if (!existsSync(path)) return;
    let stat;
    try { stat = (awaitStat => awaitStat)(null); } catch {}
    try {
      const entries = readdirSync(path, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
        const child = join(path, entry.name);
        if (entry.isDirectory()) visit(child);
        else if (entry.isFile() && /\\.(?:mjs|cjs|js)$/.test(entry.name)) found.push(child);
      }
    } catch {}
  };
  for (const root of roots) {
    if (!existsSync(root)) continue;
    if (/\\.(?:mjs|cjs|js)$/.test(root)) found.push(root);
    else visit(root);
  }
  return [...new Set(found)].sort();
}
function collectWorkflowFiles() {
  const dir = ".github/workflows";
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter(name => /\\.ya?ml$/i.test(name)).sort().map(name => ({
      path: join(dir, name), source: readFileSync(join(dir, name), "utf8")
    }));
  } catch { return []; }
}
\nfunction inspectQueueIntegrity(findings) {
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


  const sourceFiles = collectRepositorySourceFiles();
  const sourceScanLimit = 300;
  const sourceScanTruncated = sourceFiles.length > sourceScanLimit;
  const syntaxTargets = sourceFiles.slice(0, sourceScanLimit);
  if (sourceScanTruncated) addFinding(findings, "high", "source_scan_limit_exceeded",
    "Repository source inventory exceeded the bounded scan limit of " + sourceScanLimit);
  const syntaxChecks = syntaxTargets.map(path => {
    try {
      execFileSync(process.execPath, ["--check", path], {
        encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"]
      });
      return { path, passed: true };
    } catch (error) {
      const detail = String(error?.stderr || error?.message || "syntax_check_failed")
        .replace(/\\s+/g, " ").slice(0, 180);
      addFinding(findings, "high", "critical_source_syntax_invalid", path + ": " + detail);
      return { path, passed: false, detail };
    }
  });

  const importChecks = [];
  for (const sourcePath of syntaxTargets) {
    const source = readFileSync(sourcePath, "utf8");
    const pattern = /\\bfrom\\s*["'](\\.{1,2}\\/[^"']+)["']|\\bimport\\s*\\(\\s*["'](\\.{1,2}\\/[^"']+)["']\\s*\\)|\\brequire\\s*\\(\\s*["'](\\.{1,2}\\/[^"']+)["']\\s*\\)/g;
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] || match[2] || match[3];
      const target = join(dirname(sourcePath), specifier);
      const present = existsSync(target) ||
        [".mjs", ".js", ".cjs", ".json"].some(ext => existsSync(target + ext)) ||
        [".mjs", ".js", ".cjs"].some(ext => existsSync(join(target, "index" + ext)));
      importChecks.push({ source: sourcePath, target: specifier, present });
      if (!present) addFinding(findings, "high", "relative_import_target_missing", sourcePath + " -> " + specifier);
    }
  }

  const workflowFiles = collectWorkflowFiles();
  const workflowInventory = workflowFiles.map(({ path, source }) => ({
    path, scheduled: /\\bschedule\\s*:/.test(source),
    referencesCloudflareWorker: /workers\\.dev|MEHRAN_AGENT_URL/i.test(source),
    referencesD1: /\\bD1\\b|d1_required/i.test(source),
    referencesAi: /MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED|MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED|AI\\.run/i.test(source)
  }));
  const scheduledWorkerWorkflows = workflowInventory.filter(item =>
    item.scheduled && item.referencesCloudflareWorker
  );
  for (const item of scheduledWorkerWorkflows) {
    addFinding(findings, "medium", "scheduled_cloudflare_worker_path_present",
      item.path + " is scheduled and calls/references a Cloudflare Worker; verify it is not consuming D1 for routine work");
  }

