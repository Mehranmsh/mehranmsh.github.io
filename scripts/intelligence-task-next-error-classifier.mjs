const TASK_COLUMNS = new Set([
  "id","title","description","assigned_to","priority","status","requires_approval",
  "result_text","created_by","action_type","action_payload","agent_claimed_at",
  "agent_claim_token_hash","created_at","updated_at","work_package_id","attempts",
  "max_attempts","next_attempt_at","checkpoint_json","last_error_code"
]);
const INTELLIGENCE_TABLES = new Set([
  "intelligence_tasks","intelligence_work_packages","intelligence_task_dependencies",
  "intelligence_task_quarantine","intelligence_task_events"
]);

export function classifyIntelligenceTaskNextError(error) {
  const message = String(error?.message || error || "").slice(0, 500);
  if (/database(?: table)? is locked|sqlite_busy|database busy/i.test(message)) return "database_busy";
  const column = message.match(/no such column:\s*(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)/i)?.[1]?.toLowerCase();
  if (column && TASK_COLUMNS.has(column)) return "missing_task_column_" + column;
  const table = message.match(/no such table:\s*([a-z_][a-z0-9_]*)/i)?.[1]?.toLowerCase();
  if (table && INTELLIGENCE_TABLES.has(table)) return "missing_table_" + table;
  if (/syntax error|incomplete input|unrecognized token/i.test(message)) return "sql_syntax_error";
  if (/no such function|unknown function/i.test(message)) return "unsupported_sql_function";
  if (/constraint failed|foreign key constraint/i.test(message)) return "constraint_violation";
  if (/too many sql variables|too many placeholders/i.test(message)) return "sql_variable_limit";
  if (/d1_error|database error|internal database error/i.test(message)) return "d1_internal_error";
  return "unknown_database_error";
}
