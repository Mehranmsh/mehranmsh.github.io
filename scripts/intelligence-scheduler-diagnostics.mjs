const ERROR_CATEGORIES = Object.freeze([
  ["database_busy", /SQLITE_BUSY|database is locked|database busy|busy timeout/i],
  ["database_schema", /no such table|no such column|has no column named|schema.*not found/i],
  ["database_constraint", /constraint failed|unique constraint|foreign key constraint|SQLITE_CONSTRAINT/i],
  ["database_sql", /syntax error|incomplete input|unrecognized token|no such function|too many sql variables/i],
  ["database_internal", /D1_ERROR|database error|internal database error|SQLITE_CORRUPT/i],
  ["permission_denied", /permission denied|not authorized|unauthorized|forbidden/i],
  ["missing_binding", /binding.*missing|missing.*binding/i],
  ["quota_exceeded", /quota exceeded|daily quota|rate limit|HTTP 429|\b429\b/i],
  ["timeout", /timeout|timed out|ETIMEDOUT|AbortError|deadline exceeded/i],
  ["network_failure", /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|network error|TLS|DNS|ENOTFOUND/i]
]);

/** Return a non-sensitive, allowlisted category for scheduler failures. */
export function classifyIntelligenceSchedulerError(value) {
  const messages = [];
  let current = value;
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "string") messages.push(current);
    else if (typeof current.message === "string") messages.push(current.message);
    current = current && typeof current.cause === "object" ? current.cause : null;
  }
  const message = messages.join(" | ").slice(0, 1600);
  if (!message.trim()) return "unknown";
  return ERROR_CATEGORIES.find(([, pattern]) => pattern.test(message))?.[0] || "unknown";
}

const ERROR_STAGES = Object.freeze([
  "prepare_task_table","prepare_protocol_tables","prepare_scheduler_table","ingest_private_inbox",
  "ingest_github_inbox","create_run_record","recover_stale_claims","record_claim_event",
  "refresh_recovered_package","repair_approval_labels","select_candidate","generate_claim_token",
  "claim_candidate","record_task_claim","execute_report","verify_report","commit_task_result",
  "record_task_failure","refresh_package_snapshot","finalize_run"
]);

/** Extract only a known scheduler stage from a private diagnostic prefix. */
export function classifyIntelligenceSchedulerStage(value) {
  const message = typeof value === "string" ? value : "";
  const match = message.match(/(?:^|;\s*)stage=([a-z_]+)/);
  return match && ERROR_STAGES.includes(match[1]) ? match[1] : "unknown";
}
