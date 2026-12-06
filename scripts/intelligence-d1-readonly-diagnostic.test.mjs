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
          if (failAt === "table_lookup" && sql.includes("sqlite_master")) throw new Error("database is locked");
          if (sql.startsWith("SELECT 1")) return { ok: 1 };
          if (sql.includes("sqlite_master")) return value === missingTable ? null : { name: value };
          return null;
        },
        async all() {
          if (failAt === "column_lookup") throw new Error("no such column: broken");
          const table = sql.match(/^PRAGMA table_info\(([a-z_]+)\)$/)?.[1];
          const columns = [...(schema[table] || [])].filter(name => !(table === missingColumn.split(".")[0] && name === missingColumn.split(".")[1]));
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
  assert.ok(db.calls.every(sql => /^(SELECT 1|SELECT name FROM sqlite_master|PRAGMA table_info)/.test(sql)));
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
  const locked = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "table_lookup" }));
  assert.equal(locked.diagnostic.category, "database_busy");
  const broken = await runIntelligenceD1ReadOnlySelfDiagnostic(makeDb({ failAt: "column_lookup" }));
  assert.equal(broken.diagnostic.category, "column_missing");
});
