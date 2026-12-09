/**
 * Data-handling policy for any future Intelligence D1 export/migration.
 * The public website repository is never an acceptable plaintext data sink.
 * This module classifies schemas only; it does not read or export D1 rows.
 */
const USER_CONTENT_TABLES = new Set([
  "intelligence_chat_turns",
  "intelligence_memory_items",
  "intelligence_feedback_records",
  "intelligence_preference_proposals",
  "intelligence_preference_decisions",
  "intelligence_plan_revisions",
  "intelligence_plan_progress_events",
  "intelligence_work_packages",
  "intelligence_tasks",
  "intelligence_task_events",
  "intelligence_notification_outbox",
  "intelligence_patch_generation_requests",
  "intelligence_patch_proposals",
  "intelligence_inbox_diagnostics"
]);

const OPERATIONAL_STATE_TABLES = new Set([
  "intelligence_mission_generator_lock",
  "intelligence_task_dependencies",
  "intelligence_task_quarantine",
  "intelligence_runner_dispatch",
  "intelligence_runner_telemetry",
  "intelligence_scheduler_runs"
]);

export const INTELLIGENCE_D1_MIGRATION_TABLES = Object.freeze([
  ...[...USER_CONTENT_TABLES].sort(),
  ...[...OPERATIONAL_STATE_TABLES].sort()
]);

export function classifyIntelligenceD1MigrationTable(tableName) {
  if (typeof tableName !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(tableName)) {
    return { known: false, classification: "unknown", publicRepository: "deny", privateRepository: "deny" };
  }
  if (USER_CONTENT_TABLES.has(tableName)) {
    return {
      known: true,
      classification: "user_content_or_execution_payload",
      publicRepository: "deny",
      privateRepository: "encrypted_only",
      plaintextExport: "deny",
      requiresOwnerScopedEncryption: true,
      requiresSchemaAndRetentionReview: true
    };
  }
  if (OPERATIONAL_STATE_TABLES.has(tableName)) {
    return {
      known: true,
      classification: "operational_state_or_identifiers",
      publicRepository: "deny",
      privateRepository: "encrypted_only",
      plaintextExport: "deny",
      requiresOwnerScopedEncryption: true,
      requiresSchemaAndRetentionReview: true
    };
  }
  return {
    known: false,
    classification: "unclassified",
    publicRepository: "deny",
    privateRepository: "deny",
    plaintextExport: "deny"
  };
}

export function validateIntelligenceD1MigrationPlan(tableNames) {
  if (!Array.isArray(tableNames)) {
    return { valid: false, reason: "table_list_required", tables: [] };
  }
  const unique = [...new Set(tableNames)];
  const tables = unique.map(tableName => ({
    tableName,
    ...classifyIntelligenceD1MigrationTable(tableName)
  }));
  const unknown = tables.filter(table => !table.known).map(table => table.tableName);
  return {
    valid: unknown.length === 0,
    reason: unknown.length ? "unclassified_tables_present" : "schema_classification_only",
    plaintextExportAllowed: false,
    publicRepositoryExportAllowed: false,
    privateRepositoryRequiresEncryption: true,
    tables
  };
}
