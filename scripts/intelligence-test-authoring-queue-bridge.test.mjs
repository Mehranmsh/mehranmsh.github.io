import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueNextTestAuthoringMission } from "./intelligence-test-authoring-queue-bridge.mjs";

const SHA = "b".repeat(40);
function mission(overrides = {}) {
  return {
    id: "evolution-0123456789abcdef",
    backlogId: "test_coverage_0123456789ab",
    lane: "ai_assisted",
    requiresAI: true,
    executable: false,
    status: "awaiting_ai_quota",
    baseSha: SHA,
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs",
    objective: "Add focused regression tests for the uncovered module.",
    evidence: "No paired tests were found.",
    priority: "high",
    ...overrides
  };
}
function withQueue(run) {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-queue-"));
  try { run(join(root, "queue.json")); } finally { rmSync(root, { recursive: true, force: true }); }
}

test("promotes exactly one eligible mission without making it executable", () => withQueue(path => {
  const result = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: [mission()] }, queuePath: path, currentBaseSha: SHA, sourceExists: () => true, queuedAt: "2026-12-12T00:00:00.000Z" });
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, true);
  assert.equal(queue.missions.length, 1);
  assert.equal(queue.missions[0].status, "queued");
  assert.equal(queue.missions[0].attempts, 0);
  assert.equal(queue.missions[0].targetPath, "scripts/example.test.mjs");
}));

test("refreshes stale base SHA but rejects production targets", () => withQueue(path => {
  const staleSha = "c".repeat(40);
  const stale = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: [mission({ baseSha: staleSha })] }, queuePath: path, currentBaseSha: SHA, sourceExists: () => true });
  const queued = JSON.parse(readFileSync(path, "utf8")).missions[0];
  const production = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: [mission({ targetPath: "worker.js" })] }, queuePath: path, currentBaseSha: SHA });
  assert.equal(stale.enqueued, true);
  assert.equal(stale.refreshed, true);
  assert.equal(queued.baseSha, SHA);
  assert.equal(queued.refreshedFromBaseSha, staleSha);
  assert.equal(production.enqueued, false);
}));

test("requires explicit AI lane and non-executable planned state", () => withQueue(path => {
  const items = [
    mission({ requiresAI: false }),
    mission({ lane: "manual_review" }),
    mission({ executable: true }),
    mission({ status: "manual_review" })
  ];
  const result = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: items }, queuePath: path, currentBaseSha: SHA });
  assert.equal(result.enqueued, false);
}));

test("is idempotent and never duplicates an already queued mission", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission()] };
  assert.equal(enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA }).enqueued, true);
  const second = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  assert.equal(second.enqueued, false);
  assert.equal(second.reason, "no_revalidated_test_authoring_mission");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).missions.length, 1);
}));

test("selects only the first eligible mission per invocation", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission(), mission({ id: "evolution-fedcba9876543210", backlogId: "test_coverage_fedcba987654" })] };
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  assert.equal(result.enqueued, true);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).missions.length, 1);
}));

test("skips an already recorded mission and advances to the next eligible mission", () => withQueue(path => {
  const first = mission();
  const second = mission({
    id: "evolution-fedcba9876543210",
    backlogId: "test_coverage_fedcba987654",
    sourcePath: "scripts/second-example.mjs",
    targetPath: "scripts/second-example.test.mjs"
  });
  writeFileSync(path, JSON.stringify({
    schemaVersion: 1,
    missions: [{
      missionId: first.id,
      backlogId: first.backlogId,
      baseSha: SHA,
      sourcePath: first.sourcePath,
      targetPath: first.targetPath,
      status: "awaiting_merge"
    }]
  }));
  const result = enqueueNextTestAuthoringMission({
    missionState: { schemaVersion: 1, missions: [first, second] },
    queuePath: path,
    currentBaseSha: SHA,
    sourceExists: () => true
  });
  const queued = JSON.parse(readFileSync(path, "utf8")).missions;
  assert.equal(result.enqueued, true);
  assert.equal(result.missionId, second.id);
  assert.equal(queued.length, 2);
  assert.equal(queued[1].missionId, second.id);
  assert.equal(queued[1].status, "queued");
}));

test("recovers a same-SHA isolated-test failure once with preserved diagnostics", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission()] };
  const existing = {
    schemaVersion: 1,
    missions: [{
      missionId: "evolution-0123456789abcdef",
      backlogId: "test_coverage_0123456789ab",
      baseSha: SHA,
      targetPath: "scripts/example.test.mjs",
      status: "failed",
      lastError: "isolated_test_suite_not_verified_pass",
      lastDiagnostics: { evidence: { failureClass: "assertion", failedTests: ["expected contract"] } },
      finishedAt: "2026-12-12T00:00:00.000Z"
    }]
  };
  writeFileSync(path, JSON.stringify(existing));
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA, sourceExists: () => true, queuedAt: "2026-12-13T00:00:00.000Z" });
  const recovered = JSON.parse(readFileSync(path, "utf8")).missions[0];
  assert.equal(result.enqueued, true);
  assert.equal(result.recovered, true);
  assert.equal(recovered.status, "queued");
  assert.equal(recovered.testFailureRetries, 1);
  assert.equal(recovered.lastDiagnostics.evidence.failedTests[0], "expected contract");
  assert.equal("finishedAt" in recovered, false);
}));

test("does not recover unrelated, stale, or already retried terminal failures", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission()] };
  const variants = [
    { lastError: "model_output_not_json" },
    { lastError: "isolated_test_suite_not_verified_pass", lastDiagnostics: null },
    { lastError: "isolated_test_suite_not_verified_pass", testFailureRetries: 1 }
  ];
  for (const variant of variants) {
    const existing = { schemaVersion: 1, missions: [{
      missionId: "evolution-0123456789abcdef", baseSha: SHA, status: "failed",
      lastDiagnostics: { evidence: { failureClass: "assertion" } }, ...variant
    }] };
    writeFileSync(path, JSON.stringify(existing));
    const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA, sourceExists: () => true });
    assert.equal(result.enqueued, false);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).missions[0].status, "failed");
  }
}));

test("refreshes a stale mission to current main SHA after source and target revalidation", () => withQueue(path => {
  const staleSha = "a".repeat(40);
  const state = { schemaVersion: 1, missions: [mission({ baseSha: staleSha })] };
  const result = enqueueNextTestAuthoringMission({
    missionState: state, queuePath: path, currentBaseSha: SHA,
    sourceExists: candidate => candidate === "scripts/example.mjs"
  });
  const queued = JSON.parse(readFileSync(path, "utf8")).missions[0];
  assert.equal(result.enqueued, true);
  assert.equal(result.refreshed, true);
  assert.equal(queued.baseSha, SHA);
  assert.equal(queued.refreshedFromBaseSha, staleSha);
  assert.equal(queued.sourcePath, "scripts/example.mjs");
}));

test("does not enqueue stale missions when the source no longer exists or target mismatches", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission({ baseSha: "a".repeat(40) })] };
  const missing = enqueueNextTestAuthoringMission({
    missionState: state, queuePath: path, currentBaseSha: SHA, sourceExists: () => false
  });
  assert.equal(missing.enqueued, false);
  const mismatched = enqueueNextTestAuthoringMission({
    missionState: { schemaVersion: 1, missions: [mission({ targetPath: "scripts/other.test.mjs" })] },
    queuePath: path, currentBaseSha: SHA, sourceExists: () => true
  });
  assert.equal(mismatched.enqueued, false);
}));

test("does not enqueue Python missions until the executor has a Python test runner", () => withQueue(path => {
  const result = enqueueNextTestAuthoringMission({
    missionState: { schemaVersion: 1, missions: [mission({
      sourcePath: "scripts/test-intelligence-staging-ui.py",
      targetPath: undefined,
      objective: "Add focused tests for scripts/test-intelligence-staging-ui.py"
    })] },
    queuePath: path, currentBaseSha: SHA,
    sourceExists: candidate => candidate === "scripts/test-intelligence-staging-ui.py"
  });
  assert.equal(result.enqueued, false);
  assert.equal(result.reason, "no_revalidated_test_authoring_mission");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).missions.length, 0);
}));

test("preserves .js and .cjs source extensions when deriving isolated test targets", () => withQueue(path => {
  for (const [extension, expectedTarget] of [["js", "scripts/example.test.js"], ["cjs", "scripts/example.test.cjs"]]) {
    const sourcePath = "scripts/example." + extension;
    const targetPath = "scripts/example.test." + extension;
    const result = enqueueNextTestAuthoringMission({
      missionState: { schemaVersion: 1, missions: [mission({
        id: "evolution-" + (extension === "js" ? "1111111111111111" : "2222222222222222"),
        backlogId: "test_coverage_" + (extension === "js" ? "111111111111" : "222222222222"),
        sourcePath,
        targetPath
      })] },
      queuePath: path,
      currentBaseSha: SHA,
      sourceExists: candidate => candidate === sourcePath
    });
    assert.equal(result.enqueued, true);
    assert.equal(result.targetPath, expectedTarget);
  }
}));

