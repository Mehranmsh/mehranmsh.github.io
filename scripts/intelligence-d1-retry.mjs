const DEFAULT_MAX_ATTEMPTS = 3;

function isTransientD1Failure(error) {
  const message = String(error?.message || error || "");
  const code = String(error?.code || "");
  // Daily free-tier exhaustion is a hard quota boundary, not a transient D1 outage.
  // Retrying it multiplies failed requests without making progress; wait for UTC reset.
  if (/exceeded D1.s free tier daily row read limit|daily row read limit/i.test(message)) return false;
  return code === "d1_internal_error" || code === "D1_ERROR" ||
    /D1_ERROR.*(?:database error|internal|temporar)|d1_internal_error|database error|internal (?:database|service) error|database is locked|SQLITE_BUSY|busy timeout|temporarily unavailable/i.test(message);
}

/**
 * Apply one trusted, static D1 schema migration. Duplicate columns are the
 * only ignored errors; transient D1 failures receive a small bounded retry.
 */
export async function runIntelligenceD1OperationWithRetry(operation, {
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
} = {}) {
  if (typeof operation !== "function") throw new TypeError("A D1 operation callback is required.");
  const attempts = Number.isInteger(maxAttempts)
    ? Math.max(1, Math.min(4, maxAttempts))
    : DEFAULT_MAX_ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientD1Failure(error) || attempt === attempts) throw error;
      await sleep(100 * attempt);
    }
  }
  throw new Error("D1 operation retry limit reached.");
}

export async function runIntelligenceD1Migration(db, sql, options = {}) {
  if (!db || typeof db.prepare !== "function" || typeof sql !== "string" ||
      !sql.startsWith("ALTER TABLE intelligence_tasks ADD COLUMN ")) {
    throw new TypeError("A trusted Intelligence task-column migration is required.");
  }
  try {
    return await runIntelligenceD1OperationWithRetry(() => db.prepare(sql).run(), options);
  } catch (error) {
    if (/duplicate column name/i.test(String(error?.message || error || ""))) return { skipped: true };
    throw error;
  }
}
