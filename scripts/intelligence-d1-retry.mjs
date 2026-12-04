const DEFAULT_MAX_ATTEMPTS = 3;

function isTransientD1Failure(error) {
  const message = String(error?.message || error || "");
  return /D1_ERROR.*(?:internal|temporar)|internal (?:database|service) error|database is locked|SQLITE_BUSY|busy timeout|temporarily unavailable/i.test(message);
}

/**
 * Apply one trusted, static D1 schema migration. Duplicate columns are the
 * only ignored errors; transient D1 failures receive a small bounded retry.
 */
export async function runIntelligenceD1Migration(db, sql, {
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof sql !== "string" ||
      !sql.startsWith("ALTER TABLE intelligence_tasks ADD COLUMN ")) {
    throw new TypeError("A trusted Intelligence task-column migration is required.");
  }
  const attempts = Number.isInteger(maxAttempts)
    ? Math.max(1, Math.min(4, maxAttempts))
    : DEFAULT_MAX_ATTEMPTS;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await db.prepare(sql).run();
    } catch (error) {
      const message = String(error?.message || error || "");
      if (/duplicate column name/i.test(message)) return { skipped: true };
      if (!isTransientD1Failure(error) || attempt === attempts) throw error;
      await sleep(100 * attempt);
    }
  }
  throw new Error("D1 migration retry limit reached.");
}
