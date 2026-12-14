const PROVIDERS = new Set(["cloudflare", "groq", "gemini", "openrouter", "policy"]);
const REASONS = new Set([
  "not_configured", "input_budget_exceeded", "automatic_ai_disabled", "non_complex_operation_blocked", "daily_quota_circuit_open", "budget_reservation_error",
  "daily_quota", "quota_or_rate_limit", "authentication_failed",
  "provider_error", "non_free_model_blocked"
]);
const STAGES = new Set(["inference", "budget_reservation", "provider_request"]);
const SAFE_ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "TimeoutError", "AbortError",
  "AiError", "ProviderError", "APIError", "AuthenticationError", "RateLimitError",
  "QuotaExceededError", "InternalServerError", "BadRequestError", "NotFoundError"
]);
const SAFE_ERROR_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR",
  "QUOTA", "4006", "insufficient_quota", "invalid_api_key", "rate_limit_exceeded",
  "model_not_found", "permission_denied", "not_found", "bad_request",
  "server_error", "quota_exceeded", "unknown"
]);

function safeMessage(value) {
  return String(value || "")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
    .replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]")
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}/gi, "[redacted]")
    .replace(/github_pat_[A-Za-z0-9_]{20,}/gi, "[redacted]")
    .replace(/xox[baprs]-[A-Za-z0-9-]{20,}/gi, "[redacted]")
    .replace(/[A-Za-z0-9_=-]{32,}/g, "[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 120);
}

function safeErrorName(value) {
  const name = String(value || "");
  return SAFE_ERROR_NAMES.has(name) ? name : "";
}

function safeErrorCode(value) {
  const code = String(value || "");
  return SAFE_ERROR_CODES.has(code) ? code : "";
}

export function buildIntelligenceProviderFailureAttempt(provider, details = {}, stage = "inference") {
  const source = details && typeof details === "object" && !Array.isArray(details) ? details : {};
  return {
    provider: PROVIDERS.has(provider) ? provider : "unknown",
    reason: "provider_error",
    stage: STAGES.has(stage) ? stage : "inference",
    status: Number.isInteger(source.status) ? source.status : null,
    errorName: safeErrorName(source.name),
    errorCode: safeErrorCode(source.code),
    errorMessage: safeMessage(source.message),
    causeName: safeErrorName(source.causeName),
    causeMessage: safeMessage(source.causeMessage)
  };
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
      errorName: safeErrorName(attempt.errorName),
      errorCode: safeErrorCode(attempt.errorCode),
      errorMessage: safeMessage(attempt.errorMessage),
      causeName: safeErrorName(attempt.causeName),
      causeMessage: safeMessage(attempt.causeMessage)
    };
  });
}
