/**
 * Bounded diagnostics for recent GitHub-native mission failures.
 * Reads only mission metadata and allowlisted failed-check identifiers.
 * Never emits objectives, raw errors, credentials, or private payloads.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isTestSourcePath } from "./intelligence-patch-policy.mjs";

const MAX_RECORDS = 50;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const ALLOWED_PATHS = new Set([
  "worker.js",
  "wrangler.jsonc",
  "scripts/intelligence-github-native-tick.mjs",
  "scripts/intelligence-github-native-queue.mjs",
  ".github/workflows/intelligence-github-native.yml"
]);

function safeFailedChecks(mission) {
  const values = Array.isArray(mission?.outcome?.failed_checks)
    ? mission.outcome.failed_checks
    : Array.isArray(mission?.outcome?.checks)
      ? mission.outcome.checks.filter(item => item?.passed === false).map(item => item.name)
      : [];
  const mappedChecks = values.slice(0, 30).flatMap(value => {
    if (typeof value !== "string") return [];
    if (value.startsWith("path_exists:")) {
      const path = value.slice("path_exists:".length);
      return ALLOWED_PATHS.has(path) ? ["critical_path_missing"] : [];
    }
    if (value === "wrangler_parse") return ["wrangler_config_parse_failed"];
    if (value === "no_minute_level_cron") return ["worker_minute_cron_detected"];
    if (value === "bounded_repair_executor") return ["bounded_repair_executor_unavailable"];
    if (value === "action_dispatch:run_repository_tests") return ["repository_tests_failed"];
    if (value === "automatic_ai_disabled") return ["legacy_automatic_ai_flag_policy_mismatch"];
    return [];
  });
  // Repair-runner outcomes use a bounded error code instead of failed_checks.
  // Map only exact known codes; never surface raw error text or provider payloads.
  const repairErrorCodes = new Map([
    ["isolated_repository_tests_not_verified_pass", "isolated_repair_tests_failed"],
    ["stale_mission_base_sha", "stale_repair_mission_base"],
    ["pull_request_closed_without_merge", "repair_pull_request_closed_unmerged"],
    ["pull_request_url_unverified", "repair_pull_request_unverified"],
    ["github_native_ai_patch_request_failed", "ai_patch_request_failed"],
    ["github_native_ai_patch_response_invalid", "ai_patch_response_invalid"],
    ["github_native_ai_patch_artifact_verification_failed", "ai_patch_artifact_verification_failed"]
  ]);
  const repairError = mission?.outcome?.error;
  if (typeof repairError === "string" && repairErrorCodes.has(repairError)) {
    mappedChecks.push(repairErrorCodes.get(repairError));
  }
  return [...new Set(mappedChecks)].sort();
}

function hasSupersedingRepositoryTestPass(mission, timestamp, completedRecords, isAncestor) {
  const failedSha = String(mission?.base_sha || mission?.outcome?.base_sha || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(failedSha)) return false;
  return completedRecords.some(record => {
    const completed = record?.mission;
    const completedAt = Date.parse(completed?.created_at || "");
    const outcome = completed?.outcome;
    const checks = Array.isArray(outcome?.checks) ? outcome.checks : [];
    const testCheck = checks.find(item => item?.name === "action_dispatch:run_repository_tests");
    const completedSha = String(completed?.base_sha || outcome?.base_sha || "").toLowerCase();
    if (outcome?.success !== true || !Number.isFinite(completedAt) || completedAt <= timestamp ||
        !/^[a-f0-9]{40}$/.test(completedSha) || testCheck?.passed !== true ||
        !Number.isInteger(testCheck.tests_total) || testCheck.tests_total < 1 ||
        testCheck.tests_failed !== 0 || testCheck.tests_passed !== testCheck.tests_total) return false;
    try { return isAncestor(failedSha, completedSha) === true; } catch { return false; }
  });
}

function defaultIsAncestor(olderSha, newerSha) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", olderSha, newerSha], { stdio: "ignore" });
    return true;
  } catch { return false; }
}

export function analyzeRecentGithubNativeFailures(records, {
  nowMs = Date.now(),
  windowMs = WINDOW_MS,
  completedRecords = [],
  isAncestor = () => false
} = {}) {
  const cutoff = nowMs - Math.min(Math.max(1, windowMs), WINDOW_MS);
  const findings = [];
  const summaries = [];
  let supersededFailures = 0;
  let obsoleteTestTargetFailures = 0;
  for (const record of (Array.isArray(records) ? records : []).slice(0, MAX_RECORDS)) {
    const mission = record?.mission;
    const timestamp = Date.parse(mission?.created_at || "");
    if (!Number.isFinite(timestamp) || timestamp < cutoff || timestamp > nowMs + 5 * 60 * 1000) continue;
    let codes = safeFailedChecks(mission);
    if (codes.includes("repository_tests_failed") &&
        hasSupersedingRepositoryTestPass(mission, timestamp, completedRecords, isAncestor)) {
      codes = codes.filter(code => code !== "repository_tests_failed");
      supersededFailures++;
    }
    if (codes.includes("isolated_repair_tests_failed") && isTestSourcePath(mission?.scope?.patch_target_path)) {
      codes = codes.filter(code => code !== "isolated_repair_tests_failed");
      obsoleteTestTargetFailures++;
    }
    if (!codes.length) continue;
    const id = typeof mission?.id === "string" ? mission.id.slice(0, 8) : "unknown";
    summaries.push({ missionId: id, failedChecks: codes });
    findings.push({
      severity: codes.some(code => code === "critical_path_missing" || code === "wrangler_config_parse_failed") ? "high" : "medium",
      code: "recent_github_native_mission_failure",
      detail: id + ": " + codes.join(",").slice(0, 180)
    });
  }
  return {
    windowHours: Math.round(Math.min(Math.max(1, windowMs), WINDOW_MS) / 3600000),
    recordsInspected: Math.min(Array.isArray(records) ? records.length : 0, MAX_RECORDS),
    supersededFailures,
    obsoleteTestTargetFailures,
    failures: summaries,
    findings
  };
}

export function readRecentGithubNativeFailures(root = "intelligence/github-native/failed", options = {}) {
  const {
    readDirectory = path => readdirSync(path),
    readSource = path => readFileSync(path, "utf8"),
    pathExists = path => existsSync(path),
    completedRoot = join(root, "..", "completed"),
    isAncestor = defaultIsAncestor,
    onReadError
  } = options;
  const readErrors = [];
  const recordReadError = (path, operation, error) => {
    const item = { path: String(path), operation,
      error: ["EACCES", "EPERM", "ENOENT", "EISDIR", "ENOTDIR"].includes(error?.code)
        ? error.code : "read_or_parse_failed" };
    readErrors.push(item);
    if (typeof onReadError === "function") onReadError(item);
  };
  if (!pathExists(root)) {
    return { ...analyzeRecentGithubNativeFailures([], options), recordsDiscovered: 0,
      inventoryTruncated: false, readErrors, readErrorsTruncated: 0 };
  }
  let names;
  try {
    names = readDirectory(root).filter(name => name.endsWith(".json")).sort();
  } catch (error) {
    recordReadError(root, "read_failed_mission_inventory", error);
    return { ...analyzeRecentGithubNativeFailures([], options), recordsDiscovered: null,
      inventoryTruncated: false, readErrors: readErrors.slice(0, 20), readErrorsTruncated: 0 };
  }
  const selected = names.slice(-MAX_RECORDS);
  const records = [];
  for (const name of selected) {
    const path = join(root, name);
    try {
      const mission = JSON.parse(readSource(path));
      records.push({ name, mission });
    } catch (error) {
      recordReadError(path, "read_or_parse_failed_mission_record", error);
    }
  }

  const completedRecords = [];
  let completedRecordsDiscovered = 0;
  let completedInventoryTruncated = false;
  if (pathExists(completedRoot)) {
    let completedNames;
    try {
      completedNames = readDirectory(completedRoot).filter(name => name.endsWith(".json")).sort();
      completedRecordsDiscovered = completedNames.length;
      completedInventoryTruncated = completedNames.length > MAX_RECORDS;
    } catch (error) {
      recordReadError(completedRoot, "read_completed_mission_inventory", error);
      completedNames = [];
    }
    for (const name of completedNames.slice(-MAX_RECORDS)) {
      const path = join(completedRoot, name);
      try {
        const mission = JSON.parse(readSource(path));
        completedRecords.push({ name, mission });
      } catch (error) {
        recordReadError(path, "read_or_parse_completed_mission_record", error);
      }
    }
  }
  return {
    ...analyzeRecentGithubNativeFailures(records, { ...options, completedRecords, isAncestor }),
    recordsDiscovered: names.length,
    inventoryTruncated: names.length > MAX_RECORDS,
    completedRecordsDiscovered,
    completedInventoryTruncated,
    readErrors: readErrors.slice(0, 20),
    readErrorsTruncated: Math.max(0, readErrors.length - 20)
  };
}
