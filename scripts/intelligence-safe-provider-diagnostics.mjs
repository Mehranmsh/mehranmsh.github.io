const PROVIDERS = new Set(["cloudflare", "groq", "gemini", "openrouter", "policy"]);
const REASONS = new Set([
  "not_configured", "daily_quota_circuit_open", "budget_reservation_error",
  "daily_quota", "quota_or_rate_limit", "authentication_failed",
  "provider_error", "non_free_model_blocked"
]);
const STAGES = new Set(["inference", "budget_reservation", "provider_request"]);
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,80}$/;

function safeMessage(value) {
  return String(value || "")
    .replace(/Bearer\\s+[^\\s,;]+/gi, "Bearer [redacted]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
    .replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]")
    .replace(/[A-Za-z0-9_=-]{48,}/g, "[redacted]")
    .replace(/[\\r\\n\\t]+/g, " ")
    .slice(0, 180);
}

function safeName(value) {
  const name = String(value || "");
  return SAFE_NAME.test(name) ? name : "";
}

export function sanitizeIntelligenceProviderAttempts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).map(item => {
    const attempt = item && typeof item === "object" && !Array.isArray(item) ? item : {};
    return {
      provider: PROVIDERS.has(attempt.provider) ? attempt.provider : "unknown",
      reason: REASONS.has(attempt.reason) ? attempt.reason : "unknown",
      stage: STAGES.has(attempt.stage) ? attempt.stage : "unknown",
      status: Number.isInteger(attempt.status) && attempt.status >= 100 && attempt.status <= 599
        ? attempt.status : null,
      errorName: safeName(attempt.errorName),
      errorCode: safeName(attempt.errorCode),
      errorMessage: safeMessage(attempt.errorMessage),
      causeName: safeName(attempt.causeName),
      causeMessage: safeMessage(attempt.causeMessage)
    };
  });
}
