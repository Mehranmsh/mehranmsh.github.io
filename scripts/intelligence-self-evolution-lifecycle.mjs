/**
 * Explicit admission and lifecycle state machine for bounded self-evolution missions.
 * This module does not execute code, create patches, or call AI providers.
 */
import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

export const SELF_EVOLUTION_LIFECYCLE_STATUSES = Object.freeze([
  "awaiting_approval", "awaiting_ai_quota", "ready", "running",
  "succeeded", "failed", "manual_review"
]);

const TERMINAL = new Set(["succeeded", "manual_review"]);
const TRANSITIONS = Object.freeze({
  awaiting_approval: new Set(["ready", "manual_review"]),
  awaiting_ai_quota: new Set(["ready", "manual_review"]),
  ready: new Set(["running", "manual_review"]),
  running: new Set(["succeeded", "failed", "manual_review"]),
  failed: new Set(["ready", "manual_review"]),
  succeeded: new Set(),
  manual_review: new Set()
});

function reject(reason, status = "manual_review") {
  return { admitted: false, status, reason };
}

/**
 * Admission requires affirmative execution intent, explicit approval, a fixed
 * base SHA, and allowlisted targets. AI missions additionally require a
 * successful pre-existing GitHub budget reservation supplied by the caller.
 */
export function admitSelfEvolutionMission(mission = {}, { quotaReservation = null } = {}) {
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) return reject("mission_invalid");
  if (mission.executable !== true) return reject("mission_not_execution_eligible");
  if (mission.executionApproved !== true) return reject("explicit_execution_approval_required", "awaiting_approval");
  if (mission.allowlisted !== true) return reject("mission_not_allowlisted");
  if (typeof mission.baseSha !== "string" || !/^[a-f0-9]{40}$/.test(mission.baseSha)) return reject("immutable_base_sha_required");
  if (!Array.isArray(mission.targetPaths) || mission.targetPaths.length < 1 ||
      mission.targetPaths.length > 4 || new Set(mission.targetPaths).size !== mission.targetPaths.length ||
      !mission.targetPaths.every(isAllowedPatchPath)) return reject("target_paths_not_allowlisted");

  if (mission.deterministic === true && mission.requiresAI !== true) {
    return { admitted: true, status: "ready", lane: "deterministic", quotaReserved: false };
  }
  if (mission.requiresAI === true) {
    if (quotaReservation?.allowed !== true ||
        !Number.isSafeInteger(quotaReservation.reservedCredits) ||
        quotaReservation.reservedCredits < 1) {
      return reject("ai_quota_not_reserved", "awaiting_ai_quota");
    }
    return {
      admitted: true, status: "ready", lane: "ai_assisted",
      quotaReserved: true, quotaReservedCredits: quotaReservation.reservedCredits
    };
  }
  return reject("execution_lane_not_classified");
}

export function transitionSelfEvolutionMission(mission, nextStatus, { evidence = "", retryLimit = 1 } = {}) {
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) {
    throw new TypeError("mission_required");
  }
  const current = mission.status;
  if (!SELF_EVOLUTION_LIFECYCLE_STATUSES.includes(current) ||
      !SELF_EVOLUTION_LIFECYCLE_STATUSES.includes(nextStatus)) {
    throw new Error("mission_status_invalid");
  }
  if (TERMINAL.has(current) || !TRANSITIONS[current].has(nextStatus)) {
    throw new Error("mission_transition_not_allowed");
  }
  const attempts = Number.isSafeInteger(mission.attempts) && mission.attempts >= 0 ? mission.attempts : 0;
  if (current === "failed" && nextStatus === "ready" && attempts > retryLimit) {
    throw new Error("mission_retry_limit_exceeded");
  }
  return {
    ...mission,
    status: nextStatus,
    attempts: nextStatus === "running" ? attempts + 1 : attempts,
    evidence: String(evidence || mission.evidence || "").slice(0, 500),
    updatedAt: new Date().toISOString()
  };
}
