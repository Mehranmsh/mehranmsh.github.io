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


const ERROR_STAGES = Object.freeze([
  "prepare_task_table",
  "prepare_protocol_tables",
  "prepare_scheduler_table",
  "ingest_private_inbox",
  "ingest_github_inbox",
  "create_run_record",
  "recover_stale_claims",
  "record_claim_event",
  "refresh_recovered_package",
  "repair_approval_labels",
  "select_candidate",
  "generate_claim_token",
  "claim_candidate",
  "record_task_claim",
  "execute_report",
  "verify_report",
  "commit_task_result",
  "record_task_failure",
  "refresh_package_snapshot",
  "finalize_run"
]);

/** Extract only a known scheduler stage from a private diagnostic prefix. */
export function classifyIntelligenceSchedulerStage(value) {
  const message = typeof value === "string" ? value : "";
  const match = message.match(/(?:^|;\\s*)stage=([a-z_]+)/);
  if (!match) return "unknown";
  return ERROR_STAGES.includes(match[1]) ? match[1] : "unknown";
}
