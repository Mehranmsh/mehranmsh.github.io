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
    let found;
    try {
      found = await (await runStatement(
        db,
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
        table
      )).first();
    } catch (error) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "table_lookup", category: classifyD1ProbeFailure(error), table },
        tables
      };
    }

    if (!found) {
      tables.push({ name: table, status: "missing", missingColumns: requiredColumns });
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "table_lookup", category: "table_missing", table },
        tables
      };
    }

    let columnRows;
    try {
      // PRAGMA does not accept a bound identifier. This identifier is selected
      // exclusively from the fixed allowlist above.
      columnRows = await (await runStatement(db, "PRAGMA table_info(" + table + ")")).all();
    } catch (error) {
      return {
        success: false,
        readOnly: true,
        diagnostic: { stage: "column_lookup", category: classifyD1ProbeFailure(error), table },
        tables
      };
    }

    const actual = new Set((columnRows?.results || []).map(row => String(row.name || "")));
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

  return {
    success: true,
    readOnly: true,
    diagnostic: { stage: "complete", category: "healthy" },
    tables
  };
}
