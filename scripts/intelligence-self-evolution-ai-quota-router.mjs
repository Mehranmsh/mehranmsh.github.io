/**
 * Quota gate for complex Intelligence inference.
 * Deterministic/simple work bypasses this adapter and never reserves AI credits.
 * A successful reservation is retained as consumed daily allowance; failed calls release it.
 */
import {
  reserveWorkersAIBudget,
  releaseWorkersAIBudget
} from "./intelligence-ai-budget-github-store.mjs";

export const INTELLIGENCE_AI_QUOTA_POLICY = Object.freeze({
  product: "intelligence",
  creditsPerInference: 100,
  multiFileCreditsPerInference: 180,
  simpleWorkUsesAI: false,
  reserveBeforeInference: true,
  releaseFailedInference: true,
  successfulReservationRetained: true
});

export function classifySelfEvolutionWork(mission = {}) {
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) {
    return { lane: "manual_review", reason: "mission_invalid" };
  }
  if (mission.executable !== true) {
    return { lane: "manual_review", reason: "mission_not_execution_eligible" };
  }
  if (mission.deterministic === true || mission.complexity === "simple") {
    return { lane: "deterministic", reason: "simple_or_deterministic_work_bypasses_ai" };
  }
  if (mission.requiresAI === true || mission.complexity === "complex") {
    return { lane: "ai_assisted", reason: "complex_work_requires_reserved_ai_quota" };
  }
  return { lane: "manual_review", reason: "complexity_not_classified" };
}

/**
 * Wrap an existing runAI callback. Every inference/retry reserves first.
 * Match the existing patch generator's bounded reservation policy: 100 credits
 * for ordinary inference and 180 for its 4,500-token multi-file inference.
 */
export function createQuotaGuardedIntelligenceAI({
  env,
  runAI,
  reserveCredits = INTELLIGENCE_AI_QUOTA_POLICY.creditsPerInference,
  reserveCreditsForRequest,
  reserveBudget = reserveWorkersAIBudget,
  releaseBudget = releaseWorkersAIBudget
} = {}) {
  if (typeof runAI !== "function") throw new TypeError("run_ai_callback_required");
  if (!Number.isSafeInteger(reserveCredits) || reserveCredits < 1 || reserveCredits > 9000) {
    throw new TypeError("reserve_credits_invalid");
  }
  if (reserveCreditsForRequest !== undefined && typeof reserveCreditsForRequest !== "function") {
    throw new TypeError("reserve_credits_selector_invalid");
  }
  if (typeof reserveBudget !== "function" || typeof releaseBudget !== "function") {
    throw new TypeError("budget_adapter_invalid");
  }

  return async function runQuotaGuardedAI(request) {
    const requestedCredits = reserveCreditsForRequest
      ? reserveCreditsForRequest(request)
      : (Number(request?.maxTokens) >= 4500
        ? INTELLIGENCE_AI_QUOTA_POLICY.multiFileCreditsPerInference
        : reserveCredits);
    if (!Number.isSafeInteger(requestedCredits) || requestedCredits < 1 || requestedCredits > 9000) {
      return { ok: false, code: "ai_budget_request_invalid" };
    }
    let reservation;
    try {
      reservation = await reserveBudget(env, requestedCredits, "intelligence");
    } catch {
      return { ok: false, code: "ai_budget_guard_failed" };
    }
    if (!reservation?.allowed) {
      return {
        ok: false,
        code: "ai_budget_exhausted",
        budget: {
          product: "intelligence",
          dayKey: reservation?.dayKey || null,
          productReservedCredits: Number.isSafeInteger(reservation?.productReservedCredits)
            ? reservation.productReservedCredits : null
        }
      };
    }

    let result;
    try {
      result = await runAI(request);
    } catch {
      try { await releaseBudget(env, reservation); } catch {}
      return { ok: false, code: "model_request_failed" };
    }
    if (!result?.ok) {
      try { await releaseBudget(env, reservation); } catch {}
      return result && typeof result === "object"
        ? { ...result, quotaReservationReleased: true }
        : { ok: false, code: "model_request_failed", quotaReservationReleased: true };
    }
    return { ...result, quotaReserved: true, quotaReservedCredits: requestedCredits, quotaProduct: "intelligence" };
  };
}
