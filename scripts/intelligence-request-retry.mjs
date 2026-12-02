/**
 * Retry only transient HTTP failures at operations whose repetition is safe.
 * Allowlisted GETs are read-only, except task-claim GET which mutates a lease.
 * The task checkpoint endpoint is an idempotent upsert
 * guarded by the same live claim token and identical request body.
 * Terminal task-result POSTs are deliberately excluded because they consume
 * the claim token and may have committed even when the response was lost.
 */
export function shouldRetryIntelligenceHttpResponse({ method = "GET", path = "", status, attempt = 1 } = {}) {
  const verb = String(method || "GET").toUpperCase();
  const transientStatus = [502, 503, 504].includes(Number(status));
  const leaseClaimRequest = /^\/agent\/v1\/(?:tasks|notifications)\/next(?:\?|$)/.test(String(path));
  const safeOperation = (verb === "GET" && !leaseClaimRequest) ||
    (verb === "POST" && /^\/agent\/v1\/tasks\/[^/]+\/checkpoint$/.test(String(path)));
  return Number.isInteger(attempt) && attempt >= 1 && attempt < 3 &&
    transientStatus && safeOperation;
}

export function intelligenceHttpRetryDelayMs(attempt) {
  return Math.min(1500, 500 * Math.max(1, Number(attempt) || 1));
}
