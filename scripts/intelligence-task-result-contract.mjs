const CLAIM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TERMINAL_STATUSES = new Set(["completed", "blocked"]);

// The short-lived claim token is forwarded only to the authenticated result
// endpoint. Callers must never log or persist this payload.
export function buildTaskResultPayload(task, outcome) {
  const claimToken = task?.claimToken;
  if (typeof claimToken !== "string" || !CLAIM_TOKEN_PATTERN.test(claimToken)) {
    throw new Error("A valid task claim token is required to commit the result.");
  }
  if (!TERMINAL_STATUSES.has(outcome?.status)) {
    throw new Error("A valid terminal task status is required to commit the result.");
  }
  if (typeof outcome.result !== "string" || !outcome.result.trim()) {
    throw new Error("A non-empty task result is required to commit the result.");
  }

  const payload = {
    claimToken,
    result: outcome.result,
    status: outcome.status
  };
  if (outcome.retryable === true) payload.retryable = true;
  return payload;
}
