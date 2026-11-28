import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const runnerSource = readFileSync(new URL("../.github/workflows/mehran-intelligence-runner.yml", import.meta.url), "utf8");
import { buildDeterministicRoutinePlan } from "./intelligence-routine-planner.mjs";
import {
  MISSION_GENERATOR_POLICY,
  getMissionGeneratorDecision,
  buildMissionGeneratorIdempotencyKey
} from "./intelligence-mission-generator-policy.mjs";

test("generator policy permits at most one mission per cycle", () => {
  assert.equal(MISSION_GENERATOR_POLICY.maxNewMissionsPerCycle, 1);
  assert.deepEqual(getMissionGeneratorDecision({ createdThisCycle: 1 }).reason, "cycle_limit_reached");
});

test("generator pauses when any nonterminal package is active", () => {
  const result = getMissionGeneratorDecision({
    packages: [{ id: "pkg-1", status: "queued" }, { id: "pkg-2", status: "completed" }]
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "active_work_package_exists");
  assert.deepEqual(result.activePackageIds, ["pkg-1"]);
});

test("attention-required packages do not block owner-authorized scheduled generation", () => {
  const result = getMissionGeneratorDecision({
    packages: [{ id: "pkg-attention", status: "attention_required" }]
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, "clear");
});

test("queued, in-progress, and retrying packages still block generation", () => {
  for (const status of ["queued", "in_progress", "waiting_retry"]) {
    const result = getMissionGeneratorDecision({ packages: [{ id: "pkg-active", status }] });
    assert.equal(result.allowed, false, status);
    assert.equal(result.reason, "active_work_package_exists", status);
  }
});

test("deterministic read-only mission generation runs automatically without an opt-in variable", () => {
  assert.match(runnerSource, /ignoreAttentionRequiredBlockers:\s*true/);
  assert.match(runnerSource, /process\.env\.GITHUB_EVENT_NAME === "schedule"/);
  assert.match(runnerSource, /process\.env\.GITHUB_EVENT_NAME === "push"/);
  assert.match(runnerSource, /process\.env\.GITHUB_EVENT_NAME === "workflow_dispatch"/);
  assert.doesNotMatch(runnerSource, /MEHRAN_MISSION_GENERATOR_ENABLED/);
  assert.match(runnerSource, /AI-capable task execution stays behind its separate opt-in gate/);
});

test("completed, failed, and cancelled packages do not block a new cycle", () => {
  const result = getMissionGeneratorDecision({
    packages: ["completed", "failed", "cancelled"].map(status => ({ status }))
  });
  assert.equal(result.allowed, true);
});

test("invalid package input fails closed", () => {
  assert.equal(getMissionGeneratorDecision({ packages: null }).allowed, false);
  assert.equal(getMissionGeneratorDecision({ createdThisCycle: -1 }).allowed, false);
});

test("autonomous scope excludes every write-capable action", () => {
  assert.deepEqual(MISSION_GENERATOR_POLICY.allowedActions, [
    "service_health_report", "repository_quality_check", "source_security_audit", "inspect_repository"
  ]);
  assert.ok(MISSION_GENERATOR_POLICY.forbiddenActions.includes("deployment"));
  assert.ok(MISSION_GENERATOR_POLICY.forbiddenActions.includes("secret_access"));
  assert.ok(!MISSION_GENERATOR_POLICY.allowedActions.includes("propose_code_patch"));
});

test("idempotency key is stable inside a 15-minute UTC bucket", () => {
  const a = buildMissionGeneratorIdempotencyKey(new Date("2026-11-25T10:02:00.000Z"));
  const b = buildMissionGeneratorIdempotencyKey(new Date("2026-11-25T10:14:59.000Z"));
  const c = buildMissionGeneratorIdempotencyKey(new Date("2026-11-25T10:15:00.000Z"));
  assert.equal(a, b);
  assert.notEqual(b, c);
});

test("idempotency key rejects invalid intervals", () => {
  assert.throws(() => buildMissionGeneratorIdempotencyKey(new Date(), 0), TypeError);
});


test("Worker generator endpoint is owner-protected and accepts only a bounded UTC cycle key", () => {
  assert.ok(workerSource.includes('path === "/agent/v1/missions/generate" && method === "POST"'));
  assert.ok(workerSource.includes('missions/generate'));
  assert.ok(workerSource.includes("cycleKey, 32"));
  assert.ok(workerSource.includes("!/^\\d{8}T\\d{4}$/.test(cycleKey)"));
  assert.ok(workerSource.includes(String.raw`Number(cycleMatch[5]) % 15 !== 0`));
  assert.ok(workerSource.includes('const mission = "service health check, repository quality check, source security audit, and repository inventory inspection"'));
  assert.ok(workerSource.includes("allowDeterministicFallback: false"));
  assert.ok(workerSource.includes("aiInferenceUsed: false"));
});

test("D1 reservation is serialized, leased, and prevents competing package inserts", () => {
  assert.ok(workerSource.includes("CREATE TABLE IF NOT EXISTS intelligence_mission_generator_lock"));
  assert.ok(workerSource.includes("CREATE TRIGGER IF NOT EXISTS intelligence_mission_generator_lock_guard"));
  assert.ok(workerSource.includes("CREATE TABLE IF NOT EXISTS intelligence_work_packages"));
  assert.ok(workerSource.indexOf("CREATE TABLE IF NOT EXISTS intelligence_work_packages") <
    workerSource.indexOf("CREATE TRIGGER IF NOT EXISTS intelligence_mission_generator_lock_guard"));
  assert.ok(workerSource.includes("BEFORE INSERT ON intelligence_work_packages"));
  assert.ok(workerSource.includes("package_id <> NEW.id"));
  assert.ok(workerSource.includes("expires_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP"));
  assert.ok(workerSource.includes("datetime(expires_at) > datetime('now')"));
  assert.ok(workerSource.includes("datetime('now','+2 minutes')"));
  assert.ok(workerSource.includes("INSERT INTO intelligence_mission_generator_lock(id,cycle_key,package_id,status,expires_at,updated_at)"));
  assert.ok(workerSource.includes("wp.status IN ('queued','in_progress','waiting_retry')"));
  assert.ok(workerSource.includes("runnable.action_type NOT IN ('inspect_repository','propose_code_patch')"));
  assert.ok(workerSource.includes("active.status IN ('accepted','retry_wait','in_progress')"));
  assert.ok(workerSource.includes("options?.ignoreAttentionRequiredBlockers === true"));
  assert.ok(workerSource.includes(".bind(cycleKey, packageId, ignoreDeferredAiOnly, ignoreAttentionRequired, ignoreDeferredAiOnly, ignoreAttentionRequired).run()"));
  assert.ok(workerSource.includes("active_work_or_generator_reservation_exists"));
  assert.ok(workerSource.includes("finally {\n    if (generatorSlotReserved)"));
  assert.ok(workerSource.includes("releaseIntelligenceMissionGeneratorSlot(env, packageId)"));
});


test("scheduled routine mission creates four deterministic checks including bounded repository inventory", () => {
  const plan = buildDeterministicRoutinePlan(
    "service health check, repository quality check, source security audit, and repository inventory inspection"
  );
  assert.ok(plan);
  assert.deepEqual(plan.tasks.map(task => task.actionType), [
    "service_health_report",
    "repository_quality_check",
    "source_security_audit",
    "inspect_repository"
  ]);
  const inventory = plan.tasks.find(task => task.actionType === "inspect_repository");
  assert.deepEqual(inventory.paths, ["@app-inventory"]);
  assert.equal(plan.acceptanceCriteria.length, 6);
});

test("explicit repository inventory requests still create an inventory task", () => {
  const plan = buildDeterministicRoutinePlan("inspect repository architecture and API routes");
  assert.ok(plan);
  assert.ok(plan.tasks.some(task => task.actionType === "inspect_repository"));
});
