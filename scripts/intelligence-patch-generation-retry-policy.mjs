const RETRYABLE_FAILURES = new Set([
  "model_request_failed",
  "main_commit_lookup_failed",
  "source_fetch_network_failed",
  "source_fetch_upstream_failed",
  "ai_unavailable",
  "budget_guard_unavailable",
  "ai_budget_guard_failed"
]);

export const MAX_PATCH_GENERATION_RETRIES = 2;

export function canRetryPatchGenerationFailure(failureCode, retryCount = 0) {
  return typeof failureCode === "string" &&
    RETRYABLE_FAILURES.has(failureCode) &&
    Number.isInteger(retryCount) &&
    retryCount >= 0 &&
    retryCount < MAX_PATCH_GENERATION_RETRIES;
}
