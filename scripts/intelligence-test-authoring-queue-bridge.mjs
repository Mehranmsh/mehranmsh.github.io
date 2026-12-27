/**
 * Promote one durable self-evolution test-coverage mission into its isolated
 * authoring queue. This is a queue bridge only; it never calls AI or applies patches.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isAllowedTestAuthoringTarget, isAllowedTestAuthoringSource } from "./intelligence-patch-policy.mjs";
import { hasTestableExports } from "./intelligence-patch-generation-service.mjs";

export const TEST_AUTHORING_QUEUE_SCHEMA = 1;
const MAX_QUEUE_ITEMS = 100;
const MAX_HISTORY_ITEMS = 250;
const TERMINAL_STATUSES = new Set(["completed", "failed", "superseded"]);
const RETRYABLE_TEST_AUTHORING_FAILURES = new Set([
  "ai_model_request_failed", "model_request_failed", "model_output_not_json",
  "ai_provider_error", "ai_worker_unreachable",
  "isolated_new_test_not_verified_pass", "isolated_test_suite_not_verified_pass",
  "isolated_test_suite_failed",
  "generated_test_contract_invalid"
]);

function readSafeTestAuthoringSource(sourcePath) {
  if (typeof sourcePath !== "string" || !isAllowedTestAuthoringSource(sourcePath)) return null;
  try {
    const root = realpathSync(process.cwd());
    const absolute = join(root, sourcePath);
    const stat = lstatSync(absolute);
    const real = realpathSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink() || !real.startsWith(root + sep)) return null;
    const source = readFileSync(real, "utf8");
    if (Buffer.byteLength(source, "utf8") > 512 * 1024) return null;
    return source;
  } catch {
    return null;
  }
}

function isDeterministicStaticJavaScriptMission(mission, currentBaseSha) {
  if (!mission || mission.executable !== false ||
      !["awaiting_ai_quota", "awaiting_execution", "queued"].includes(mission.status) ||
      !["ai_assisted", "deterministic_static_source_contract"].includes(mission.lane) ||
      mission.baseSha !== currentBaseSha) return false;
  if (mission.lane === "ai_assisted" && mission.requiresAI !== true) return false;
  if (mission.lane === "deterministic_static_source_contract" &&
      (mission.requiresAI !== false || mission.deterministicStaticSourceContract !== true)) return false;
  const sourcePath = mission.sourcePath;
  const targetPath = mission.targetPath;
  if (typeof sourcePath !== "string" || !sourcePath.endsWith(".mjs") ||
      targetPath !== sourcePath.replace(/\.mjs$/, ".test.mjs") ||
      !isAllowedTestAuthoringTarget(targetPath)) return false;
  const source = readSafeTestAuthoringSource(sourcePath);
  return source !== null && !hasTestableExports(source);
}

function reclassifyDeterministicStaticJavaScriptMission(mission, currentBaseSha) {
  if (!isDeterministicStaticJavaScriptMission(mission, currentBaseSha)) return false;
  let changed = false;
  if (mission.lane !== "deterministic_static_source_contract") changed = true;
  if (mission.requiresAI !== false) changed = true;
  if (mission.deterministicStaticSourceContract !== true) changed = true;
  if (mission.authoringMode !== "deterministic_static_source_contract") changed = true;
  if (mission.reason !== "non_exporting_source_uses_deterministic_static_contract_no_ai") changed = true;
  if (mission.status === "awaiting_ai_quota") {
    mission.status = "awaiting_execution";
    changed = true;
  }
  mission.lane = "deterministic_static_source_contract";
  mission.requiresAI = false;
  mission.deterministicStaticSourceContract = true;
  mission.authoringMode = "deterministic_static_source_contract";
  mission.reason = "non_exporting_source_uses_deterministic_static_contract_no_ai";
  return changed;
}


export function compactTestAuthoringQueue(queue) {
  if (!queue || !Array.isArray(queue.missions)) throw new Error("test_authoring_queue_invalid");
  const history = Array.isArray(queue.history) ? queue.history : [];
  const active = [];
  const terminal = [];
  for (const item of queue.missions) (TERMINAL_STATUSES.has(item?.status) ? terminal : active).push(item);
  const activeIds = new Set(active.map(item => item?.missionId).filter(id => typeof id === "string" && id));
  const combined = [...history.filter(item => !activeIds.has(item?.missionId)), ...terminal];
  const byId = new Map();
  for (const item of combined) {
    const id = item?.missionId;
    if (typeof id === "string" && id) byId.set(id, item);
  }
  queue.missions = active;
  queue.history = [...byId.values()].slice(-MAX_HISTORY_ITEMS);
  return queue;
}

export function persistTestAuthoringQueueAtomically(queuePath, queue) {
  mkdirSync(dirname(queuePath), { recursive: true });
  const temporaryDir = mkdtempSync(queuePath + ".tmp-");
  const temporaryPath = temporaryDir + "/queue.json";
  try {
    writeFileSync(temporaryPath, JSON.stringify(queue, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, queuePath);
  } finally {
    // Cleanup is secondary to the atomic rename and must not report a committed write as failed.
    try { rmSync(temporaryDir, { recursive: true, force: true }); } catch {}
  }
}

export function reconcileTestAuthoringMissionStatuses(missionState, queue, reconciledAt = new Date().toISOString(), currentBaseSha = "") {
  if (!missionState || !Array.isArray(missionState.missions) || !queue || !Array.isArray(queue.missions)) {
    throw new Error("test_authoring_cross_store_state_invalid");
  }
  const queueRecords = [...(Array.isArray(queue.history) ? queue.history : []), ...queue.missions];
  const byId = new Map(queueRecords
    .filter(item => item && typeof item.missionId === "string")
    .map(item => [item.missionId, item]));
  let changed = 0;
  for (const mission of missionState.missions) {
    if (!mission || typeof mission.id !== "string") continue;
    const record = byId.get(mission.id);
    if (!record) continue;
    if (typeof record.aiRequired === "boolean") mission.requiresAI = record.aiRequired;
    if (typeof record.aiQuotaConsumed === "boolean") mission.aiQuotaConsumed = record.aiQuotaConsumed;
    if (typeof record.authoringMode === "string") mission.authoringMode = record.authoringMode;
    // Permit one bounded retry for known transient failures on the same immutable
    // base. Remove the failed history record before re-enqueue to preserve unique IDs.
    const retryError = String(record.lastError || mission.queueLastError || "").split(":", 1)[0];
    const retryCount = Number.isSafeInteger(mission.retryCount) ? mission.retryCount : 0;
    if (["awaiting_ai_quota", "awaiting_execution"].includes(mission.status) && record.status === "failed" &&
        /^[a-f0-9]{40}$/.test(String(currentBaseSha || "")) && mission.baseSha === currentBaseSha &&
        RETRYABLE_TEST_AUTHORING_FAILURES.has(retryError) && retryCount < 1) {
      if (record.backlogId !== mission.backlogId ||
          record.baseSha !== mission.baseSha ||
          record.targetPath !== mission.targetPath) {
        throw new Error("test_authoring_retry_identity_mismatch");
      }
      queue.missions = queue.missions.filter(item => item?.missionId !== mission.id);
      queue.history = (Array.isArray(queue.history) ? queue.history : [])
        .filter(item => item?.missionId !== mission.id);
      mission.retryCount = retryCount + 1;
      delete mission.queueStatus;
      delete mission.queueLastError;
      delete mission.queueLastDiagnostics;
      mission.retryPreparedAt = reconciledAt;
      queue.updatedAt = reconciledAt;
      changed++;
      continue;
    }
    // An invalid lease cannot pass the executor's lease fence. Release it only
    // when the queue record's immutable identity exactly matches durable mission
    // state; otherwise retain quarantine and fail closed.
    if (record.status === "leased") {
      const startedAt = Date.parse(record.leaseStartedAt || "");
      const expiresAt = Date.parse(record.leaseExpiresAt || "");
      const validLeaseEvidence = typeof record.leaseToken === "string" && record.leaseToken.length >= 20 &&
        typeof record.leaseRunId === "string" && !!record.leaseRunId &&
        Number.isFinite(startedAt) && Number.isFinite(expiresAt) && expiresAt > startedAt &&
        /^[a-f0-9]{40}$/.test(String(record.baseSha || ""));
      const identityMatches = record.backlogId === mission.backlogId &&
        record.baseSha === mission.baseSha && record.targetPath === mission.targetPath &&
        /^[a-f0-9]{40}$/.test(String(mission.baseSha || ""));
      if (!validLeaseEvidence && identityMatches && !TERMINAL_STATUSES.has(mission.status)) {
        record.status = "queued";
        record.leaseToken = null;
        record.leaseRunId = null;
        record.leaseStartedAt = null;
        record.leaseExpiresAt = null;
        record.reconciliationRequired = false;
        record.lastReconcileError = null;
        record.lastError = "invalid_lease_recovered_to_queue";
        record.recoveredInvalidLeaseAt = reconciledAt;
        record.updatedAt = reconciledAt;
        queue.updatedAt = reconciledAt;
      }
    }
    // A terminal mission is authoritative over any stale executor record.
    // This retires failed/leased/awaiting_merge remnants when a plan was superseded,
    // while active missions still inherit terminal execution outcomes below.
    const terminalMission = TERMINAL_STATUSES.has(mission.status);
    if (terminalMission && record.status !== mission.status) {
      record.status = mission.status;
      record.updatedAt = reconciledAt;
      record.finishedAt = String(mission.finishedAt || mission.supersededAt || record.finishedAt || reconciledAt);
      record.leaseToken = null;
      record.leaseRunId = null;
      record.leaseStartedAt = null;
      record.leaseExpiresAt = null;
      if (mission.status === "failed" && typeof mission.queueLastError === "string") {
        record.lastError = mission.queueLastError.slice(0, 160);
      }
      queue.updatedAt = reconciledAt;
    }
    const observedStatus = ["queued", "leased", "awaiting_merge", "completed", "failed", "superseded"].includes(record.status)
      ? record.status : null;
    if (!observedStatus) continue;
    // A stale active queue snapshot must never roll a terminal mission backwards.
    if (terminalMission && observedStatus !== mission.status) continue;
    const nextStatus = observedStatus;
    const metadata = {
      queueStatus: nextStatus,
      queueUpdatedAt: String(record.updatedAt || record.finishedAt || reconciledAt).slice(0, 40),
      ...(typeof record.lastError === "string" ? { queueLastError: record.lastError.slice(0, 160) } : {}),
      ...(record.lastDiagnostics && typeof record.lastDiagnostics === "object" && !Array.isArray(record.lastDiagnostics) && JSON.stringify(record.lastDiagnostics).length <= 12000 ? { queueLastDiagnostics: record.lastDiagnostics } : {}),
      ...(typeof record.baseSha === "string" ? { queueBaseSha: record.baseSha } : {}),
      ...(Number.isSafeInteger(record.attempts) ? { queueAttempts: record.attempts } : {}),
      ...(typeof record.prUrl === "string" ? { prUrl: record.prUrl } : {}),
      ...(Number.isSafeInteger(record.prNumber) ? { prNumber: record.prNumber } : {}),
      ...(typeof record.finishedAt === "string" ? { finishedAt: record.finishedAt } : {})
    };
    const statusChanged = mission.status !== "superseded" && mission.status !== nextStatus;
    const metadataChanged = Object.entries(metadata).some(([key, value]) => mission[key] !== value);
    if (!statusChanged && !metadataChanged) continue;
    if (statusChanged) mission.status = nextStatus;
    Object.assign(mission, metadata);
    mission.reconciledAt = reconciledAt;
    changed++;
  }
  compactTestAuthoringQueue(queue);
  if (changed) missionState.updatedAt = reconciledAt;
  return { changed, matched: byId.size };
}

export function validateTestAuthoringQueueIdentityUniqueness(queue) {
  if (!queue || queue.schemaVersion !== 1 || !Array.isArray(queue.missions) ||
      (queue.history !== undefined && !Array.isArray(queue.history))) {
    return { valid: false, reason: "test_authoring_queue_invalid" };
  }
  const seen = new Set();
  for (const record of [...queue.missions, ...(queue.history || [])]) {
    if (!record || typeof record.missionId !== "string" || !record.missionId || seen.has(record.missionId)) {
      return { valid: false, reason: "test_authoring_duplicate_or_invalid_queue_id" };
    }
    seen.add(record.missionId);
  }
  return { valid: true };
}

export function validateTestAuthoringCrossStoreState(missionState, queue) {
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions) ||
      !queue || queue.schemaVersion !== 1 || !Array.isArray(queue.missions) ||
      (queue.history !== undefined && !Array.isArray(queue.history))) {
    return { valid: false, reason: "test_authoring_cross_store_state_invalid" };
  }
  const identityCheck = validateTestAuthoringQueueIdentityUniqueness(queue);
  if (!identityCheck.valid) return identityCheck;
  const missionIds = new Set();
  for (const mission of missionState.missions) {
    if (!mission || typeof mission.id !== "string" || !mission.id || missionIds.has(mission.id)) {
      return { valid: false, reason: "test_authoring_duplicate_or_invalid_mission_id" };
    }
    missionIds.add(mission.id);
  }
  const records = [...(queue.history || []), ...queue.missions];
  const byId = new Map();
  for (const record of records) {
    if (!record || typeof record.missionId !== "string" || byId.has(record.missionId)) {
      return { valid: false, reason: "test_authoring_cross_store_duplicate_or_invalid_queue_id" };
    }
    byId.set(record.missionId, record);
  }
  const missionById = new Map(missionState.missions.map(mission => [mission.id, mission]));
  for (const record of queue.missions) {
    const mission = missionById.get(record?.missionId);
    if (!mission) {
      return { valid: false, reason: "test_authoring_active_queue_orphan", missionId: record?.missionId };
    }
    if (record.backlogId !== mission.backlogId ||
        record.baseSha !== mission.baseSha ||
        record.targetPath !== mission.targetPath) {
      return { valid: false, reason: "test_authoring_active_queue_identity_mismatch", missionId: record.missionId };
    }
  }
  for (const mission of missionState.missions) {
    if (!mission || typeof mission.id !== "string") continue;
    const record = byId.get(mission.id);
    if (!record) continue;
    if (TERMINAL_STATUSES.has(mission.status) && record.status !== mission.status) {
      return { valid: false, reason: "test_authoring_terminal_mission_queue_mismatch", missionId: mission.id };
    }
    if (mission.status === "queued" && record.status !== "queued") {
      return { valid: false, reason: "test_authoring_active_mission_queue_mismatch", missionId: mission.id };
    }
    if (mission.status === "leased" && record.status !== "leased") {
      return { valid: false, reason: "test_authoring_active_mission_queue_mismatch", missionId: mission.id };
    }
    if (record.status === "leased") {
      const startedAt = Date.parse(record.leaseStartedAt || "");
      const expiresAt = Date.parse(record.leaseExpiresAt || "");
      const validLeaseEvidence = typeof record.leaseToken === "string" && record.leaseToken.length >= 20 &&
        typeof record.leaseRunId === "string" && !!record.leaseRunId &&
        Number.isFinite(startedAt) && Number.isFinite(expiresAt) && expiresAt > startedAt &&
        /^[a-f0-9]{40}$/.test(String(record.baseSha || ""));
      const quarantinedInvalidLease = record.reconciliationRequired === true &&
        record.lastReconcileError === "lease_evidence_invalid";
      if (!validLeaseEvidence && !quarantinedInvalidLease) {
        return { valid: false, reason: "test_authoring_lease_evidence_invalid", missionId: record.missionId };
      }
    }
    if (mission.status === "awaiting_merge" && record.status !== "awaiting_merge") {
      return { valid: false, reason: "test_authoring_active_mission_queue_mismatch", missionId: mission.id };
    }
  }
  return { valid: true };
}

export function persistSelfEvolutionMissionStateAtomically(statePath, missionState) {
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions) ||
      missionState.missions.length > 250) throw new Error("self_evolution_mission_state_invalid");
  mkdirSync(dirname(statePath), { recursive: true });
  const temporaryDir = mkdtempSync(statePath + ".tmp-");
  const temporaryPath = temporaryDir + "/missions.json";
  try {
    writeFileSync(temporaryPath, JSON.stringify(missionState, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, statePath);
  } finally {
    // Cleanup is secondary to the atomic rename and must not report a committed write as failed.
    try { rmSync(temporaryDir, { recursive: true, force: true }); } catch {}
  }
}

export function readTestAuthoringQueue(queuePath) {
  if (!existsSync(queuePath)) return { schemaVersion: TEST_AUTHORING_QUEUE_SCHEMA, missions: [] };
  const state = JSON.parse(readFileSync(queuePath, "utf8"));
  if (!state || state.schemaVersion !== TEST_AUTHORING_QUEUE_SCHEMA || !Array.isArray(state.missions) ||
      state.missions.length > MAX_QUEUE_ITEMS + MAX_HISTORY_ITEMS ||
      (state.history !== undefined && (!Array.isArray(state.history) || state.history.length > MAX_HISTORY_ITEMS))) {
    throw new Error("test_authoring_queue_invalid");
  }
  const identityCheck = validateTestAuthoringQueueIdentityUniqueness(state);
  if (!identityCheck.valid) throw new Error(identityCheck.reason);
  compactTestAuthoringQueue(state);
  if (state.missions.length > MAX_QUEUE_ITEMS) throw new Error("test_authoring_active_queue_full");
  return state;
}

export function enqueueNextTestAuthoringMission({ missionState, queuePath, currentBaseSha, queuedAt = new Date().toISOString() } = {}) {
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
    throw new Error("self_evolution_mission_state_invalid");
  }
  if (typeof queuePath !== "string" || !queuePath) throw new TypeError("queue_path_required");
  if (!/^[a-f0-9]{40}$/.test(String(currentBaseSha || ""))) throw new Error("current_base_sha_invalid");

  const queue = readTestAuthoringQueue(queuePath);
  reconcileTestAuthoringMissionStatuses(missionState, queue, queuedAt, currentBaseSha);

  // Reclassify non-exporting JavaScript modules into a deterministic static
  // source-contract lane. This is source inspection only: no AI call or patch.
  const missionById = new Map(missionState.missions.map(mission => [mission?.id, mission]));
  let reclassified = 0;
  for (const item of queue.missions) {
    const mission = missionById.get(item?.missionId);
    if (!isDeterministicStaticJavaScriptMission(mission, currentBaseSha)) continue;
    const missionChanged = reclassifyDeterministicStaticJavaScriptMission(mission, currentBaseSha);
    const itemChanged = item.lane !== mission.lane || item.requiresAI !== false ||
      item.aiRequired !== false || item.authoringMode !== mission.authoringMode ||
      item.sourcePath !== mission.sourcePath;
    if (itemChanged) {
      item.lane = mission.lane;
      item.requiresAI = false;
      item.aiRequired = false;
      item.authoringMode = mission.authoringMode;
      item.sourcePath = mission.sourcePath;
      item.updatedAt = queuedAt;
      queue.updatedAt = queuedAt;
    }
    if (missionChanged || itemChanged) reclassified++;
  }
  const queuedMissionIds = new Set(queue.missions.map(item => item?.missionId).filter(Boolean));
  for (const mission of missionState.missions) {
    if (queuedMissionIds.has(mission?.id)) continue;
    if (reclassifyDeterministicStaticJavaScriptMission(mission, currentBaseSha)) reclassified++;
  }

  const reconciledState = validateTestAuthoringCrossStoreState(missionState, queue);
  if (!reconciledState.valid) throw new Error(reconciledState.reason);
  const queuedIds = new Set([...queue.missions, ...(queue.history || [])].map(item => item?.missionId).filter(Boolean));
  const candidate = missionState.missions.find(mission =>
    mission && (
      (mission.status === "awaiting_ai_quota" && mission.lane === "ai_assisted" && mission.requiresAI === true) ||
      (mission.status === "awaiting_execution" && mission.lane === "deterministic_python_static_contract" &&
        mission.requiresAI === false && mission.deterministicPythonStaticContract === true &&
        typeof mission.sourcePath === "string" && isAllowedTestAuthoringSource(mission.sourcePath) &&
        mission.sourcePath.endsWith(".py") && typeof mission.targetPath === "string" &&
        mission.targetPath.endsWith(".py") &&
        mission.targetPath === mission.sourcePath.slice(0, mission.sourcePath.lastIndexOf("/") + 1) +
          "test_" + mission.sourcePath.slice(mission.sourcePath.lastIndexOf("/") + 1).replace(/-/g, "_")) ||
      (mission.status === "awaiting_execution" && mission.lane === "deterministic_static_source_contract" &&
        mission.requiresAI === false && mission.deterministicStaticSourceContract === true &&
        typeof mission.sourcePath === "string" && isAllowedTestAuthoringSource(mission.sourcePath) &&
        mission.sourcePath.endsWith(".mjs") && mission.targetPath === mission.sourcePath.replace(/\.mjs$/, ".test.mjs") &&
        isDeterministicStaticJavaScriptMission(mission, currentBaseSha))
    ) &&
    mission.executable === false &&
    /^test_coverage_[a-f0-9]{12}$/.test(String(mission.backlogId || "")) &&
    /^[a-f0-9]{40}$/.test(String(mission.baseSha || "")) &&
    mission.baseSha === currentBaseSha &&
    isAllowedTestAuthoringTarget(mission.targetPath) &&
    !queuedIds.has(mission.id)
  );

  if (!candidate) {
    const finalState = validateTestAuthoringCrossStoreState(missionState, queue);
    if (!finalState.valid) throw new Error(finalState.reason);
    persistTestAuthoringQueueAtomically(queuePath, queue);
    return { enqueued: false, reason: "no_current_eligible_test_authoring_mission", queued: queue.missions.length, reclassified };
  }
  if (queue.missions.length >= MAX_QUEUE_ITEMS) {
    persistTestAuthoringQueueAtomically(queuePath, queue);
    return { enqueued: false, reason: "test_authoring_queue_full", queued: queue.missions.length, reclassified };
  }

  const item = {
    missionId: candidate.id,
    backlogId: candidate.backlogId,
    baseSha: currentBaseSha,
    targetPath: candidate.targetPath,
    objective: String(candidate.objective || "").slice(0, 300),
    evidence: String(candidate.evidence || "").slice(0, 300),
    priority: String(candidate.priority || "low"),
    lane: String(candidate.lane || "ai_assisted"),
    requiresAI: candidate.requiresAI === true,
    aiRequired: candidate.requiresAI === true,
    ...(typeof candidate.sourcePath === "string" ? { sourcePath: candidate.sourcePath } : {}),
    ...(typeof candidate.authoringMode === "string" ? { authoringMode: candidate.authoringMode } : {}),
    status: "queued",
    attempts: 0,
    queuedAt
  };
  const next = { schemaVersion: TEST_AUTHORING_QUEUE_SCHEMA, updatedAt: queuedAt, missions: [...queue.missions, item], history: queue.history || [] };
  // Keep the durable mission snapshot aligned with the queue snapshot. The CLI
  // persists missionState after this function returns; if it crashes between
  // the two writes, the next reconciliation can recover from the queue record.
  candidate.status = "queued";
  candidate.queueStatus = "queued";
  candidate.queueUpdatedAt = queuedAt;
  candidate.queueBaseSha = currentBaseSha;
  candidate.queueAttempts = 0;
  candidate.reconciledAt = queuedAt;
  const nextState = validateTestAuthoringCrossStoreState(missionState, next);
  if (!nextState.valid) throw new Error(nextState.reason);
  persistTestAuthoringQueueAtomically(queuePath, next);
  return { enqueued: true, missionId: item.missionId, targetPath: item.targetPath, queued: next.missions.length, reclassified };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const get = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : ""; };
  const statePath = get("--state");
  const queuePath = get("--queue");
  const baseSha = get("--base-sha");
  if (!statePath || !queuePath || !baseSha) throw new Error("usage: node intelligence-test-authoring-queue-bridge.mjs --state FILE --queue FILE --base-sha SHA");
  const missionState = JSON.parse(readFileSync(statePath, "utf8"));
  const result = enqueueNextTestAuthoringMission({ missionState, queuePath, currentBaseSha: baseSha });
  persistSelfEvolutionMissionStateAtomically(statePath, missionState);
  process.stdout.write(JSON.stringify(result) + "\n");
}
