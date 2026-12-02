/**
 * Retry only transient HTTP failures at operations whose repetition is safe.
 * GET retries use a strict read-only route allowlist; unknown GET routes are denied.
 * The task checkpoint endpoint is an idempotent upsert
 * guarded by the same live claim token and identical request body.
 * Terminal task-result POSTs are deliberately excluded because they consume
 * the claim token and may have committed even when the response was lost.
 */
function isSafeIntelligenceRetryOperation(method, path) {
  const verb = String(method || "GET").toUpperCase();
  const route = String(path);
  const explicitlyReadOnlyGet = [
    "/health",
    "/agent/v1/work-packages/scope-diagnostics",
    "/agent/v1/work-packages/pending-finalization"
  ].includes(route);
  return (verb === "GET" && explicitlyReadOnlyGet) ||
    (verb === "POST" && /^\/agent\/v1\/tasks\/[^/]+\/checkpoint$/.test(route));
}

export function shouldRetryIntelligenceHttpResponse({ method = "GET", path = "", status, attempt = 1 } = {}) {
  const transientStatus = [502, 503, 504].includes(Number(status));
  return Number.isInteger(attempt) && attempt >= 1 && attempt < 3 &&
    transientStatus && isSafeIntelligenceRetryOperation(method, path);
}

export function shouldRetryIntelligenceNetworkFailure({ method = "GET", path = "", attempt = 1 } = {}) {
  return Number.isInteger(attempt) && attempt >= 1 && attempt < 3 &&
    isSafeIntelligenceRetryOperation(method, path);
}

export function intelligenceHttpRetryDelayMs(attempt) {
  return Math.min(1500, 500 * Math.max(1, Number(attempt) || 1));
}
