import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runIntelligenceD1SchemaOnce } from "./intelligence-d1-schema-cache.mjs";

test("concurrent requests share one schema initialization per D1 binding and schema", async () => {
  const db = {};
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const initialize = async () => {
    calls += 1;
    await gate;
    return "ready";
  };
  const first = runIntelligenceD1SchemaOnce(db, "task-table", initialize);
  const second = runIntelligenceD1SchemaOnce(db, "task-table", initialize);
  assert.equal(first, second);
  assert.equal(calls, 0, "initializer starts in a microtask");
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), ["ready", "ready"]);
  assert.equal(await runIntelligenceD1SchemaOnce(db, "task-table", async () => {
    calls += 1;
  }), "ready");
  assert.equal(calls, 1);
});

test("different schemas and D1 bindings initialize independently", async () => {
  const firstDb = {};
  const secondDb = {};
  const calls = [];
  await Promise.all([
    runIntelligenceD1SchemaOnce(firstDb, "task-table", async () => calls.push("first-task")),
    runIntelligenceD1SchemaOnce(firstDb, "protocol-tables", async () => calls.push("first-protocol")),
    runIntelligenceD1SchemaOnce(secondDb, "task-table", async () => calls.push("second-task"))
  ]);
  assert.deepEqual(calls.sort(), ["first-protocol", "first-task", "second-task"]);
});

test("failed schema initialization is evicted so a later request can retry", async () => {
  const db = {};
  let calls = 0;
  await assert.rejects(() => runIntelligenceD1SchemaOnce(db, "task-table", async () => {
    calls += 1;
    throw new Error("temporary D1 failure");
  }), /temporary D1 failure/);
  await Promise.resolve();
  assert.equal(await runIntelligenceD1SchemaOnce(db, "task-table", async () => {
    calls += 1;
    return "recovered";
  }), "recovered");
  assert.equal(calls, 2);
});

test("Worker task and protocol schema initialization use the per-binding single-flight cache", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(worker, /runIntelligenceD1SchemaOnce\(env\.DB, "task-table", async \(\) => \{/);
  assert.match(worker, /runIntelligenceD1SchemaOnce\(env\.DB, "protocol-tables", async \(\) => \{/);
  assert.match(worker, /import \{ runIntelligenceD1SchemaOnce \} from "\.\/scripts\/intelligence-d1-schema-cache\.mjs";/);
});
