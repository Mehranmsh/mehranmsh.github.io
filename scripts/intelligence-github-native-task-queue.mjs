/**
 * D1-free GitHub task queue primitives.
 *
 * The checked-out intelligence-state worktree is the durable backing store.
 * A single workflow concurrency group serializes writers; atomic rename is
 * the claim boundary. No network, D1, AI, shell execution, or auto-merge.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAllowedInspectionPath, isAllowedTestAuthoringTarget, isSafeRelativeImportSpecifier, isSafePythonImportSpecifier } from "./intelligence-patch-policy.mjs";

export const TASK_ROOT = "intelligence/github-native/tasks";
export const TASK_STATUSES = Object.freeze(["queued", "leased", "completed", "failed"]);
export const TASK_ACTIONS = Object.freeze([
  "repository_quality_check",
  "source_security_audit",
  "inspect_repository",
  "run_repository_tests",
  "diagnostic_finding_inspection"
]);
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const PATH = path => isAllowedInspectionPath(path);

function dir(status) { return join(TASK_ROOT, status); }
function ensureDirs() {
  for (const status of TASK_STATUSES) mkdirSync(dir(status), { recursive: true });
  // A killed atomic write leaves a sibling *.tmp file. Retain its exact bytes
  // under the already-allowlisted corruption namespace so queue persistence
  // can continue without silently discarding potentially useful evidence.
  for (const status of TASK_STATUSES) {
    for (const name of readdirSync(dir(status))) {
      const match = name.match(/^([A-Za-z0-9][A-Za-z0-9._:-]{0,95}\.json)\.[0-9a-f-]{36}\.tmp$/);
      if (!match) continue;
      const source = join(dir(status), name);
      const destination = join(dir(status), match[1] + ".corrupt.tmp." + randomUUID());
      try { renameSync(source, destination); } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }
}
function quarantineCorruptJson(path, raw, reason) {
  const marker = path + ".corrupt";
  const evidence = {
    schema_version: 1, kind: "corrupt_queue_json", original_path: path,
    quarantined_at: new Date().toISOString(),
    parse_error: String(reason || "invalid_json").slice(0, 240),
    original_bytes: Buffer.byteLength(raw),
    original_content_truncated: Buffer.byteLength(raw) > 500_000,
    original_content_base64: Buffer.from(raw).subarray(0, 500_000).toString("base64")
  };
  const destination = existsSync(marker) ? marker + "." + randomUUID() : marker;
  writeAtomic(destination, evidence);
  try { unlinkSync(path); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  return destination;
}
function readJson(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      quarantineCorruptJson(path, raw, "queue_json_must_be_object");
      return null;
    }
    return value;
  } catch (error) {
    if (error instanceof SyntaxError) {
      quarantineCorruptJson(path, raw, error.message);
      return null;
    }
    throw error;
  }
}
function writeAtomic(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}
function retireWithMarker(path, suffix) {
  const marker = path + suffix;
  const destination = existsSync(marker) ? marker + "." + randomUUID() : marker;
  renameSync(path, destination);
  return destination;
}
function rejectInvalidTaskRecord(path, task, reason, now = Date.now()) {
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const filenameId = filename.endsWith(".json") ? filename.slice(0, -5) : "";
  const safeId = ID.test(task?.id || "") && task.id === filenameId ? task.id : randomUUID();
  const rejected = {
    ...(task && typeof task === "object" && !Array.isArray(task) ? task : {}),
    ...(task?.id && task.id !== safeId ? { original_task_id: String(task.id).slice(0, 120) } : {}),
    id: safeId,
    status: "failed",
    last_error_code: String(reason || "invalid_task_record").replace(/[^a-z0-9_]/g, "_").slice(0, 80),
    finished_at: new Date(now).toISOString()
  };
  const failedPath = join(dir("failed"), safeId + ".json");
  if (!existsSync(failedPath)) writeAtomic(failedPath, rejected);
  retireWithMarker(path, ".rejected");
  return { taskId: safeId, path: failedPath };
}
function taskLifecycleMarkers(status) {
  if (!existsSync(dir(status))) return [];
  return readdirSync(dir(status))
    .filter(name => name.includes(".json.") && !name.endsWith(".json"))
    .map(name => ({ name, path: join(dir(status), name) }));
}

function taskFiles(status) {
  if (!existsSync(dir(status))) return [];
  const entries = readdirSync(dir(status))
    .filter(name => name.endsWith(".json"))
    .map(name => {
      const path = join(dir(status), name);
      const task = readJson(path);
      return task ? { path, name, task } : null;
    })
    .filter(Boolean);
  // Parse/quarantine before sorting: one damaged file must not abort the queue.
  return entries.sort((a, b) => {
    const aTime = Date.parse(a.task.created_at || "");
    const bTime = Date.parse(b.task.created_at || "");
    const aOrder = Number.isFinite(aTime) ? aTime : Number.MAX_SAFE_INTEGER;
    const bOrder = Number.isFinite(bTime) ? bTime : Number.MAX_SAFE_INTEGER;
    return aOrder - bOrder || a.name.localeCompare(b.name);
  }).map(entry => entry.path);
}
function validatePayload(actionType, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "payload_must_be_object";
  const keys = Object.keys(payload);
  if (actionType === "inspect_repository") {
    if (keys.some(key => key !== "paths") || !Array.isArray(payload.paths) ||
        payload.paths.length < 1 || payload.paths.length > 2000 ||
        new Set(payload.paths).size !== payload.paths.length ||
        !payload.paths.every(path => typeof path === "string" && PATH(path) && !path.split("/").includes(".."))) return "invalid_inspection_paths";
    return null;
  }
  if (actionType === "diagnostic_finding_inspection") {
    if (keys.length !== 2 || keys.some(key => !["paths", "diagnostic"].includes(key)) ||
        !Array.isArray(payload.paths) || payload.paths.length < 1 || payload.paths.length > 2000 ||
        new Set(payload.paths).size !== payload.paths.length ||
        !payload.paths.every(path => typeof path === "string" && PATH(path) && !path.split("/").includes("..")) ||
        !payload.diagnostic || typeof payload.diagnostic !== "object" || Array.isArray(payload.diagnostic) ||
        Object.keys(payload.diagnostic).some(key => !["rootCauseKey", "findingCodes", "failureCodes", "severity", "digest", "targetPath", "targetPaths", "testTargetPath", "sourceTargetPath", "missingSpecifier"].includes(key)) ||
        !/^[a-z0-9_:-]{1,100}$/.test(payload.diagnostic.rootCauseKey || "") ||
        !Array.isArray(payload.diagnostic.findingCodes) || payload.diagnostic.findingCodes.length < 1 || payload.diagnostic.findingCodes.length > 5 ||
        !payload.diagnostic.findingCodes.every(code => /^[a-z0-9_:-]{1,100}$/.test(code)) ||
        (payload.diagnostic.failureCodes !== undefined && (!Array.isArray(payload.diagnostic.failureCodes) ||
          payload.diagnostic.failureCodes.length < 1 || payload.diagnostic.failureCodes.length > 5 ||
          !payload.diagnostic.failureCodes.every(code => code === "isolated_test_authoring_failed"))) ||
        !["critical", "high", "medium", "low", "info"].includes(payload.diagnostic.severity) ||
        !/^[a-f0-9]{64}$/.test(payload.diagnostic.digest || "")) return "invalid_diagnostic_finding_payload";
    const deterministicRuleCodes = new Set([
      "standalone_debugger_statement", "single_trailing_whitespace_line",
      "single_standalone_console_debug", "single_standalone_console_log",
      "single_standalone_console_info", "single_standalone_console_warn",
      "single_standalone_console_error"
    ]);
    const syntaxFinding = payload.diagnostic.findingCodes.includes("critical_source_syntax_invalid");
    const jsonFinding = payload.diagnostic.findingCodes.includes("repository_json_invalid");
    const deterministicFinding = payload.diagnostic.findingCodes.some(code => deterministicRuleCodes.has(code));
    const importFinding = payload.diagnostic.findingCodes.length === 1 &&
      ["relative_import_target_missing", "python_relative_import_target_missing", "python_absolute_import_target_missing"].includes(payload.diagnostic.findingCodes[0]);
    const batchTargets = Array.isArray(payload.diagnostic.targetPaths)
      ? payload.diagnostic.targetPaths
      : (typeof payload.diagnostic.targetPath === "string" ? [payload.diagnostic.targetPath] : []);
    if ((syntaxFinding || jsonFinding || deterministicFinding) && (
        batchTargets.length < 1 || batchTargets.length > (deterministicFinding ? 4 : 1) ||
        new Set(batchTargets).size !== batchTargets.length ||
        !batchTargets.every(path => typeof path === "string" && PATH(path) && payload.paths.includes(path)) ||
        payload.paths.length !== batchTargets.length ||
        [...payload.paths].sort().join("\n") !== [...batchTargets].sort().join("\n") ||
        payload.diagnostic.findingCodes.length !== 1)) return "invalid_exact_diagnostic_target_path";
    if (syntaxFinding && (batchTargets.length !== 1 || !/\.(?:mjs|js|cjs|py)$/.test(batchTargets[0]))) return "invalid_syntax_target_path";
    if (jsonFinding && (batchTargets.length !== 1 || !/\.json$/i.test(batchTargets[0]))) return "invalid_json_target_path";
    if (deterministicFinding && payload.diagnostic.severity !== "medium") return "invalid_deterministic_finding_severity";
    if (importFinding && (payload.diagnostic.severity !== "high" ||
        typeof payload.diagnostic.targetPath !== "string" ||
        payload.paths.length !== 1 || payload.paths[0] !== payload.diagnostic.targetPath ||
        !isAllowedInspectionPath(payload.diagnostic.targetPath) ||
        (payload.diagnostic.findingCodes[0].startsWith("python_")
          ? !/\.py$/i.test(payload.diagnostic.targetPath)
          : !/\.(?:mjs|js|cjs)$/.test(payload.diagnostic.targetPath)) ||
        typeof payload.diagnostic.missingSpecifier !== "string" ||
        (payload.diagnostic.findingCodes[0] === "relative_import_target_missing"
          ? !isSafeRelativeImportSpecifier(payload.diagnostic.missingSpecifier)
          : !isSafePythonImportSpecifier(payload.diagnostic.missingSpecifier,
              payload.diagnostic.findingCodes[0] === "python_relative_import_target_missing")))) return "invalid_relative_import_target";
    if (!syntaxFinding && !jsonFinding && !deterministicFinding && !importFinding &&
        (payload.diagnostic.targetPath !== undefined || payload.diagnostic.targetPaths !== undefined)) return "unexpected_exact_target_path";
    if (payload.diagnostic.testTargetPath !== undefined &&
        (!payload.diagnostic.failureCodes?.includes("isolated_test_authoring_failed") ||
         typeof payload.diagnostic.testTargetPath !== "string" ||
         !isAllowedTestAuthoringTarget(payload.diagnostic.testTargetPath) || !/\.test\.(?:mjs|js|cjs)$/.test(payload.diagnostic.testTargetPath) ||
         (payload.diagnostic.sourceTargetPath === undefined &&
          (payload.paths.length !== 1 || payload.paths[0] !== payload.diagnostic.testTargetPath)))) return "invalid_exact_test_target_path";
    if (payload.diagnostic.sourceTargetPath !== undefined &&
        (!payload.diagnostic.failureCodes?.includes("isolated_test_authoring_failed") ||
         typeof payload.diagnostic.sourceTargetPath !== "string" ||
         !isAllowedInspectionPath(payload.diagnostic.sourceTargetPath) || !/\.(?:mjs|js|cjs)$/.test(payload.diagnostic.sourceTargetPath) ||
         /\.test\.(?:mjs|js|cjs)$/.test(payload.diagnostic.sourceTargetPath) ||
         payload.paths.length !== 1 || payload.paths[0] !== payload.diagnostic.sourceTargetPath)) return "invalid_exact_test_source_target_path";
    if (payload.diagnostic.failureCodes?.includes("isolated_test_authoring_failed") &&
        payload.diagnostic.testTargetPath === undefined) return "missing_exact_test_target_path";
    return null;
  }
  if (actionType === "run_repository_tests") {
    if (keys.some(key => key !== "baseSha") || !SHA.test(payload.baseSha || "")) return "invalid_test_base_sha";
    return null;
  }
  if (keys.length !== 0) return "unexpected_action_payload_fields";
  return null;
}

export function validateGithubNativeTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)) return { valid: false, reason: "task_must_be_object" };
  if (task.schema_version !== 1) return { valid: false, reason: "unsupported_schema_version" };
  if (!ID.test(task.id || "") || !ID.test(task.idempotency_key || "")) return { valid: false, reason: "invalid_task_identity" };
  if (typeof task.title !== "string" || task.title.trim().length < 3 || task.title.length > 160) return { valid: false, reason: "invalid_task_title" };
  if (typeof task.objective !== "string" || task.objective.trim().length < 8 || task.objective.length > 800) return { valid: false, reason: "invalid_task_objective" };
  if (!SHA.test(task.base_sha || "")) return { valid: false, reason: "invalid_base_sha" };
  if (!TASK_ACTIONS.includes(task.action_type)) return { valid: false, reason: "action_not_allowlisted" };
  const payloadError = validatePayload(task.action_type, task.payload || {});
  if (payloadError) return { valid: false, reason: payloadError };
  if (task.action_type === "run_repository_tests" && task.payload.baseSha !== task.base_sha) return { valid: false, reason: "test_sha_mismatch" };
  if (task.requires_ai !== false || task.requires_d1 !== false) return { valid: false, reason: "quota_policy_violation" };
  if (typeof task.created_at !== "string" || !Number.isFinite(Date.parse(task.created_at))) {
    return { valid: false, reason: "invalid_task_created_at" };
  }
  if (!TASK_STATUSES.includes(task.status)) return { valid: false, reason: "invalid_task_status" };
  if (!Number.isSafeInteger(task.attempts) || task.attempts < 0 ||
      !Number.isSafeInteger(task.max_attempts) || task.max_attempts < 1 ||
      task.max_attempts > 3 || task.attempts > task.max_attempts) {
    return { valid: false, reason: "invalid_task_attempt_counters" };
  }
  if (task.status === "leased" && (
      task.attempts < 1 || typeof task.lease_token !== "string" || task.lease_token.length < 16 ||
      typeof task.lease_started_at !== "string" || !Number.isFinite(Date.parse(task.lease_started_at)) ||
      typeof task.lease_expires_at !== "string" || !Number.isFinite(Date.parse(task.lease_expires_at)))) {
    return { valid: false, reason: "invalid_task_lease_metadata" };
  }
  if (task.status !== "leased" &&
      (task.lease_token != null || task.lease_expires_at != null)) {
    return { valid: false, reason: "unexpected_task_lease_metadata" };
  }
  return { valid: true };
}

export function createGithubNativeTask(input = {}) {
  const task = {
    schema_version: 1,
    id: input.id || randomUUID(),
    idempotency_key: input.idempotency_key,
    title: input.title,
    objective: input.objective,
    action_type: input.action_type,
    payload: input.payload || {},
    base_sha: input.base_sha,
    requires_ai: false,
    requires_d1: false,
    created_at: input.created_at || new Date().toISOString(),
    status: "queued",
    attempts: 0,
    max_attempts: Number.isInteger(input.max_attempts) ? Math.min(3, Math.max(1, input.max_attempts)) : 3
  };
  const validation = validateGithubNativeTask(task);
  if (!validation.valid) throw new TypeError(validation.reason);
  return task;
}

function canonicalTaskIntent(task) {
  const normalize = value => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  };
  return JSON.stringify(normalize({
    title: task.title,
    objective: task.objective,
    action_type: task.action_type,
    payload: task.payload || {},
    base_sha: task.base_sha
  }));
}

export function enqueueGithubNativeTask(input) {
  ensureDirs();
  const task = input?.schema_version === 1 ? input : createGithubNativeTask(input);
  const validation = validateGithubNativeTask(task);
  if (!validation.valid) throw new TypeError(validation.reason);
  for (const status of TASK_STATUSES) {
    for (const path of taskFiles(status)) {
      const existing = readJson(path);
      if (!existing) continue;
      if (existing.idempotency_key === task.idempotency_key) {
        if (canonicalTaskIntent(existing) !== canonicalTaskIntent(task)) {
          throw new Error("task_idempotency_key_conflict");
        }
        return { created: false, duplicate: true, taskId: existing.id, status: existing.status, path };
      }
      if (existing.id === task.id) throw new Error("task_id_conflict");
    }
    for (const marker of taskLifecycleMarkers(status)) {
      const markerId = marker.name.slice(0, marker.name.indexOf(".json."));
      if (markerId === task.id) throw new Error("task_id_conflict");
      try {
        const historical = JSON.parse(readFileSync(marker.path, "utf8"));
        if (historical?.idempotency_key === task.idempotency_key) {
          throw new Error("task_idempotency_history_conflict");
        }
      } catch (error) {
        if (error?.message === "task_idempotency_history_conflict") throw error;
        // Corrupt/partial marker evidence still blocks ID reuse by filename.
      }
    }
  }
  const path = join(dir("queued"), task.id + ".json");
  if (existsSync(path)) throw new Error("task_id_conflict");
  writeAtomic(path, task);
  return { created: true, duplicate: false, taskId: task.id, status: "queued", path };
}

export function recoverExpiredGithubNativeTaskLeases({ now = Date.now() } = {}) {
  ensureDirs();
  const recovered = [];
  for (const path of taskFiles("leased")) {
    const task = readJson(path);
    if (!task) continue;
    const filenameId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
    // A process can stop after the queued file is renamed into leased/, but
    // before lease metadata is written. That is unclaimed queued work.
    if (task.status === "queued") {
      const queuedPath = join(dir("queued"), filenameId + ".json");
      const validation = validateGithubNativeTask(task);
      if (!validation.valid || task.id !== filenameId) {
        rejectInvalidTaskRecord(path, task,
          validation.valid ? "task_filename_identity_mismatch" : validation.reason, now);
        continue;
      }
      if (!existsSync(queuedPath)) {
        writeAtomic(queuedPath, task);
        retireWithMarker(path, ".recovered");
        recovered.push({ taskId: task.id, status: "queued_after_interrupted_claim" });
      } else {
        const queuedTask = readJson(queuedPath);
        const queuedValidation = queuedTask && validateGithubNativeTask(queuedTask);
        if (queuedValidation?.valid && queuedTask.id === task.id &&
            canonicalTaskIntent(queuedTask) === canonicalTaskIntent(task)) {
          retireWithMarker(path, ".recovered");
          recovered.push({ taskId: task.id, status: "duplicate_claim_snapshot_retired" });
        } else {
          retireWithMarker(path, ".recovery-conflict");
          recovered.push({ taskId: task.id, status: "conflicting_queued_snapshot_preserved" });
        }
      }
      continue;
    }
    const validation = validateGithubNativeTask(task);
    if (!validation.valid || task.id !== filenameId) {
      rejectInvalidTaskRecord(path, task, validation.valid ? "task_filename_identity_mismatch" : validation.reason, now);
      continue;
    }
    const terminalRecords = ["completed", "failed"].map(status => {
      const terminalPath = join(dir(status), task.id + ".json");
      if (!existsSync(terminalPath)) return null;
      const terminal = readJson(terminalPath);
      if (!terminal) return null;
      const terminalValidation = validateGithubNativeTask(terminal);
      return terminalValidation.valid && terminal.id === task.id && terminal.status === status &&
        canonicalTaskIntent(terminal) === canonicalTaskIntent(task)
        ? { path: terminalPath, status } : null;
    }).filter(Boolean);
    // Retire a lease only when a valid terminal record for this exact task
    // exists. A corrupt or mismatched file must not erase recoverable work.
    if (terminalRecords.length === 1) {
      retireWithMarker(path, ".terminal-reconciled");
      continue;
    }
    if (terminalRecords.length > 1) {
      // Conflicting completed/failed records are ambiguous; preserve the lease
      // for manual reconciliation rather than silently choosing a winner.
      retireWithMarker(path, ".recovery-conflict");
      recovered.push({ taskId: task.id, status: "conflicting_terminal_records_preserved" });
      continue;
    }
    const expiry = Date.parse(task.lease_expires_at || "");
    const leaseIsValid = typeof task.lease_token === "string" && task.lease_token.length > 0 &&
      Number.isFinite(expiry) && expiry > now;
    if (leaseIsValid) continue;
    const nextStatus = task.attempts >= task.max_attempts ? "failed" : "queued";
    const next = {
      ...task, status: nextStatus,
      last_error_code: task.lease_token ? "lease_expired" : "incomplete_claim_recovered",
      lease_token: null, lease_expires_at: null
    };
    const destination = join(dir(nextStatus), task.id + ".json");
    if (existsSync(destination)) {
      // Recovery may have committed the destination and then been interrupted
      // before retiring this lease. Identical task intent is a completed
      // idempotent recovery, not a conflict; divergent intent remains preserved.
      const existing = readJson(destination);
      const existingValidation = existing && validateGithubNativeTask(existing);
      if (existingValidation?.valid && existing.id === task.id &&
          existing.status === nextStatus &&
          canonicalTaskIntent(existing) === canonicalTaskIntent(next)) {
        retireWithMarker(path, ".recovered");
        recovered.push({ taskId: task.id, status: "duplicate_recovery_snapshot_retired" });
        continue;
      }
      retireWithMarker(path, ".recovery-conflict");
      recovered.push({ taskId: task.id, status: "conflict_preserved_existing" });
      continue;
    }
    writeAtomic(destination, next);
    retireWithMarker(path, ".recovered");
    recovered.push({ taskId: task.id, status: nextStatus });
  }
  return recovered;
}

export function claimNextGithubNativeTask({ now = Date.now(), leaseMs = 10 * 60 * 1000, baseSha = "", preferredTaskId = "" } = {}) {
  ensureDirs();
  recoverExpiredGithubNativeTaskLeases({ now });
  if (baseSha && !SHA.test(baseSha)) throw new TypeError("invalid_checked_out_base_sha");
  if (SHA.test(baseSha)) {
    // Old-base tasks must never sit ahead of the current run and consume its
    // single execution slot. Retire them before claiming current-SHA work.
    for (const path of taskFiles("queued")) {
      const task = readJson(path);
      if (!task) continue;
      const validation = validateGithubNativeTask(task);
      const filenameId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
      if (!validation.valid || task.id !== filenameId) {
        rejectInvalidTaskRecord(path, task,
          validation.valid ? "task_filename_identity_mismatch" : validation.reason, now);
        continue;
      }
      if (task.base_sha === baseSha) continue;
      const failedPath = join(dir("failed"), task.id + ".json");
      if (!existsSync(failedPath)) writeAtomic(failedPath, {
        ...task, status: "failed", last_error_code: "stale_task_base_sha",
        finished_at: new Date(now).toISOString()
      });
      retireWithMarker(path, ".stale");
    }
  }
  const queuedPaths = taskFiles("queued");
  const preferredPath = typeof preferredTaskId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(preferredTaskId)
    ? queuedPaths.find(path => path.slice(path.lastIndexOf("/") + 1) === preferredTaskId + ".json") : null;
  const orderedPaths = preferredPath
    ? [preferredPath, ...queuedPaths.filter(path => path !== preferredPath)]
    : queuedPaths;
  for (const path of orderedPaths) {
    const task = readJson(path);
    if (!task) continue;
    const validation = validateGithubNativeTask(task);
    const filenameId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
    if (!validation.valid || task.id !== filenameId) {
      rejectInvalidTaskRecord(path, task, validation.valid ? "task_filename_identity_mismatch" : validation.reason, now);
      continue;
    }
    // Recovery may have persisted the queued copy immediately before a runner
    // stopped. Validate the ID before using it to construct a lease path.
    if (existsSync(join(dir("leased"), task.id + ".json"))) continue;
    const leased = {
      ...task, status: "leased", attempts: task.attempts + 1,
      lease_token: randomUUID(), lease_started_at: new Date(now).toISOString(),
      lease_expires_at: new Date(now + Math.max(30_000, Math.min(leaseMs, 30 * 60 * 1000))).toISOString()
    };
    const destination = join(dir("leased"), task.id + ".json");
    try {
      renameSync(path, destination);
      writeAtomic(destination, leased);
      return { task: leased, lease_token: leased.lease_token };
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "EEXIST") continue;
      throw error;
    }
  }
  return null;
}

function finishGithubNativeTask(taskId, leaseToken, status, result = {}) {
  if (!ID.test(taskId || "") || typeof leaseToken !== "string" || !leaseToken) throw new TypeError("invalid_lease_identity");
  ensureDirs();
  const path = join(dir("leased"), taskId + ".json");
  if (!existsSync(path)) return { updated: false, reason: "lease_not_found" };
  const task = readJson(path);
  if (!task) return { updated: false, reason: "lease_corrupt_quarantined" };
  if (task.lease_token !== leaseToken) return { updated: false, reason: "lease_token_mismatch" };
  const safeResult = JSON.parse(JSON.stringify(result));
  if (JSON.stringify(safeResult).length > 20_000) throw new TypeError("task_result_too_large");
  const completed = {
    ...task, status, result: safeResult, finished_at: new Date().toISOString(),
    lease_token: null, lease_expires_at: null
  };
  const destination = join(dir(status), taskId + ".json");
  if (existsSync(destination)) {
    const existing = readJson(destination);
    const existingValidation = existing && validateGithubNativeTask(existing);
    if (existingValidation?.valid && existing.id === taskId && existing.status === status &&
        canonicalTaskIntent(existing) === canonicalTaskIntent(task)) {
      retireWithMarker(path, ".finished");
      return { updated: true, already_finished: true, taskId, status, path: destination };
    }
    return { updated: false, reason: "terminal_task_record_conflict", taskId, status };
  }
  writeAtomic(destination, completed);
  retireWithMarker(path, ".finished");
  return { updated: true, taskId, status, path: destination };
}

export function completeGithubNativeTask(taskId, leaseToken, result) {
  if (!result || typeof result !== "object" || result.success !== true || result.evidence?.verified !== true) {
    throw new TypeError("completion_requires_verified_success_evidence");
  }
  return finishGithubNativeTask(taskId, leaseToken, "completed", result);
}

export function failGithubNativeTask(taskId, leaseToken, errorCode, detail = "") {
  if (!/^[a-z0-9_]{1,80}$/.test(errorCode || "")) throw new TypeError("invalid_error_code");
  return finishGithubNativeTask(taskId, leaseToken, "failed", {
    success: false, error_code: errorCode, detail: String(detail).slice(0, 500)
  });
}

export function githubNativeTaskQueueSummary() {
  ensureDirs();
  return Object.fromEntries(TASK_STATUSES.map(status => [status, taskFiles(status).length]));
}
