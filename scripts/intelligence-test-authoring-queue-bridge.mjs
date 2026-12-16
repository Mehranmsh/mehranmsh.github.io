/**
 * Promote one durable self-evolution test-coverage mission into its isolated
 * authoring queue. This is a queue bridge only; it never calls AI or applies patches.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const SOURCE_PATH_PATTERN = /^scripts\/[A-Za-z0-9._/-]+\.(?:mjs|js)$/;

function resolveMissionSourcePath(mission) {
  const explicit = String(mission.sourcePath || "").trim();
  if (SOURCE_PATH_PATTERN.test(explicit) && !explicit.split("/").includes("..")) return explicit;
  const text = `${mission.objective || ""} ${mission.evidence || ""}`;
  const match = text.match(/scripts\/[A-Za-z0-9._/-]+\.(?:mjs|js)/);
  const candidate = match?.[0] || "";
  return SOURCE_PATH_PATTERN.test(candidate) && !candidate.split("/").includes("..") ? candidate : "";
}

import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { isAllowedTestAuthoringTarget } from "./intelligence-patch-policy.mjs";

export const TEST_AUTHORING_QUEUE_SCHEMA = 1;
const MAX_QUEUE_ITEMS = 100;

export function readTestAuthoringQueue(queuePath) {
  if (!existsSync(queuePath)) return { schemaVersion: TEST_AUTHORING_QUEUE_SCHEMA, missions: [] };
  const state = JSON.parse(readFileSync(queuePath, "utf8"));
  if (!state || state.schemaVersion !== TEST_AUTHORING_QUEUE_SCHEMA || !Array.isArray(state.missions) ||
      state.missions.length > MAX_QUEUE_ITEMS) throw new Error("test_authoring_queue_invalid");
  return state;
}

function persistQueue(queue, queuePath, queuedAt, result) {
  queue.updatedAt = queuedAt;
  mkdirSync(dirname(queuePath), { recursive: true });
  const temporaryPath = queuePath + ".tmp";
  writeFileSync(temporaryPath, JSON.stringify(queue, null, 2) + "\n");
  renameSync(temporaryPath, queuePath);
  return result;
}

function isRecoverableIsolatedTestFailure(existing) {
  return Boolean(existing && existing.status === "failed" &&
    existing.lastError === "isolated_test_suite_not_verified_pass" &&
    (!Number.isSafeInteger(existing.testFailureRetries) || existing.testFailureRetries < 1) &&
    existing.lastDiagnostics && typeof existing.lastDiagnostics === "object");
}

export function enqueueNextTestAuthoringMission({ missionState, queuePath, currentBaseSha, queuedAt = new Date().toISOString(), sourceExists = existsSync } = {}) {
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
    throw new Error("self_evolution_mission_state_invalid");
  }
  if (typeof queuePath !== "string" || !queuePath) throw new TypeError("queue_path_required");
  if (!/^[a-f0-9]{40}$/.test(String(currentBaseSha || ""))) throw new Error("current_base_sha_invalid");

  const queue = readTestAuthoringQueue(queuePath);
  const candidate = missionState.missions.find(mission => {
    if (!mission || mission.status !== "awaiting_ai_quota" ||
        mission.lane !== "ai_assisted" || mission.requiresAI !== true ||
        mission.executable !== false ||
        !/^test_coverage_[a-f0-9]{12}$/.test(String(mission.backlogId || "")) ||
        !/^[a-f0-9]{40}$/.test(String(mission.baseSha || ""))) return false;
    const sourcePath = resolveMissionSourcePath(mission);
    const targetPath = String(mission.targetPath || (sourcePath ? sourcePath.replace(/\.(mjs|js)$/, (_, ext) => ext === "py" ? ".test.py" : ".test.mjs") : ""));
    const existing = queue.missions.find(item => (item?.missionId || item?.id) === mission.id);
    return Boolean(sourcePath && sourceExists(sourcePath) &&
      targetPath === sourcePath.replace(/\.(mjs|js)$/, ".test.mjs") &&
      isAllowedTestAuthoringTarget(targetPath) &&
      (!existing || isRecoverableIsolatedTestFailure(existing)));
  });

  if (!candidate) return { enqueued: false, reason: "no_revalidated_test_authoring_mission", queued: queue.missions.length };
  const sourcePath = resolveMissionSourcePath(candidate);
  const targetPath = sourcePath.replace(/\.(mjs|js)$/, (_, ext) => ext === "py" ? ".test.py" : ".test.mjs");
  const refreshedFromBaseSha = candidate.baseSha === currentBaseSha ? "" : candidate.baseSha;
  const existing = queue.missions.find(item => (item?.missionId || item?.id) === candidate.id);
  if (existing) {
    const recoverableFailure = isRecoverableIsolatedTestFailure(existing);
    if (!recoverableFailure) {
      return { enqueued: false, reason: "mission_already_recorded", queued: queue.missions.length };
    }
    // A previous executor version marked this transient isolated-test failure terminal.
    // Requeue exactly once with its sanitized diagnostics so the next AI proposal fixes it.
    const previousBaseSha = existing.baseSha || "";
    existing.status = "queued";
    existing.baseSha = currentBaseSha;
    existing.sourcePath = sourcePath;
    if (previousBaseSha && previousBaseSha !== currentBaseSha) existing.refreshedFromBaseSha = previousBaseSha;
    existing.updatedAt = queuedAt;
    existing.queuedAt = queuedAt;
    existing.testFailureRetries = 1;
    delete existing.finishedAt;
    existing.targetPath = targetPath;
    return persistQueue(queue, queuePath, queuedAt, {
      enqueued: true, recovered: true, refreshed: Boolean(refreshedFromBaseSha), missionId: existing.missionId,
      targetPath, queued: queue.missions.length
    });
  }
  if (queue.missions.length >= MAX_QUEUE_ITEMS) return { enqueued: false, reason: "test_authoring_queue_full", queued: queue.missions.length };

  const item = {
    missionId: candidate.id,
    backlogId: candidate.backlogId,
    baseSha: currentBaseSha,
    sourcePath,
    ...(refreshedFromBaseSha ? { refreshedFromBaseSha } : {}),
    targetPath,
    objective: String(candidate.objective || "").slice(0, 300),
    evidence: String(candidate.evidence || "").slice(0, 300),
    priority: String(candidate.priority || "low"),
    status: "queued",
    attempts: 0,
    queuedAt
  };
  const next = { schemaVersion: TEST_AUTHORING_QUEUE_SCHEMA, updatedAt: queuedAt, missions: [...queue.missions, item] };
  return persistQueue(next, queuePath, queuedAt, { enqueued: true, refreshed: Boolean(refreshedFromBaseSha), missionId: item.missionId, targetPath: item.targetPath, queued: next.missions.length });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const get = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : ""; };
  const statePath = get("--state");
  const queuePath = get("--queue");
  const baseSha = get("--base-sha");
  if (!statePath || !queuePath || !baseSha) throw new Error("usage: node intelligence-test-authoring-queue-bridge.mjs --state FILE --queue FILE --base-sha SHA");
  const missionState = JSON.parse(readFileSync(statePath, "utf8"));
  process.stdout.write(JSON.stringify(enqueueNextTestAuthoringMission({ missionState, queuePath, currentBaseSha: baseSha })) + "\n");
}
