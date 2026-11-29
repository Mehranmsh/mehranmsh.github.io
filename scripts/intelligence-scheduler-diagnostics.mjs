const ERROR_CATEGORIES = Object.freeze([
  ["database_busy", /SQLITE_BUSY|database is locked|database busy|busy timeout/i],
  ["database_schema", /no such table|no such column|has no column named|schema.*not found/i],
  ["database_constraint", /constraint failed|unique constraint|foreign key constraint/i],
  ["permission_denied", /permission denied|not authorized|unauthorized|forbidden/i],
  ["missing_binding", /binding.*missing|missing.*binding/i],
  ["timeout", /timeout|timed out|AbortError/i],
  ["network_failure", /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|network error|TLS|DNS/i]
]);

/**
 * Return a non-sensitive, allowlisted category for scheduler failures.
 * Raw exception text must never be copied into the public health response.
 */
export function classifyIntelligenceSchedulerError(value) {
  const message = typeof value === "string" ? value : String(value?.message || "");
  if (!message.trim()) return "unknown";
  return ERROR_CATEGORIES.find(([, pattern]) => pattern.test(message))?.[0] || "unknown";
}
