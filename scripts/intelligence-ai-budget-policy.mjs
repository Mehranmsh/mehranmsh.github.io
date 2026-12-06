const OPERATION_POLICIES = Object.freeze({
  root_cause_analysis: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  repository_analysis: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 200 },
  security_audit: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  recovery_decision: { priority: "critical", maxTokens: 900, maxInputChars: 8000, reservationCredits: 120 },
  self_repair_validation: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  patch_proposal: { priority: "high", maxTokens: 1400, maxInputChars: 24000, reservationCredits: 120 },
  mission_plan: { priority: "normal", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 60 },
  routine_summary: { priority: "low", maxTokens: 512, maxInputChars: 6000, reservationCredits: 30 },
  answer: { priority: "low", maxTokens: 512, maxInputChars: 8000, reservationCredits: 30 }
});

export const INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP = 7000;
export const INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE = 2500;
export const INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP =
  INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP - INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE;

export function planIntelligenceAIBudget(input = {}) {
  const operation = typeof input.operation === "string" ? input.operation.slice(0, 80) : "unknown";
  const policy = OPERATION_POLICIES[operation] || { priority: "normal", maxTokens: 700, maxInputChars: 8000, reservationCredits: 60 };
  const requestedTokens = Number(input.maxTokens);
  const maxTokens = Math.max(128, Math.min(
    policy.maxTokens,
    Number.isFinite(requestedTokens) && requestedTokens > 0 ? Math.floor(requestedTokens) : policy.maxTokens
  ));
  const requestedCredits = Number(input.cloudflareReservation);
  const reservationCredits = Math.max(20, Math.min(
    250,
    Number.isInteger(requestedCredits) && requestedCredits > 0 ? requestedCredits : policy.reservationCredits
  ));
  const inferenceAllowed = new Set([
    "root_cause_analysis", "security_audit", "recovery_decision",
    "self_repair_validation", "patch_proposal", "mission_plan", "repository_analysis"
  ]).has(operation);
  return Object.freeze({
    operation,
    inferenceAllowed,
    priority: policy.priority,
    maxTokens,
    maxInputChars: policy.maxInputChars,
    reservationCredits,
    dailyCreditCap: policy.priority === "critical"
      ? INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP
      : INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP,
    protectedCriticalReserve: INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE
  });
}
