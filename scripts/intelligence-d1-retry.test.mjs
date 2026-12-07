import { readFileSync } from "node:fs";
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

test("read-only scope diagnostics and proposal queue retry transient D1 failures", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  for (const [route, nextRoute] of [
    ['/agent/v1/patch-proposals/pending', '/agent/v1/patch-proposals/claim'],
    ['/agent/v1/work-packages/scope-diagnostics', '/agent/v1/work-packages/pending-finalization']
  ]) {
    const start = worker.indexOf('if (path === "' + route + '"');
    const end = worker.indexOf('if (path === "' + nextRoute + '"', start);
    assert.ok(start >= 0 && end > start, route + " route must exist");
    const block = worker.slice(start, end);
    assert.match(block, /runIntelligenceD1OperationWithRetry\(/, route + " must execute D1 operations through the bounded retry wrapper");
  }
  assert.match(worker, /runIntelligenceD1OperationWithRetry\(\(\) => ensureIntelligenceTaskTable\(env\)\)/);
  assert.match(worker, /runIntelligenceD1OperationWithRetry\(\(\) => ensureIntelligenceProtocolTables\(env\)\)/);
});

test("retries the sanitized d1_internal_error code even when its message is generic", async () => {
  const { runIntelligenceD1OperationWithRetry } = await import("./intelligence-d1-retry.mjs");
  let calls = 0;
  const delays = [];
  const result = await runIntelligenceD1OperationWithRetry(async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error("Internal service error"), { code: "d1_internal_error" });
    return "ok";
  }, { sleep: async ms => delays.push(ms) });
  assert.equal(result, "ok");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [100]);
});

test("retries D1_ERROR database-error message signatures", async () => {
  const { runIntelligenceD1OperationWithRetry } = await import("./intelligence-d1-retry.mjs");
  let calls = 0;
  const delays = [];
  const result = await runIntelligenceD1OperationWithRetry(async () => {
    calls++;
    if (calls === 1) throw new Error("D1_ERROR: Database error");
    return "ok";
  }, { sleep: async ms => delays.push(ms) });
  assert.equal(result, "ok");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [100]);
});

test("work-package creation and mission planning retry idempotent D1 reads and batch writes", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const createStart = worker.indexOf("async function createIntelligenceWorkPackage");
  const createEnd = worker.indexOf("function buildFallbackPatchProposalTask", createStart);
  assert.ok(createStart >= 0 && createEnd > createStart);
  const create = worker.slice(createStart, createEnd);
  assert.match(create, /runIntelligenceD1OperationWithRetry\(\(\) => env\.DB\.batch\(statements\)\)/);
  assert.match(create, /runIntelligenceD1OperationWithRetry\(\(\) => ensureIntelligenceTaskTable\(env\)\)/);
  assert.match(create, /runIntelligenceD1OperationWithRetry\(\(\) => ensureIntelligenceProtocolTables\(env\)\)/);
  const plannerStart = worker.indexOf("async function planIntelligenceMission");
  const plannerEnd = worker.indexOf("export function verifyIntelligenceReport", plannerStart);
  assert.ok(plannerStart >= 0 && plannerEnd > plannerStart);
  const planner = worker.slice(plannerStart, plannerEnd);
  assert.match(planner, /runIntelligenceD1OperationWithRetry\(\(\) => env\.DB\.prepare\(/);
  assert.match(planner, /runIntelligenceD1OperationWithRetry\(\(\) => ensureIntelligenceMemoryTables\(env\)\)/);
});

test("mission-generator reservation retries D1 work and confirms an already-committed lease idempotently", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const start = worker.indexOf("async function reserveIntelligenceMissionGeneratorSlot");
  const end = worker.indexOf("async function releaseIntelligenceMissionGeneratorSlot", start);
  assert.ok(start >= 0 && end > start);
  const reservation = worker.slice(start, end);
  assert.match(reservation, /runIntelligenceD1OperationWithRetry\(\(\) => env\.DB\.prepare\(/);
  assert.match(reservation, /runIntelligenceD1OperationWithRetry\(\(\) =>\s*refreshIntelligenceWorkPackageSnapshot/);
  assert.match(reservation, /existingLock\?\.package_id === packageId/);
  assert.match(reservation, /existingLock\?\.cycle_key === cycleKey/);
  assert.match(reservation, /existingLock\?\.status === "reserved"/);
});


test("does not retry exhausted Cloudflare free-tier daily row-read quota", async () => {
  const { runIntelligenceD1OperationWithRetry } = await import("./intelligence-d1-retry.mjs");
  let calls = 0;
  const delays = [];
  await assert.rejects(() => runIntelligenceD1OperationWithRetry(async () => {
    calls++;
    throw Object.assign(new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit."), { code: "d1_internal_error" });
  }, { sleep: async ms => delays.push(ms) }), /daily row read limit/);
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});
