/**
 * Bounded retry for idempotent public GitHub REST reads.
 * Honors Retry-After and rate-limit reset hints without exposing response bodies.
 */
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

function parseRetryAfter(headers, nowMs) {
  const raw = headers?.get?.("retry-after");
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(10000, Math.ceil(seconds * 1000));
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.min(10000, Math.max(0, date - nowMs));
  }
  const remaining = headers?.get?.("x-ratelimit-remaining");
  const reset = Number(headers?.get?.("x-ratelimit-reset"));
  if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
    return Math.min(10000, Math.max(0, reset * 1000 - nowMs));
  }
  return null;
}

export async function fetchGitHubReadWithRetry({
  url, headers, label = "GitHub read", fetchImpl = fetch,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now(), timeoutMs = 15000, maxAttempts = 5
} = {}) {
  const parsed = new URL(String(url || ""));
  if (parsed.protocol !== "https:" || parsed.hostname !== "api.github.com" ||
      !(parsed.pathname === "/repos/Mehranmsh/mehranmsh.github.io" || parsed.pathname.startsWith("/repos/Mehranmsh/mehranmsh.github.io/"))) {
    throw new Error("GitHub read retry rejected a URL outside the fixed repository allowlist.");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new Error("GitHub read retry attempt limit is invalid.");
  }

  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response;
    try {
      response = await fetchImpl(parsed.toString(), {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) throw error;
      await sleepImpl(Math.min(4000, 500 * (2 ** (attempt - 1))));
      continue;
    }

    if (response.ok) return response;
    const status = Number(response.status);
    const nowMs = now();
    const hintedDelay = parseRetryAfter(response.headers, nowMs);
    // GitHub can signal an exhausted REST API quota with 403 as well as 429.
    // Retry 403 only when explicit rate-limit/Retry-After headers prove it is transient;
    // ordinary permission-denied 403 responses remain immediate failures.
    const rateLimited403 = status === 403 && hintedDelay !== null;
    if ((!RETRYABLE_STATUS.has(status) && !rateLimited403) || attempt === maxAttempts) {
      const error = new Error(`${label} HTTP ${status}`);
      error.status = status;
      throw error;
    }
    try { await response.body?.cancel(); } catch {}
    await sleepImpl(hintedDelay ?? Math.min(4000, 500 * (2 ** (attempt - 1))));
  }
  throw lastError || new Error("GitHub read failed after bounded retries.");
}
