const REQUIRED_COLUMNS = Object.freeze({
  intelligence_work_packages: ["id", "status", "scope_json", "updated_at"],
  intelligence_tasks: ["id", "work_package_id", "status", "agent_claimed_at", "requires_approval", "assigned_to", "action_type", "attempts", "max_attempts", "updated_at"],
  intelligence_patch_proposals: ["proposal_id", "status", "created_at"],
  intelligence_patch_generation_requests: ["request_id", "status", "created_at", "updated_at"],
  intelligence_task_events: ["id", "work_package_id", "task_id", "event_type"]
});

function classifyD1ProbeFailure(error) {
  const message = String(error?.message || error || "");
  if (/no such table/i.test(message)) return "table_missing";
  if (/no such column/i.test(message) || /has no column/i.test(message)) return "column_missing";
  if (/syntax error|incomplete input|unrecognized token/i.test(message)) return "sql_schema_mismatch";
  if (/database is locked|sqlite_busy|busy timeout/i.test(message)) return "database_busy";
  if (/d1_error|database error|internal (?:database|service) error/i.test(message) ||
      error?.code === "d1_internal_error") return "database_internal_error";
  return "database_query_failed";
}

async function runStatement(db, sql, value) {
  const statement = db.prepare(sql);
  return value === undefined ? statement : statement.bind(value);
}

/**
 * Bounded read-only D1 health/schema probe. It intentionally does not call
 * schema initializers, migrations, writes, or any AI provider.
 */
export async function runIntelligenceD1ReadOnlySelfDiagnostic(db) {
  if (!db || typeof db.prepare !== "function") {
    return {
      success: false,
      readOnly: true,
      diagnostic: { stage: "binding", category: "binding_unavailable" },
      tables: []
    };
  }

  try {
    const connectivity = await (await runStatement(db, "SELECT 1 AS ok")).first();
    if (Number(connectivity?.ok) !== 1) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "connectivity", category: "connectivity_check_failed" },
        tables: []
      };
    }
  } catch (error) {
    return {
      success: false,
      readOnly: true,
      diagnostic: { stage: "connectivity", category: classifyD1ProbeFailure(error) },
      tables: []
    };
  }

  const tables = [];
  for (const [table, requiredColumns] of Object.entries(REQUIRED_COLUMNS)) {
    let columnRows;
    try {
      // D1 may reject sqlite_master metadata queries. PRAGMA table_info is
      // read-only and the table identifier comes only from the fixed allowlist.
      columnRows = await (await runStatement(db, "PRAGMA table_info(" + table + ")")).all();
    } catch (error) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "table_schema_lookup", category: classifyD1ProbeFailure(error), table },
        tables
      };
    }

    const actual = new Set((columnRows?.results || []).map(row => String(row.name || "")));
    if (actual.size === 0) {
      tables.push({ name: table, status: "missing", missingColumns: requiredColumns });
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "table_schema_lookup", category: "table_missing", table },
        tables
      };
    }
    const missingColumns = requiredColumns.filter(column => !actual.has(column));
    tables.push({
      name: table,
      status: missingColumns.length ? "columns_missing" : "ok",
      missingColumns
    });
    if (missingColumns.length) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "column_lookup", category: "column_missing", table, columns: missingColumns },
        tables
      };
    }
  }

  const claimRecoveryProbes = [
    { stage: "claim_recovery_probe_control_table", sql: "SELECT 1 AS present FROM intelligence_work_packages LIMIT 1" },
    { stage: "claim_recovery_probe_table_scan", sql: "SELECT 1 AS present FROM intelligence_tasks LIMIT 1" },
    { stage: "claim_recovery_probe_id", sql: "SELECT id FROM intelligence_tasks LIMIT 1" },
    { stage: "claim_recovery_probe_count", sql: "SELECT COUNT(*) AS row_count FROM intelligence_tasks" },
    { stage: "claim_recovery_probe_other_table", sql: "SELECT COUNT(*) AS row_count FROM intelligence_work_packages" },
    { stage: "claim_recovery_probe_package_id", sql: "SELECT work_package_id FROM intelligence_tasks LIMIT 1" },
    { stage: "claim_recovery_probe_action_type", sql: "SELECT action_type FROM intelligence_tasks LIMIT 1" },
    { stage: "claim_recovery_probe_base", sql: "SELECT id,work_package_id,action_type FROM intelligence_tasks LIMIT 1" },
    { stage: "claim_recovery_probe_status", sql: "SELECT id,work_package_id,action_type FROM intelligence_tasks WHERE status='in_progress' AND agent_claimed_at IS NOT NULL LIMIT 1" },
    { stage: "claim_recovery_probe_datetime", sql: "SELECT id FROM intelligence_tasks WHERE agent_claimed_at IS NOT NULL AND datetime(agent_claimed_at)<datetime('now','-15 minutes') LIMIT 1" },
    { stage: "claim_recovery_probe_owner", sql: "SELECT id FROM intelligence_tasks WHERE status='in_progress' AND agent_claimed_at IS NOT NULL AND datetime(agent_claimed_at)<datetime('now','-15 minutes') AND requires_approval=0 AND assigned_to IN ('mehran_intelligence','shared') LIMIT 1" },
    { stage: "claim_recovery_probe_action_types", sql: "SELECT id FROM intelligence_tasks WHERE status='in_progress' AND agent_claimed_at IS NOT NULL AND datetime(agent_claimed_at)<datetime('now','-15 minutes') AND requires_approval=0 AND assigned_to IN ('mehran_intelligence','shared') AND action_type IN ('repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests','propose_code_patch') LIMIT 1" },
    { stage: "claim_recovery_probe_attempts", sql: "SELECT id FROM intelligence_tasks WHERE status='in_progress' AND agent_claimed_at IS NOT NULL AND datetime(agent_claimed_at)<datetime('now','-15 minutes') AND requires_approval=0 AND assigned_to IN ('mehran_intelligence','shared') AND action_type IN ('repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests','propose_code_patch') AND COALESCE(attempts,0)>=COALESCE(max_attempts,3) LIMIT 1" },
    { stage: "claim_recovery_preflight", sql: "SELECT id,work_package_id,action_type FROM intelligence_tasks WHERE status='in_progress' AND agent_claimed_at IS NOT NULL AND datetime(agent_claimed_at)<datetime('now','-15 minutes') AND requires_approval=0 AND assigned_to IN ('mehran_intelligence','shared') AND action_type IN ('repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests','propose_code_patch') AND COALESCE(attempts,0)>=COALESCE(max_attempts,3) ORDER BY agent_claimed_at ASC LIMIT 100" }
  ];
  for (const probe of claimRecoveryProbes) {
    try {
      // Discard all rows: this probe is read-only and never exposes task data.
      await (await runStatement(db, probe.sql)).all();
    } catch (error) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: probe.stage, category: classifyD1ProbeFailure(error) },
        tables
      };
    }
  }

  return {
    success: true,
    readOnly: true,
    diagnostic: { stage: "complete", category: "healthy" },
    tables
  };
}
