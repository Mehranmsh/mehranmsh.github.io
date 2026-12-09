import test from "node:test";
import assert from "node:assert/strict";
import {
  INTELLIGENCE_D1_MIGRATION_TABLES,
  classifyIntelligenceD1MigrationTable,
  validateIntelligenceD1MigrationPlan
} from "./intelligence-d1-migration-policy.mjs";

test("all 20 inventoried Intelligence D1 tables have explicit classifications", () => {
  assert.equal(INTELLIGENCE_D1_MIGRATION_TABLES.length, 20);
  const plan = validateIntelligenceD1MigrationPlan(INTELLIGENCE_D1_MIGRATION_TABLES);
  assert.equal(plan.valid, true);
  assert.equal(plan.tables.length, 20);
  for (const table of plan.tables) {
    assert.equal(table.publicRepository, "deny", table.tableName);
    assert.equal(table.privateRepository, "encrypted_only", table.tableName);
    assert.equal(table.plaintextExport, "deny", table.tableName);
    assert.equal(table.requiresOwnerScopedEncryption, true, table.tableName);
  }
});

test("unknown or malformed table names fail closed", () => {
  for (const name of ["social_users", "intelligence_unknown", "../intelligence_tasks", ""]) {
    const result = classifyIntelligenceD1MigrationTable(name);
    assert.equal(result.known, false);
    assert.equal(result.publicRepository, "deny");
    assert.equal(result.privateRepository, "deny");
  }
  assert.equal(validateIntelligenceD1MigrationPlan(["intelligence_tasks", "unknown_table"]).valid, false);
  assert.equal(validateIntelligenceD1MigrationPlan(null).valid, false);
});

test("migration plan never authorizes plaintext or public repository export", () => {
  const plan = validateIntelligenceD1MigrationPlan(["intelligence_tasks", "intelligence_memory_items"]);
  assert.equal(plan.plaintextExportAllowed, false);
  assert.equal(plan.publicRepositoryExportAllowed, false);
  assert.equal(plan.privateRepositoryRequiresEncryption, true);
});
