const TABLE_COLUMNS = Object.freeze({
  intelligence_tasks: new Set([
    "id","title","description","assigned_to","priority","status","requires_approval",
    "result_text","created_by","action_type","action_payload","agent_claimed_at",
    "agent_claim_token_hash","created_at","updated_at","work_package_id","attempts",
    "max_attempts","next_attempt_at","checkpoint_json","last_error_code"
  ]),
  intelligence_work_packages: new Set([
    "id","title","objective","scope_json","priority","status","report_json",
    "report_stored_at","created_at","updated_at"
  ]),
  intelligence_task_dependencies: new Set(["id","task_id","depends_on_task_id","created_at"]),
  intelligence_task_quarantine: new Set(["id","task_id","status","reason_code","created_at","updated_at"]),
  intelligence_task_events: new Set(["id","work_package_id","task_id","event_type","created_at"]),
  intelligence_mission_generator_lock: new Set(["id","status","expires_at","updated_at"]),
  intelligence_ai_provider_diagnostics: new Set([
    "id","trace_id","attempted_at","provider","reason","model","error_name","error_code",
    "http_status","error_message","cause_name","cause_message","error_stack"
  ])
});
const INTELLIGENCE_TABLES = new Set(Object.keys(TABLE_COLUMNS));

function errorMessages(error) {
  const values = [];
  const seen = new Set();
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    for (const value of [current.message, current.detail, current.cause?.message]) {
      if (typeof value === "string" && value.trim() && !seen.has(value)) {
        seen.add(value);
        values.push(value.slice(0, 500));
      }
    }
    current = current.cause && typeof current.cause === "object" ? current.cause : null;
  }
  if (typeof error === "string" && error.trim()) values.push(error.slice(0, 500));
  return values.join(" | ").slice(0, 1600);
}

/** Deterministic D1/SQLite classifier. Returns safe enum codes only. */
export function classifyIntelligenceTaskNextError(error) {
  const message = errorMessages(error);
  const code = String(error?.code || error?.cause?.code || "").toLowerCase();
  const status = Number(error?.status || error?.cause?.status || 0);
  if (/database(?: table)? is locked|sqlite_busy|database busy|busy timeout/i.test(message) || code === "sqlite_busy") return "database_busy";
  if (/too many sql variables|too many placeholders/i.test(message)) return "sql_variable_limit";
  if (/no such function|unknown function/i.test(message)) return "unsupported_sql_function";
  if (/syntax error|incomplete input|unrecognized token/i.test(message)) return "sql_syntax_error";
  if (/constraint failed|foreign key constraint|unique constraint/i.test(message) || code === "sqlite_constraint") return "constraint_violation";
  if (/no such table:\\s*([a-z_][a-z0-9_]*)/i.test(message)) {
    const table = message.match(/no such table:\\s*([a-z_][a-z0-9_]*)/i)?.[1]?.toLowerCase();
    if (table && INTELLIGENCE_TABLES.has(table)) return "missing_table_" + table;
    return "missing_table";
  }
  const columnMatch = message.match(/(?:no such column:\\s*|has no column named\\s*)(?:[a-z_][a-z0-9_]*\\.)?([a-z_][a-z0-9_]*)/i);
  if (columnMatch) {
    const column = columnMatch[1].toLowerCase();
    const qualifiedTable = message.match(/(?:no such column:\\s*|has no column named\\s*)([a-z_][a-z0-9_]*)\\.([a-z_][a-z0-9_]*)/i)?.[1]?.toLowerCase();
    if (qualifiedTable && TABLE_COLUMNS[qualifiedTable]?.has(column)) return "missing_column_" + qualifiedTable + "_" + column;
    const matchingTables = Object.entries(TABLE_COLUMNS).filter(([, columns]) => columns.has(column)).map(([table]) => table);
    if (matchingTables.length === 1) return "missing_column_" + matchingTables[0] + "_" + column;
    if (column === "work_package_id" || column === "action_type" || column === "agent_claimed_at" || column === "requires_approval") return "missing_task_column_" + column;
    return "missing_column";
  }
  if (/d1_error|database error|internal database error/i.test(message) || code === "d1_internal_error" || status >= 500) return "d1_internal_error";
  if (/binding.*missing|missing.*binding/i.test(message)) return "missing_binding";
  return "unknown_database_error";
}
