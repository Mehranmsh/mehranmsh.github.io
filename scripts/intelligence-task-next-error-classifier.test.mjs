import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntelligenceTaskNextError } from "./intelligence-task-next-error-classifier.mjs";

test("classifies only allowlisted task-schema columns", () => {
  assert.equal(classifyIntelligenceTaskNextError(new Error("D1_ERROR: no such column: attempts")), "missing_task_column_attempts");
  assert.equal(classifyIntelligenceTaskNextError(new Error("no such column: secret_token")), "unknown_database_error");
});

test("classifies only allowlisted Intelligence tables", () => {
  assert.equal(classifyIntelligenceTaskNextError(new Error("no such table: intelligence_work_packages")), "missing_table_intelligence_work_packages");
  assert.equal(classifyIntelligenceTaskNextError(new Error("no such table: user_private_records")), "unknown_database_error");
});

test("classifies transient and structural database failures", () => {
  assert.equal(classifyIntelligenceTaskNextError(new Error("database is locked")), "database_busy");
  assert.equal(classifyIntelligenceTaskNextError(new Error("near WHERE: syntax error")), "sql_syntax_error");
  assert.equal(classifyIntelligenceTaskNextError(new Error("no such function: json_each")), "unsupported_sql_function");
  assert.equal(classifyIntelligenceTaskNextError(new Error("D1_ERROR: internal database error")), "d1_internal_error");
  assert.equal(classifyIntelligenceTaskNextError(new Error("unexpected failure")), "unknown_database_error");
});
