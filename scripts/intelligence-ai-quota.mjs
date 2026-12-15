const WORKERS_AI_QUOTA_RETRY_COOLDOWN_MS = 15 * 60 * 1000;

export function nextWorkersAIDailyResetAt(attemptedAt) {
  const timestamp = typeof attemptedAt === "number" ? attemptedAt : Date.parse(attemptedAt);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

export function isWorkersAIDailyQuotaCircuitOpen(attemptedAt, now = Date.now()) {
  const timestamp = typeof attemptedAt === "number" ? attemptedAt : Date.parse(attemptedAt);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return false;
  const resetAt = nextWorkersAIDailyResetAt(timestamp);
  if (resetAt === null) return false;
  // Match the live Worker guard: retry after a short cooldown, but never
  // before the next UTC allocation reset when that reset comes first.
  const retryAt = Math.min(resetAt, timestamp + WORKERS_AI_QUOTA_RETRY_COOLDOWN_MS);
  return now < retryAt;
}
