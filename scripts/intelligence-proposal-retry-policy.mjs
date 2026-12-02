export const MAX_PROPOSAL_RUNNER_ATTEMPTS = 4;

export function isRetryableProposalRunnerFailure(error) {
  const status = Number(error?.status);
  if ([408, 425, 429].includes(status) || (status >= 500 && status <= 599)) return true;
  const message = String(error?.message || error || "");
  return /ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|fetch failed|network error|socket hang up|TimeoutError|timed? out|deadline exceeded|HTTP\s*(?:408|425|429|5[0-9]{2})\b/i.test(message);
}

export function shouldRetryProposalRunnerFailure(error, attemptCount) {
  return Number.isInteger(attemptCount) && attemptCount >= 1 &&
    attemptCount < MAX_PROPOSAL_RUNNER_ATTEMPTS &&
    isRetryableProposalRunnerFailure(error);
}
