const MAX_RETRY_AFTER_SECONDS = 3600;

function boundedSeconds(value, fallback = 60) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(number)));
}

function retryAfterSeconds(headers, now = Date.now()) {
  const retryAfter = headers?.get?.("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return boundedSeconds(seconds);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return boundedSeconds((date - now) / 1000);
  }

  const remaining = headers?.get?.("x-ratelimit-remaining");
  const reset = Number(headers?.get?.("x-ratelimit-reset"));
  if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
    return boundedSeconds(reset - now / 1000);
  }
  return 60;
}

export function classifyGitHubApiFailure({
  status,
  headers,
  body = "",
  resource = "repository metadata",
  now = Date.now()
} = {}) {
  const code = Number(status);
  const text = typeof body === "string" ? body : "";
  const lower = text.toLowerCase();
  const remaining = headers?.get?.("x-ratelimit-remaining");
  const hasRetryAfter = !!headers?.get?.("retry-after");
  const primaryLimit = code === 403 && remaining === "0";
  const secondaryLimit = (code === 403 || code === 429) && (
    hasRetryAfter ||
    /secondary rate limit|abuse detection|rate limit exceeded|api rate limit exceeded/.test(lower)
  );
  const limited = code === 429 || primaryLimit || secondaryLimit;

  if (limited) {
    const delay = retryAfterSeconds(headers, now);
    const kind = primaryLimit ? "primary" : secondaryLimit ? "secondary" : "http_429";
    return {
      retryable: true,
      errorCode: "github_rate_limited",
      retryAfterSeconds: delay,
      message: `GitHub ${resource} returned HTTP ${code} (GitHub API rate limit: ${kind}; retry after ${delay} seconds)`
    };
  }

  return {
    retryable: false,
    errorCode: code === 403 ? "github_forbidden" : "github_http_error",
    retryAfterSeconds: 0,
    message: `GitHub ${resource} returned HTTP ${code}${code === 403 ? " (access forbidden; not classified as a rate limit)" : ""}`
  };
}
