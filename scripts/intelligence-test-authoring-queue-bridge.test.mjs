import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactTestAuthoringQueue, enqueueNextTestAuthoringMission, persistSelfEvolutionMissionStateAtomically, persistTestAuthoringQueueAtomically, reconcileTestAuthoringMissionStatuses, validateTestAuthoringCrossStoreState, validateTestAuthoringQueueIdentityUniqueness } from "./intelligence-test-authoring-queue-bridge.mjs";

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
    targetPath: "scripts/intelligence-example.test.mjs",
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
  const state = { schemaVersion: 1, missions: [mission()] };
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA, queuedAt: "2026-12-12T00:00:00.000Z" });
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, true);
  assert.equal(queue.missions.length, 1);
  assert.equal(queue.missions[0].status, "queued");
  assert.equal(queue.missions[0].attempts, 0);
  assert.equal(queue.missions[0].targetPath, "scripts/intelligence-example.test.mjs");
  assert.equal(state.missions[0].status, "queued");
}));

test("rejects stale base SHA and production targets", () => withQueue(path => {
  const stale = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: [mission({ baseSha: "c".repeat(40) })] }, queuePath: path, currentBaseSha: SHA });
  const production = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: [mission({ targetPath: "worker.js" })] }, queuePath: path, currentBaseSha: SHA });
  assert.equal(stale.enqueued, false);
  assert.equal(production.enqueued, false);
}));

test("requires explicit AI lane and non-executable planned state", () => withQueue(path => {
  const items = [
    mission({ id: "evolution-0000000000000001", backlogId: "test_coverage_000000000001", requiresAI: false }),
    mission({ id: "evolution-0000000000000002", backlogId: "test_coverage_000000000002", lane: "manual_review" }),
    mission({ id: "evolution-0000000000000003", backlogId: "test_coverage_000000000003", executable: true }),
    mission({ id: "evolution-0000000000000004", backlogId: "test_coverage_000000000004", status: "manual_review" })
  ];
  const result = enqueueNextTestAuthoringMission({ missionState: { schemaVersion: 1, missions: items }, queuePath: path, currentBaseSha: SHA });
  assert.equal(result.enqueued, false);
}));

test("is idempotent and never duplicates an already queued mission", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission()] };
  assert.equal(enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA }).enqueued, true);
  const second = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  assert.equal(second.enqueued, false);
  assert.equal(second.reason, "no_current_eligible_test_authoring_mission");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).missions.length, 1);
}));

test("selects only the first eligible mission per invocation", () => withQueue(path => {
  const state = { schemaVersion: 1, missions: [mission(), mission({ id: "evolution-fedcba9876543210", backlogId: "test_coverage_fedcba987654" })] };
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  assert.equal(result.enqueued, true);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).missions.length, 1);
}));


test("requeues isolated_test_suite_failed once after a corrected generator contract", () => withQueue(path => {
  const prior = mission({ retryCount: 0 });
  const state = { schemaVersion: 1, missions: [prior] };
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: [], history: [{
    missionId: prior.id, backlogId: prior.backlogId, baseSha: SHA, targetPath: prior.targetPath,
    status: "failed", lastError: "isolated_test_suite_failed", attempts: 1
  }]}));
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, true);
  assert.equal(prior.status, "queued");
  assert.equal(prior.retryCount, 1);
  assert.equal(queue.missions[0].missionId, prior.id);
  assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
}));

test("requeues one transient failure once on the same immutable mission", () => withQueue(path => {
  const prior = mission({ retryCount: 0 });
  const state = { schemaVersion: 1, missions: [prior] };
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: [], history: [{
    missionId: prior.id, backlogId: prior.backlogId, baseSha: SHA, targetPath: prior.targetPath,
    status: "failed", lastError: "model_request_failed", attempts: 1
  }]}));
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, true);
  assert.equal(result.missionId, prior.id);
  assert.equal(prior.status, "queued");
  assert.equal(prior.retryCount, 1);
  assert.equal(queue.missions.length, 1);
  assert.equal(queue.history.length, 0);
  assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
}));

test("does not retry a second transient failure for the same mission", () => withQueue(path => {
  const prior = mission({ retryCount: 1 });
  const state = { schemaVersion: 1, missions: [prior] };
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: [], history: [{
    missionId: prior.id, backlogId: prior.backlogId, baseSha: SHA, targetPath: prior.targetPath,
    status: "failed", lastError: "model_request_failed", attempts: 2
  }]}));
  const result = enqueueNextTestAuthoringMission({ missionState: state, queuePath: path, currentBaseSha: SHA });
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, false);
  assert.equal(prior.status, "failed");
  assert.equal(queue.history.length, 1);
}));

test("terminal missions are compacted into bounded history without consuming active queue capacity", () => withQueue(path => {
  const terminal = Array.from({length: 100}, (_, i) => ({missionId: "evolution-" + String(i).padStart(16, "0"), status: i % 2 ? "failed" : "completed"}));
  const state = {schemaVersion: 1, missions: [mission()]};
  writeFileSync(path, JSON.stringify({schemaVersion: 1, missions: [...terminal], history: []}));
  const result = enqueueNextTestAuthoringMission({missionState: state, queuePath: path, currentBaseSha: SHA});
  const queue = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.enqueued, true);
  assert.equal(queue.missions.length, 1);
  assert.equal(queue.history.length, 100);
}));

test("terminal history prevents duplicate promotion while active capacity remains available", () => withQueue(path => {
  const prior = mission();
  const id = prior.id;
  writeFileSync(path, JSON.stringify({schemaVersion: 1, missions: [], history: [{missionId: id, status: "failed"}]}));
  const result = enqueueNextTestAuthoringMission({missionState: {schemaVersion: 1, missions: [prior]}, queuePath: path, currentBaseSha: SHA});
  assert.equal(result.enqueued, false);
  assert.equal(result.reason, "no_current_eligible_test_authoring_mission");
}));


test("reconciles failed queue history into self-evolution state and prevents stale re-enqueue", () => withQueue(path => {
  const prior = mission({retryCount: 1});
  const state = {schemaVersion: 1, missions: [prior]};
  writeFileSync(path, JSON.stringify({schemaVersion: 1, missions: [], history: [{
    missionId: prior.id, backlogId: prior.backlogId, baseSha: prior.baseSha, targetPath: prior.targetPath, status: "failed",
    lastError: "isolated_test_suite_not_verified_pass", finishedAt: "2026-12-18T01:00:00.000Z"
  }]}));
  const result = enqueueNextTestAuthoringMission({missionState: state, queuePath: path, currentBaseSha: SHA});
  assert.equal(result.enqueued, false);
  assert.equal(state.missions[0].status, "failed");
  assert.equal(state.missions[0].queueLastError, "isolated_test_suite_not_verified_pass");
  assert.equal(state.missions[0].finishedAt, "2026-12-18T01:00:00.000Z");
}));

test("maps active and terminal queue lifecycle states into the matching mission record", () => {
  const statuses = ["queued", "leased", "awaiting_merge", "completed", "failed"];
  for (const status of statuses) {
    const state = {schemaVersion: 1, missions: [mission()]};
    const queue = {missions: [{missionId: state.missions[0].id, status, updatedAt: "2026-12-18T01:00:00.000Z"}]};
    const result = reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-18T02:00:00.000Z");
    assert.equal(result.changed, 1);
    assert.equal(state.missions[0].status, status);
    assert.equal(state.missions[0].reconciledAt, "2026-12-18T02:00:00.000Z");
  }
});

test("terminal mission state repairs mismatched terminal and active queue records", () => {
  for (const terminalStatus of ["completed", "failed", "superseded"]) {
    for (const staleStatus of ["queued", "leased", "awaiting_merge", "completed", "failed"]) {
      if (terminalStatus === staleStatus) continue;
      const original = mission({status: terminalStatus});
      const state = {schemaVersion: 1, missions: [original]};
      const record = {
        missionId: original.id, status: staleStatus, baseSha: SHA,
        leaseToken: staleStatus === "leased" ? "lease-token-value-123456" : null,
        leaseRunId: staleStatus === "leased" ? "run-stale" : null,
        leaseStartedAt: staleStatus === "leased" ? "2026-12-18T23:00:00.000Z" : null,
        leaseExpiresAt: staleStatus === "leased" ? "2026-12-19T00:00:00.000Z" : null
      };
      const queue = {schemaVersion: 1, missions: [record], history: []};
      reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z");
      assert.equal(state.missions[0].status, terminalStatus);
      assert.equal(queue.missions.length, 0);
      assert.equal(queue.history[0].status, terminalStatus);
      assert.equal(queue.history[0].leaseToken, null);
      assert.equal(queue.history[0].leaseRunId, null);
      assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
    }
  }
});

test("refuses to retry a transient failure whose immutable mission identity differs", () => {
  for (const mismatch of [
    {backlogId: "test_coverage_ffffffffffff"},
    {baseSha: "c".repeat(40)},
    {targetPath: "scripts/other.test.mjs"}
  ]) {
    const original = mission({status: "awaiting_ai_quota"});
    const state = {schemaVersion: 1, missions: [original]};
    const record = {
      missionId: original.id, backlogId: original.backlogId, baseSha: original.baseSha,
      targetPath: original.targetPath, status: "failed",
      lastError: "model_request_failed"
    };
    Object.assign(record, mismatch);
    const queue = {schemaVersion: 1, missions: [], history: [record]};
    assert.throws(
      () => reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z", SHA),
      /test_authoring_retry_identity_mismatch/
    );
    assert.equal(original.status, "awaiting_ai_quota");
    assert.equal(original.retryCount, undefined);
    assert.equal(queue.history.length, 1);
  }
});

test("does not spend retry budget on a transient failure from a stale base", () => {
  const original = mission({status: "awaiting_ai_quota", baseSha: "c".repeat(40), retryCount: 0});
  const state = {schemaVersion: 1, missions: [original]};
  const queue = {schemaVersion: 1, missions: [], history: [{
    missionId: original.id, backlogId: original.backlogId, baseSha: original.baseSha,
    targetPath: original.targetPath, status: "failed",
    lastError: "isolated_test_suite_not_verified_pass"
  }]};
  reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z", SHA);
  assert.equal(original.status, "failed");
  assert.equal(original.retryCount, 0);
  assert.equal(queue.history.length, 1);
  assert.equal(queue.history[0].status, "failed");
});

test("recovers an invalid lease to queued only when immutable mission identity matches", () => {
  const original = mission({status:"leased"});
  const state = {schemaVersion:1,missions:[original]};
  const record = {
    missionId:original.id,backlogId:original.backlogId,baseSha:original.baseSha,
    targetPath:original.targetPath,status:"leased",
    leaseToken:"",leaseRunId:"run-invalid",
    leaseStartedAt:"2026-12-19T00:00:00.000Z",leaseExpiresAt:"invalid"
  };
  const queue = {schemaVersion:1,missions:[record],history:[]};
  reconcileTestAuthoringMissionStatuses(state,queue,"2026-12-19T01:00:00.000Z",SHA);
  assert.equal(record.status,"queued");
  assert.equal(record.leaseToken,null);
  assert.equal(record.leaseRunId,null);
  assert.equal(record.leaseStartedAt,null);
  assert.equal(record.leaseExpiresAt,null);
  assert.equal(record.lastError,"invalid_lease_recovered_to_queue");
  assert.equal(record.reconciliationRequired,false);
  assert.equal(original.status,"queued");
  assert.equal(validateTestAuthoringCrossStoreState(state,queue).valid,true);
});

test("keeps an invalid lease quarantined when immutable mission identity differs", () => {
  const original = mission({status:"leased"});
  const state = {schemaVersion:1,missions:[original]};
  const record = {
    missionId:original.id,backlogId:original.backlogId,baseSha:"c".repeat(40),
    targetPath:original.targetPath,status:"leased",
    leaseToken:"",leaseRunId:"run-invalid",
    leaseStartedAt:"2026-12-19T00:00:00.000Z",leaseExpiresAt:"invalid",
    reconciliationRequired:true,lastReconcileError:"lease_evidence_invalid"
  };
  const queue = {schemaVersion:1,missions:[record],history:[]};
  reconcileTestAuthoringMissionStatuses(state,queue,"2026-12-19T01:00:00.000Z",SHA);
  assert.equal(record.status,"leased");
  assert.equal(record.reconciliationRequired,true);
  assert.equal(record.lastReconcileError,"lease_evidence_invalid");
  assert.equal(record.leaseRunId,"run-invalid");
  assert.equal(original.status,"leased");
  assert.equal(validateTestAuthoringCrossStoreState(state,queue).valid,false);
  assert.equal(validateTestAuthoringCrossStoreState(state,queue).reason,
    "test_authoring_active_queue_identity_mismatch");
});

test("accepts quarantined invalid lease evidence without treating it as executable", () => {
  const original = mission({status:"leased"});
  const state = {schemaVersion:1,missions:[original]};
  const queue = {schemaVersion:1,missions:[{
    missionId:original.id,backlogId:original.backlogId,baseSha:SHA,targetPath:original.targetPath,
    status:"leased",leaseExpiresAt:"invalid",reconciliationRequired:true,
    lastReconcileError:"lease_evidence_invalid"
  }],history:[]};
  assert.equal(validateTestAuthoringCrossStoreState(state,queue).valid,true);
});

test("preserves bounded executor diagnostics in the durable mission record", () => {
  const original = mission({status: "awaiting_ai_quota"});
  const diagnostics = {
    stage: "generated_test_contract",
    reason: "callable_assert_default_import_required",
    stderrExcerpt: "AssertionError: assert is not a function"
  };
  const state = {schemaVersion: 1, missions: [original]};
  const queue = {schemaVersion: 1, missions: [{
    missionId: original.id, status: "failed", baseSha: SHA,
    lastError: "generated_test_contract_invalid",
    lastDiagnostics: diagnostics,
    finishedAt: "2026-12-19T01:00:00.000Z"
  }], history: []};
  reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T02:00:00.000Z");
  assert.equal(original.status, "failed");
  assert.equal(original.queueLastError, "generated_test_contract_invalid");
  assert.deepEqual(original.queueLastDiagnostics, diagnostics);
  assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
});


test("clears prior diagnostics when a same-base retry is prepared", () => {
  const original = mission({status: "awaiting_ai_quota", retryCount: 0, queueLastDiagnostics: {stage: "old_attempt"}});
  const state = {schemaVersion: 1, missions: [original]};
  const queue = {schemaVersion: 1, missions: [], history: [{
    missionId: original.id, backlogId: original.backlogId, baseSha: SHA,
    targetPath: original.targetPath, status: "failed",
    lastError: "generated_test_contract_invalid",
    lastDiagnostics: {stage: "old_attempt", reason: "invalid_import"}
  }]};
  reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T03:00:00.000Z", SHA);
  assert.equal(original.retryCount, 1);
  assert.equal(original.queueLastError, undefined);
  assert.equal(original.queueLastDiagnostics, undefined);
  assert.equal(queue.history.some(item => item.missionId === original.id), false);
});

test("failed executor record retires a still-active AI-quota mission", () => {
  const original = mission({status: "awaiting_ai_quota"});
  const state = {schemaVersion: 1, missions: [original]};
  const queue = {schemaVersion: 1, missions: [{
    missionId: original.id, status: "failed", baseSha: SHA,
    lastError: "isolated_test_suite_not_verified_pass",
    finishedAt: "2026-12-18T01:00:00.000Z"
  }], history: []};
  reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z");
  assert.equal(state.missions[0].status, "failed");
  assert.equal(state.missions[0].queueStatus, "failed");
  assert.equal(queue.missions.length, 0);
  assert.equal(queue.history[0].status, "failed");
  assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
});


test("active queue state takes precedence over stale terminal history for the same mission", () => {
  const active = {missionId: "evolution-0123456789abcdef", status: "queued"};
  const stale = {missionId: active.missionId, status: "failed"};
  const queue = compactTestAuthoringQueue({schemaVersion: 1, missions: [active], history: [stale]});
  assert.deepEqual(queue.missions, [active]);
  assert.deepEqual(queue.history, []);
  const state = {schemaVersion: 1, missions: [mission()]};
  reconcileTestAuthoringMissionStatuses(state, queue);
  assert.equal(state.missions[0].status, "queued");
});


test("cross-store reconciliation is idempotent and does not rewrite unchanged mission records", () => {
  const state = {schemaVersion: 1, missions: [mission()]};
  const queue = {missions: [{missionId: state.missions[0].id, status: "failed", lastError: "invalid_hunk_header", finishedAt: "2026-12-18T01:00:00.000Z"}]};
  const first = reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-18T02:00:00.000Z");
  const second = reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-18T03:00:00.000Z");
  assert.equal(first.changed, 1);
  assert.equal(second.changed, 0);
  assert.equal(state.missions[0].reconciledAt, "2026-12-18T02:00:00.000Z");
});

test("atomically persists cross-store mission reconciliation from the queue bridge", () => {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-mission-state-"));
  try {
    const path = join(root, "missions.json");
    const state = {schemaVersion: 1, missions: [mission()]};
    const queue = {missions: [{missionId: state.missions[0].id, status: "queued"}]};
    reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z");
    persistSelfEvolutionMissionStateAtomically(path, state);
    const persisted = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(persisted.missions[0].status, "queued");
    assert.equal(persisted.missions[0].queueStatus, "queued");
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});



test("terminal mission states retire stale queued executor items into history", () => {
  for (const status of ["completed", "failed", "superseded"]) {
    const original = mission({status});
    const state = {schemaVersion: 1, missions: [original]};
    const queued = {missionId: original.id, backlogId: original.backlogId, status: "queued", baseSha: SHA};
    const queue = {schemaVersion: 1, missions: [queued], history: []};
    const result = reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T03:00:00.000Z");
    assert.equal(result.changed, 1);
    assert.equal(queue.missions.length, 0);
    assert.equal(queue.history.length, 1);
    assert.equal(queue.history[0].status, status);
    assert.equal(state.missions[0].status, status);
    assert.equal(state.missions[0].queueStatus, status);
  }
});

test("does not supersede a queued item when its mission is still active", () => {
  const original = mission({status: "awaiting_ai_quota"});
  const state = {schemaVersion: 1, missions: [original]};
  const queued = {missionId: original.id, status: "queued", baseSha: SHA};
  const queue = {schemaVersion: 1, missions: [queued], history: []};
  reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T03:00:00.000Z");
  assert.equal(queue.missions.length, 1);
  assert.equal(queue.missions[0].status, "queued");
  assert.equal(state.missions[0].status, "queued");
});

test("atomically persists compacted queue and mission state independently", () => {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-cross-store-"));
  try {
    const queuePath = join(root, "queue.json");
    const missionPath = join(root, "missions.json");
    const state = {schemaVersion: 1, missions: [mission()]};
    const queue = {schemaVersion: 1, missions: [{missionId: state.missions[0].id, status: "completed"}], history: []};
    compactTestAuthoringQueue(queue);
    reconcileTestAuthoringMissionStatuses(state, queue, "2026-12-19T00:00:00.000Z");
    persistTestAuthoringQueueAtomically(queuePath, queue);
    persistSelfEvolutionMissionStateAtomically(missionPath, state);
    assert.equal(JSON.parse(readFileSync(queuePath, "utf8")).history[0].status, "completed");
    assert.equal(JSON.parse(readFileSync(missionPath, "utf8")).missions[0].status, "completed");
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});


test("reconciles a queue-first partial commit after the worker stops before mission-state persistence", () => {
  for (const status of ["queued","leased","awaiting_merge","completed","failed"]) {
    const durable = mission({status:"awaiting_ai_quota"});
    const state = {schemaVersion:1,missions:[durable]};
    const record = {
      missionId:durable.id, backlogId:durable.backlogId, baseSha:durable.baseSha,
      targetPath:durable.targetPath, status
    };
    if (status === "leased") Object.assign(record,{
      leaseToken:"lease-token-for-recovery-123456",leaseRunId:"run-recovered",
      leaseStartedAt:"2026-12-19T00:00:00.000Z",leaseExpiresAt:"2026-12-19T00:35:00.000Z"
    });
    const queue = {schemaVersion:1,missions:status==="completed"||status==="failed"?[]:[record],
      history:status==="completed"||status==="failed"?[record]:[]};
    // Simulate the crash window: queue rename completed, mission-state rename did not.
    const result = reconcileTestAuthoringMissionStatuses(state,queue,"2026-12-19T00:01:00.000Z");
    assert.equal(state.missions[0].status,status,status);
    assert.equal(state.missions[0].queueStatus,status,status);
    assert.equal(validateTestAuthoringCrossStoreState(state,queue).valid,true,status);
    assert.ok(result.changed >= 1,status);
  }
});

test("validates cross-store mission and queue status consistency", () => {
  const active = mission({status: "queued", queueStatus: "queued"});
  const queue = {schemaVersion: 1, missions: [{missionId: active.id, backlogId: active.backlogId, baseSha: active.baseSha, targetPath: active.targetPath, status: "queued"}], history: []};
  assert.deepEqual(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue), {valid: true});
  active.status = "leased";
  queue.missions[0] = {missionId: active.id, backlogId: active.backlogId, baseSha: active.baseSha, targetPath: active.targetPath, status: "leased", leaseToken: "lease-token-value-123456", leaseRunId: "run-123", leaseStartedAt: "2026-12-19T00:00:00.000Z", leaseExpiresAt: "2026-12-19T00:35:00.000Z"};
  assert.deepEqual(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue), {valid: true});
  active.status = "queued";
  assert.equal(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue).reason,
    "test_authoring_active_mission_queue_mismatch");
  active.status = "leased";
  queue.missions[0].leaseToken = "";
  assert.equal(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue).reason,
    "test_authoring_lease_evidence_invalid");
  queue.missions[0].leaseToken = "lease-token-value-123456";
  active.status = "completed";
  assert.equal(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue).reason,
    "test_authoring_terminal_mission_queue_mismatch");
  queue.missions[0].status = "completed";
  assert.deepEqual(validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: [active]}, queue), {valid: true});
});

test("rejects duplicate self-evolution mission IDs before cross-store matching", () => {
  const duplicate = mission();
  const result = validateTestAuthoringCrossStoreState(
    {schemaVersion: 1, missions: [duplicate, {...duplicate, status: "failed"}]},
    {schemaVersion: 1, missions: [], history: []}
  );
  assert.equal(result.valid, false);
  assert.equal(result.reason, "test_authoring_duplicate_or_invalid_mission_id");
});

test("rejects duplicate queue identities across active and history records", () => {
  const item = {missionId: "evolution-0123456789abcdef", status: "queued"};
  const queue = {schemaVersion: 1, missions: [item], history: [{...item, status: "completed"}]};
  const result = validateTestAuthoringCrossStoreState({schemaVersion: 1, missions: []}, queue);
  assert.equal(result.valid, false);
  assert.equal(result.reason, "test_authoring_duplicate_or_invalid_queue_id");
});

test("rejects active queue records without a corresponding durable mission", () => {
  const orphan = {missionId: "evolution-0123456789abcdef", status: "queued"};
  const result = validateTestAuthoringCrossStoreState(
    {schemaVersion: 1, missions: []},
    {schemaVersion: 1, missions: [orphan], history: []}
  );
  assert.equal(result.valid, false);
  assert.equal(result.reason, "test_authoring_active_queue_orphan");
  assert.equal(result.missionId, orphan.missionId);
});

test("rejects active queue records whose base, backlog, or target differs from the durable mission", () => {
  for (const field of ["baseSha", "backlogId", "targetPath"]) {
    const durable = mission();
    const record = {
      missionId: durable.id,
      backlogId: durable.backlogId,
      baseSha: durable.baseSha,
      targetPath: durable.targetPath,
      status: "queued"
    };
    record[field] = field === "baseSha" ? "c".repeat(40) :
      field === "backlogId" ? "test_coverage_fedcba987654" : "scripts/other.test.mjs";
    const result = validateTestAuthoringCrossStoreState(
      {schemaVersion: 1, missions: [durable]},
      {schemaVersion: 1, missions: [record], history: []}
    );
    assert.equal(result.valid, false, field);
    assert.equal(result.reason, "test_authoring_active_queue_identity_mismatch", field);
  }
});

test("queue promotion fails closed when an orphan active record exists", () => withQueue(path => {
  const orphan = {missionId: "evolution-fedcba9876543210", status: "queued", baseSha: SHA};
  writeFileSync(path, JSON.stringify({schemaVersion: 1, missions: [orphan], history: []}));
  assert.throws(() => enqueueNextTestAuthoringMission({
    missionState: {schemaVersion: 1, missions: [mission()]},
    queuePath: path,
    currentBaseSha: SHA
  }), /test_authoring_active_queue_orphan/);
  const persisted = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(persisted.missions.length, 1);
  assert.equal(persisted.missions[0].missionId, orphan.missionId);
}));


test("rejects duplicate active and historical queue IDs before compaction can hide them", () => {
  const duplicate = {missionId: "evolution-0123456789abcdef", status: "queued"};
  const queue = {schemaVersion: 1, missions: [duplicate], history: [{...duplicate, status: "completed"}]};
  const result = validateTestAuthoringQueueIdentityUniqueness(queue);
  assert.equal(result.valid, false);
  assert.equal(result.reason, "test_authoring_duplicate_or_invalid_queue_id");
});


test("retries a failed mission once and preserves the retry budget across repeated bridge calls", () => withQueue(path => {
  const prior = mission({retryCount:0});
  const state = {schemaVersion:1,missions:[prior]};
  const failedRecord = {
    missionId:prior.id,backlogId:prior.backlogId,baseSha:prior.baseSha,
    targetPath:prior.targetPath,status:"failed",lastError:"model_request_failed",attempts:1
  };
  writeFileSync(path, JSON.stringify({schemaVersion:1,missions:[],history:[failedRecord]}));
  const first = enqueueNextTestAuthoringMission({
    missionState:state,queuePath:path,currentBaseSha:SHA
  });
  assert.equal(first.enqueued,true);
  assert.equal(first.missionId,prior.id);
  assert.equal(prior.retryCount,1);
  assert.equal(prior.status,"queued");
  const second = enqueueNextTestAuthoringMission({
    missionState:state,queuePath:path,currentBaseSha:SHA
  });
  assert.equal(second.enqueued,false);
  const saved = JSON.parse(readFileSync(path,"utf8"));
  assert.equal(saved.missions.length,1);
  assert.equal(saved.missions[0].missionId,prior.id);
  assert.equal(saved.history.some(item=>item.missionId===prior.id),false);
  assert.equal(prior.status,"queued");
}));


test("routes non-exporting JavaScript missions to a deterministic no-AI lane", () => {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-js-static-"));
  const previous = process.cwd();
  try {
    process.chdir(root);
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/intelligence-example.mjs", "async function main() { return true; }\nfunction normalizeResult() { return null; }\n", "utf8");
    const state = { schemaVersion: 1, missions: [mission({
      sourcePath: "scripts/intelligence-example.mjs",
      targetPath: "scripts/intelligence-example.test.mjs"
    })] };
    const result = enqueueNextTestAuthoringMission({
      missionState: state, queuePath: join(root, "queue.json"), currentBaseSha: SHA
    });
    const queue = JSON.parse(readFileSync(join(root, "queue.json"), "utf8"));
    const item = queue.missions[0];
    assert.equal(result.enqueued, true);
    assert.equal(result.reclassified, 1);
    assert.equal(state.missions[0].lane, "deterministic_static_source_contract");
    assert.equal(state.missions[0].requiresAI, false);
    assert.equal(state.missions[0].deterministicStaticSourceContract, true);
    assert.equal(state.missions[0].status, "queued");
    assert.equal(item.lane, "deterministic_static_source_contract");
    assert.equal(item.requiresAI, false);
    assert.equal(item.aiRequired, false);
    assert.equal(item.sourcePath, "scripts/intelligence-example.mjs");
    assert.equal(item.authoringMode, "deterministic_static_source_contract");
    assert.equal(validateTestAuthoringCrossStoreState(state, queue).valid, true);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("reclassifies an already queued non-exporting JavaScript mission without duplicating it", () => {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-js-queued-"));
  const previous = process.cwd();
  try {
    process.chdir(root);
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/intelligence-example.mjs", "function main() { return true; }\n", "utf8");
    const prior = mission({
      sourcePath: "scripts/intelligence-example.mjs",
      targetPath: "scripts/intelligence-example.test.mjs",
      status: "queued"
    });
    const item = {
      missionId: prior.id, backlogId: prior.backlogId, baseSha: SHA,
      targetPath: prior.targetPath, status: "queued", lane: "ai_assisted",
      requiresAI: true, attempts: 0
    };
    const path = join(root, "queue.json");
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: [item], history: [] }));
    const result = enqueueNextTestAuthoringMission({
      missionState: { schemaVersion: 1, missions: [prior] },
      queuePath: path, currentBaseSha: SHA
    });
    const saved = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(result.enqueued, false);
    assert.equal(result.reclassified, 1);
    assert.equal(saved.missions.length, 1);
    assert.equal(saved.missions[0].lane, "deterministic_static_source_contract");
    assert.equal(saved.missions[0].requiresAI, false);
    assert.equal(saved.missions[0].aiRequired, false);
    assert.equal(saved.missions[0].sourcePath, "scripts/intelligence-example.mjs");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps exported JavaScript modules in the AI-assisted lane", () => {
  const root = mkdtempSync(join(tmpdir(), "test-authoring-js-exported-"));
  const previous = process.cwd();
  try {
    process.chdir(root);
    mkdirSync("scripts", { recursive: true });
    writeFileSync("scripts/intelligence-example.mjs", "export function main() { return true; }\n", "utf8");
    const state = { schemaVersion: 1, missions: [mission({
      sourcePath: "scripts/intelligence-example.mjs",
      targetPath: "scripts/intelligence-example.test.mjs"
    })] };
    const result = enqueueNextTestAuthoringMission({
      missionState: state, queuePath: join(root, "queue.json"), currentBaseSha: SHA
    });
    const queue = JSON.parse(readFileSync(join(root, "queue.json"), "utf8"));
    assert.equal(result.enqueued, true);
    assert.equal(result.reclassified, 0);
    assert.equal(state.missions[0].lane, "ai_assisted");
    assert.equal(state.missions[0].requiresAI, true);
    assert.equal(queue.missions[0].lane, "ai_assisted");
    assert.equal(queue.missions[0].requiresAI, true);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
