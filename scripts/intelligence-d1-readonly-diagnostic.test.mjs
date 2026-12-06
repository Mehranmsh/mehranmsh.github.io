import test from "node:test";
import assert from "node:assert/strict";
import { runIntelligenceD1ReadOnlySelfDiagnostic } from "./intelligence-d1-readonly-diagnostic.mjs";

const schema = {
  intelligence_work_packages: ["id","status","scope_json","updated_at"],
  intelligence_tasks: ["id","work_package_id","status","agent_claimed_at","requires_approval","assigned_to","action_type","attempts","max_attempts","updated_at"],
  intelligence_patch_proposals: ["proposal_id","status","created_at"],
  intelligence_patch_generation_requests: ["request_id","status","created_at","updated_at"],
  intelligence_task_events: ["id","work_package_id","task_id","event_type"]
};

function makeDb({ failAt = "", missingTable = "", missingColumn = "" } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      calls.push(sql);
      let value;
      return {
        bind(input) { value = input; return this; },
        async first() {
          if (failAt === "connectivity" && sql.startsWith("SELECT 1")) throw new Error("D1_ERROR: internal database error");
          if (sql.startsWith("SELECT 1")) return { ok: 1 };
          return null;
        },
        async all() {
          if (failAt === "claim_recovery_query" && sql.includes("COALESCE(attempts,0)>=COALESCE(max_attempts,3)") && sql.includes("ORDER BY agent_claimed_at ASC LIMIT 100")) throw new Error("D1_ERROR: internal database error");
          if (failAt === "claim_recovery_datetime" && sql.includes("datetime(agent_claimed_at)")) throw new Error("D1_ERROR: internal database error");
          if (failAt === "claim_recovery_count" && sql.startsWith("SELECT COUNT(*) AS row_count FROM intelligence_tasks")) throw new Error("D1_ERROR: internal database error");
          if (failAt === "claim_recovery_control_table" && sql.startsWith("SELECT 1 AS present FROM intelligence_work_packages")) throw new Error("D1_ERROR: internal database error");
          if (failAt === "table_schema_lookup" && sql.startsWith("PRAGMA table_info")) throw new Error("database is locked");
          if (failAt === "column_lookup") throw new Error("no such column: broken");
          const table = sql.match(/^PRAGMA table_info\(([a-z_]+)\)$/)?.[1];
          const columns = [...(schema[table] || [])].filter(name => table !== missingTable).filter(name => !(table === missingColumn.split(".")[0] && name === missingColumn.split(".")[1]));
          return { results: columns.map(name => ({ name })) };
        }
      };
    }
  };
}

test("read-only D1 probe verifies connectivity and the allowlisted schemas", async () => {
  const db = makeDb();
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(db);
  assert.equal(result.success, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.diagnostic.category, "healthy");
  assert.equal(result.tables.length, 5);
  assert.ok(db.calls.every(sql => /^(SELECT|PRAGMA table_info)/.test(sql)));
  assert.ok(!db.calls.some(sql => sql.includes("sqlite_master")));
  assert.ok(!db.calls.some(sql => /INSERT|UPDATE|DELETE|ALTER|CREATE|DROP/i.test(sql)));
});

test("classifies an unavailable binding without attempting a query", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(null);
  assert.equal(result.diagnostic.category, "binding_unavailable");
});

test("classifies connectivity failures without exposing exception text", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "connectivity" }));
  assert.equal(result.diagnostic.category, "database_internal_error");
  assert.equal(JSON.stringify(result).includes("D1_ERROR"), false);
});

test("identifies an absent allowlisted table", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ missingTable: "intelligence_tasks" }));
  assert.equal(result.diagnostic.category, "table_missing");
  assert.equal(result.diagnostic.table, "intelligence_tasks");
});

test("identifies missing required columns", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ missingColumn: "intelligence_tasks.agent_claimed_at" }));
  assert.equal(result.diagnostic.category, "column_missing");
  assert.deepEqual(result.diagnostic.columns, ["agent_claimed_at"]);
});

test("classifies query and schema errors using safe categories", async () => {
  const locked = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "table_schema_lookup" }));
  assert.equal(locked.diagnostic.category, "database_busy");
  const broken = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "column_lookup" }));
  assert.equal(broken.diagnostic.category, "column_missing");
});


test("preflights the exact expired-claim recovery SELECT without mutating D1", async () => {
  const db = makeDb();
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(db);
  assert.equal(result.success, true);
  const probe = db.calls.find(sql => sql.includes("COALESCE(attempts,0)>=COALESCE(max_attempts,3)") && sql.includes("ORDER BY agent_claimed_at ASC LIMIT 100"));
  assert.ok(probe);
  assert.match(probe, /COALESCE\(attempts,0\)>=COALESCE\(max_attempts,3\)/);
  assert.ok(db.calls.every(sql => /^(SELECT|PRAGMA table_info)/.test(sql)));
});

test("reports a failure in the exact expired-claim recovery SELECT", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "claim_recovery_query" }));
  assert.equal(result.success, false);
  assert.equal(result.readOnly, true);
  assert.equal(result.diagnostic.stage, "claim_recovery_preflight");
  assert.equal(result.diagnostic.category, "database_internal_error");
});


test("isolates the live claim-recovery datetime predicate as a bounded read-only stage", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "claim_recovery_datetime" }));
  assert.equal(result.success, false);
  assert.equal(result.readOnly, true);
  assert.equal(result.diagnostic.stage, "claim_recovery_probe_datetime");
  assert.equal(result.diagnostic.category, "database_internal_error");
});


test("isolates a task-table aggregate failure without exposing row counts", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "claim_recovery_count" }));
  assert.equal(result.success, false);
  assert.equal(result.readOnly, true);
  assert.equal(result.diagnostic.stage, "claim_recovery_probe_count");
  assert.equal(result.diagnostic.category, "database_internal_error");
});


test("checks a control-table read before probing the Intelligence tasks table", async () => {
  const result = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "claim_recovery_control_table" }));
  assert.equal(result.success, false);
  assert.equal(result.readOnly, true);
  assert.equal(result.diagnostic.stage, "claim_recovery_probe_control_table");
  assert.equal(result.diagnostic.category, "database_internal_error");
});
