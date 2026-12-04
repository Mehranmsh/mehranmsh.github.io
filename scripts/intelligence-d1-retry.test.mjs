import test from "node:test";
import assert from "node:assert/strict";
import { runIntelligenceD1Migration } from "./intelligence-d1-retry.mjs";

test("retries transient D1 internal errors and then applies the migration", async () => {
  let calls = 0;
  const db = { prepare(sql) {
    assert.match(sql, /^ALTER TABLE intelligence_tasks ADD COLUMN /);
    return { async run() {
      calls++;
      if (calls < 3) throw new Error("D1_ERROR: internal database error");
      return { success: true };
    }};
  }};
  const delays = [];
  const result = await runIntelligenceD1Migration(db,
    "ALTER TABLE intelligence_tasks ADD COLUMN last_error_code TEXT NOT NULL DEFAULT ''",
    { sleep: async ms => delays.push(ms) });
  assert.deepEqual(result, { success: true });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
});

test("ignores only duplicate-column migration errors", async () => {
  const db = { prepare() { return { async run() { throw new Error("duplicate column name: attempts"); }}; }};
  const result = await runIntelligenceD1Migration(db,
    "ALTER TABLE intelligence_tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
  assert.deepEqual(result, { skipped: true });
});

test("does not suppress permanent D1 errors or accept arbitrary SQL", async () => {
  const db = { prepare() { return { async run() { throw new Error("no such table: intelligence_tasks"); }}; }};
  await assert.rejects(() => runIntelligenceD1Migration(db,
    "ALTER TABLE intelligence_tasks ADD COLUMN attempts INTEGER"), /no such table/);
  await assert.rejects(() => runIntelligenceD1Migration(db, "DROP TABLE intelligence_tasks"), /trusted/);
});

test("retries idempotent task-claim recovery operations after transient D1 errors", async () => {
  let calls = 0;
  const delays = [];
  const { runIntelligenceD1OperationWithRetry } = await import("./intelligence-d1-retry.mjs");
  const result = await runIntelligenceD1OperationWithRetry(async () => {
    calls++;
    if (calls < 2) throw new Error("D1_ERROR: internal service error");
    return "recovered";
  }, { sleep: async ms => delays.push(ms) });
  assert.equal(result, "recovered");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [100]);
});
