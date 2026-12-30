import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordSelfEvolutionMissionPlan, readSelfEvolutionMissionState } from "./intelligence-self-evolution-mission-store.mjs";

function fixture(lane = "ai_assisted", id = "evolution-0123456789abcdef") {
  return {
    digest: "a".repeat(64),
    missionPlan: {
      mode: "self_evolution_mission_plan",
      status: "planned_not_executed",
      selected: {
        id, backlogId: "test_coverage_0123456789ab", priority: "high",
        capability: "repair", objective: "Add focused tests.", evidence: "No paired tests.",
        lane, requiresAI: lane === "ai_assisted", executable: false,
        reason: "Execution is not enabled.", targetPath: "scripts/example.test.mjs", baseSha: "b".repeat(40)
      }
    }
  };
}

test("records AI-assisted plans as awaiting quota, never executable", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    const result = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path, recordedAt: "2026-12-12T00:00:00.000Z" });
    const state = readSelfEvolutionMissionState(path);
    assert.equal(result.recorded, true);
    assert.equal(state.missions[0].status, "awaiting_ai_quota");
    assert.equal(state.missions[0].executable, false);
    assert.equal(state.missions[0].requiresAI, true);
    assert.equal(state.missions[0].targetPath, "scripts/example.test.mjs");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("records protected candidates for manual review", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    const result = recordSelfEvolutionMissionPlan({ assessment: fixture("manual_review"), statePath: path });
    assert.equal(result.status, "manual_review");
    assert.equal(readSelfEvolutionMissionState(path).missions.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("is idempotent for a repeated stable mission id", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    const second = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    assert.equal(second.recorded, false);
    assert.equal(second.duplicate, true);
    assert.equal(readSelfEvolutionMissionState(path).missions.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("reopens one transiently failed same-base mission for its bounded retry", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-retry-"));
  try {
    const path = join(root, "missions.json");
    recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    const state = readSelfEvolutionMissionState(path);
    state.missions[0].status = "failed";
    state.missions[0].queueStatus = "failed";
    state.missions[0].queueLastError = "model_request_failed";
    state.missions[0].queueLastDiagnostics = {stage: "model_response", reason: "invalid_json"};
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
    const result = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path, recordedAt: "2026-12-19T00:00:00.000Z" });
    const reopened = readSelfEvolutionMissionState(path).missions[0];
    assert.equal(result.recorded, true);
    assert.equal(result.retried, true);
    assert.equal(reopened.status, "awaiting_ai_quota");
    assert.equal(reopened.retryCount, 1);
    assert.equal(reopened.queueStatus, undefined);
    assert.equal(reopened.queueLastDiagnostics, undefined);
    const exhaustedState = readSelfEvolutionMissionState(path);
    exhaustedState.missions[0].status = "failed";
    exhaustedState.missions[0].queueLastError = "model_request_failed";
    writeFileSync(path, JSON.stringify(exhaustedState, null, 2) + "\n");
    const exhausted = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path, recordedAt: "2026-12-19T01:00:00.000Z" });
    assert.equal(exhausted.recorded, false);
    assert.equal(readSelfEvolutionMissionState(path).missions[0].status, "failed");
    assert.equal(readSelfEvolutionMissionState(path).missions[0].retryCount, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("retries deterministic Python missions into awaiting_execution, never the AI quota lane", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-python-retry-"));
  try {
    const path = join(root, "missions.json");
    const assessment = fixture("deterministic_python_static_contract");
    const selected = assessment.missionPlan.selected;
    selected.requiresAI = false;
    selected.deterministicPythonStaticContract = true;
    selected.sourcePath = "scripts/example.py";
    selected.targetPath = "scripts/test_example.py";
    selected.reason = "bounded deterministic Python static contract";
    recordSelfEvolutionMissionPlan({ assessment, statePath: path });
    const state = readSelfEvolutionMissionState(path);
    state.missions[0].status = "failed";
    state.missions[0].queueStatus = "failed";
    state.missions[0].queueLastError = "isolated_test_suite_failed";
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
    const result = recordSelfEvolutionMissionPlan({ assessment, statePath: path, recordedAt: "2026-12-25T17:00:00.000Z" });
    const retried = readSelfEvolutionMissionState(path).missions[0];
    assert.equal(result.retried, true);
    assert.equal(retried.status, "awaiting_execution");
    assert.equal(retried.requiresAI, false);
    assert.equal(retried.retryCount, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("records deterministic JavaScript source-contract missions as awaiting_execution without AI", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-js-static-"));
  try {
    const path = join(root, "missions.json");
    const assessment = fixture("deterministic_static_source_contract");
    const selected = assessment.missionPlan.selected;
    selected.requiresAI = false;
    selected.sourcePath = "scripts/example.mjs";
    selected.targetPath = "scripts/example.test.mjs";
    selected.sourceHasExports = false;
    selected.deterministicStaticSourceContract = true;
    selected.reason = "bounded deterministic JavaScript source contract";
    const result = recordSelfEvolutionMissionPlan({ assessment, statePath: path });
    const mission = readSelfEvolutionMissionState(path).missions[0];
    assert.equal(result.recorded, true);
    assert.equal(result.status, "awaiting_execution");
    assert.equal(mission.status, "awaiting_execution");
    assert.equal(mission.requiresAI, false);
    assert.equal(mission.sourcePath, "scripts/example.mjs");
    assert.equal(mission.sourceHasExports, false);
    assert.equal(mission.deterministicStaticSourceContract, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects deterministic JavaScript missions without the exact static-source marker", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-js-static-invalid-"));
  try {
    const assessment = fixture("deterministic_static_source_contract");
    const selected = assessment.missionPlan.selected;
    selected.requiresAI = false;
    selected.sourcePath = "scripts/example.mjs";
    selected.targetPath = "scripts/example.test.mjs";
    selected.sourceHasExports = false;
    selected.deterministicStaticSourceContract = false;
    assert.throws(() => recordSelfEvolutionMissionPlan({
      assessment, statePath: join(root, "missions.json")
    }), /rejected/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects reopening a failed mission when immutable identity differs", () => {
  for (const mismatch of [
    {backlogId: "test_coverage_ffffffffffff"},
    {baseSha: "c".repeat(40)},
    {targetPath: "scripts/other.test.mjs"}
  ]) {
    const root = mkdtempSync(join(tmpdir(), "evolution-store-identity-"));
    try {
      const path = join(root, "missions.json");
      recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
      const state = readSelfEvolutionMissionState(path);
      state.missions[0].status = "failed";
      state.missions[0].queueLastError = "model_request_failed";
      Object.assign(state.missions[0], mismatch);
      writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
      assert.throws(
        () => recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path }),
        /self_evolution_existing_mission_identity_mismatch/
      );
      assert.equal(readSelfEvolutionMissionState(path).missions[0].status, "failed");
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test("does not reopen a permanently failed same-base mission", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-no-retry-"));
  try {
    const path = join(root, "missions.json");
    recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    const state = readSelfEvolutionMissionState(path);
    state.missions[0].status = "failed";
    state.missions[0].queueLastError = "invalid_hunk_header";
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
    const result = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    assert.equal(result.recorded, false);
    assert.equal(result.duplicate, true);
    assert.equal(readSelfEvolutionMissionState(path).missions[0].status, "failed");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects executable or malformed plans", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    const bad = fixture();
    bad.missionPlan.selected.executable = true;
    assert.throws(() => recordSelfEvolutionMissionPlan({ assessment: bad, statePath: path }), /rejected/);
    assert.equal(readSelfEvolutionMissionState(path).missions.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("does not create state when the assessment has no mission", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    const result = recordSelfEvolutionMissionPlan({ assessment: { missionPlan: { status: "empty" } }, statePath: path });
    assert.equal(result.recorded, false);
    assert.equal(result.reason, "no_actionable_mission_plan");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects AI test-authoring plans with a production target", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const bad = fixture();
    bad.missionPlan.selected.targetPath = "worker.js";
    assert.throws(() => recordSelfEvolutionMissionPlan({ assessment: bad, statePath: join(root, "missions.json") }), /rejected/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test("supersedes an active mission when the same backlog item is replanned for a new base SHA", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-"));
  try {
    const path = join(root, "missions.json");
    const first = fixture("ai_assisted", "evolution-1111111111111111");
    recordSelfEvolutionMissionPlan({ assessment: first, statePath: path, recordedAt: "2026-12-12T00:00:00.000Z" });
    const next = fixture("ai_assisted", "evolution-2222222222222222");
    next.missionPlan.selected.baseSha = "c".repeat(40);
    recordSelfEvolutionMissionPlan({ assessment: next, statePath: path, recordedAt: "2026-12-12T01:00:00.000Z" });
    const missions = readSelfEvolutionMissionState(path).missions;
    assert.equal(missions.length, 2);
    assert.equal(missions[0].status, "superseded");
    assert.equal(missions[0].supersededAt, "2026-12-12T01:00:00.000Z");
    assert.equal(missions[1].status, "awaiting_ai_quota");
    assert.equal(missions[1].baseSha, "c".repeat(40));
  } finally { rmSync(root, { recursive: true, force: true }); }
});



test("supersedes a queued mission when its backlog item is replanned for a new base SHA", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-queued-supersede-"));
  try {
    const path = join(root, "missions.json");
    recordSelfEvolutionMissionPlan({ assessment: fixture("ai_assisted", "evolution-3333333333333333"), statePath: path });
    const state = readSelfEvolutionMissionState(path);
    state.missions[0].status = "queued";
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
    const next = fixture("ai_assisted", "evolution-4444444444444444");
    next.missionPlan.selected.baseSha = "c".repeat(40);
    recordSelfEvolutionMissionPlan({ assessment: next, statePath: path, recordedAt: "2026-12-12T02:00:00.000Z" });
    const missions = readSelfEvolutionMissionState(path).missions;
    assert.equal(missions[0].status, "superseded");
    assert.equal(missions[0].supersededAt, "2026-12-12T02:00:00.000Z");
    assert.equal(missions[1].status, "awaiting_ai_quota");
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test("preserves all nonterminal missions when compacting a full mission history", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-preserve-active-"));
  try {
    const path = join(root, "missions.json");
    const activeStatuses = ["awaiting_ai_quota", "awaiting_execution", "manual_review", "queued"];
    const active = activeStatuses.map((status, index) => ({
      id: "active-" + index, backlogId: "pending-" + index, baseSha: "a".repeat(40), status
    }));
    const terminal = Array.from({ length: 246 }, (_, index) => ({
      id: "history-" + index, backlogId: "history-backlog-" + index,
      baseSha: "a".repeat(40), status: ["completed", "failed", "superseded"][index % 3]
    }));
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: [...active, ...terminal] }, null, 2) + "\n");
    const result = recordSelfEvolutionMissionPlan({
      assessment: fixture("ai_assisted", "evolution-5555555555555555"),
      statePath: path
    });
    const saved = readSelfEvolutionMissionState(path);
    assert.equal(result.recorded, true);
    assert.equal(saved.missions.length, 250);
    for (const item of active) {
      assert.ok(saved.missions.some(mission => mission.id === item.id && mission.status === item.status),
        "nonterminal mission must survive history compaction: " + item.status);
    }
    assert.ok(saved.missions.some(mission => mission.id === "evolution-5555555555555555"));
    assert.equal(saved.missions.some(mission => mission.id === "history-0"), false,
      "oldest terminal history should be compacted before active work");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects a new mission rather than evicting work when all history slots are active", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-active-cap-"));
  try {
    const path = join(root, "missions.json");
    const active = Array.from({ length: 250 }, (_, index) => ({
      id: "active-" + index, backlogId: "pending-" + index,
      baseSha: "a".repeat(40), status: "awaiting_execution"
    }));
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, missions: active }, null, 2) + "\n");
    assert.throws(() => recordSelfEvolutionMissionPlan({
      assessment: fixture("ai_assisted", "evolution-6666666666666666"),
      statePath: path
    }), /active_mission_limit_exceeded/);
    assert.equal(readSelfEvolutionMissionState(path).missions.length, 250);
    assert.equal(readSelfEvolutionMissionState(path).missions[0].id, "active-0");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("supersedes an awaiting-execution mission when its backlog item is replanned for a new base SHA", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-execution-supersede-"));
  try {
    const path = join(root, "missions.json");
    recordSelfEvolutionMissionPlan({ assessment: fixture("ai_assisted", "evolution-7777777777777777"), statePath: path });
    const state = readSelfEvolutionMissionState(path);
    state.missions[0].status = "awaiting_execution";
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
    const next = fixture("ai_assisted", "evolution-8888888888888888");
    next.missionPlan.selected.baseSha = "c".repeat(40);
    recordSelfEvolutionMissionPlan({ assessment: next, statePath: path, recordedAt: "2026-12-12T03:00:00.000Z" });
    const missions = readSelfEvolutionMissionState(path).missions;
    assert.equal(missions[0].status, "superseded");
    assert.equal(missions[0].supersededAt, "2026-12-12T03:00:00.000Z");
    assert.equal(missions[1].status, "awaiting_ai_quota");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("cleans its unique atomic temporary directory after persisting a mission", () => {
  const root = mkdtempSync(join(tmpdir(), "evolution-store-temp-"));
  try {
    const path = join(root, "missions.json");
    const result = recordSelfEvolutionMissionPlan({ assessment: fixture(), statePath: path });
    assert.equal(result.recorded, true);
    assert.equal(readdirSync(root).includes("missions.json"), true);
    assert.equal(readdirSync(root).some(name => name.startsWith("missions.json.tmp-")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
