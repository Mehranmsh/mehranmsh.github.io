export function isSameIntelligenceProposalClaim(record, runId) {
  return !!record &&
    record.status === "claimed" &&
    typeof runId === "string" &&
    record.runner_run_id === runId &&
    Number.isSafeInteger(Number(record.attempts)) &&
    Number.isSafeInteger(Number(record.max_attempts));
}

export function isIntelligenceProposalCompletionAlreadyApplied(record, runId, status, errorCode = "") {
  if (!record || typeof runId !== "string" || record.runner_run_id !== runId ||
      record.status !== status) return false;
  if (status === "retry_wait") {
    return typeof errorCode === "string" &&
      record.last_error_code === errorCode &&
      typeof record.next_attempt_at === "string" &&
      record.next_attempt_at.length > 0;
  }
  return status === "pull_request_created" || status === "failed";
}
