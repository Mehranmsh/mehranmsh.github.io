export function classifyProposalRunnerFailure(error) {
  const status = Number(error?.status);
  if (Number.isInteger(status) && status > 0) {
    if (status === 408 || status === 425 || status === 429) {
      return { retryable: true, code: "http_" + status };
    }
    if (status >= 500 && status <= 599) {
      return { retryable: true, code: "http_5xx" };
    }
    return { retryable: false, code: "http_" + status };
  }
  const name = String(error?.name || "");
  if (name === "TypeError" || name === "AbortError" || name === "TimeoutError") {
    return { retryable: true, code: "network_error" };
  }
  return { retryable: false, code: "non_retryable_error" };
}
