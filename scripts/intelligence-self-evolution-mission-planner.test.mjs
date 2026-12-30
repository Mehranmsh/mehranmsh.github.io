import test from "node:test";
import assert from "node:assert/strict";
import { buildExcludedSelfEvolutionBacklogIds, planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";

test("mission planner selects one highest-priority evidence-backed candidate", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_aaaaaaaaaaaa", priority: "high", capability: "repair", evidence: "missing test", objective: "Add focused tests." },
    { id: "hourly_repair_schedule", priority: "high", capability: "autonomy", evidence: "schedule gap", objective: "Review schedule." },
    { id: "restore_diagnosis", priority: "critical", capability: "diagnostics", evidence: "missing core", objective: "Restore diagnosis." }
  ], { assessmentDigest: "digest", baseSha: "a".repeat(40) });
  assert.equal(plan.status, "planned_not_executed");
  assert.equal(plan.remaining, 2);
  assert.equal(plan.selected.backlogId, "restore_diagnosis");
  assert.equal(plan.selected.lane, "manual_review");
  assert.equal(plan.selected.executable, false);
  assert.equal(plan.selected.requiresAI, false);
  assert.equal(plan.selected.baseSha, "a".repeat(40));
  assert.equal(plan.guardrails.maxMissionsPerPlan, 1);
  assert.equal(plan.guardrails.queueMutation, false);
});

test("Python test-authoring candidates match the isolated unittest filename convention", () => {
  const plan = planNextSelfEvolutionMission([
    {
      id: "test_coverage_123456789abc",
      priority: "high",
      evidence: "Python module has no paired unittest file",
      objective: "Add focused Python contract tests.",
      sourcePath: "scripts/import-additional-instruments.py",
      targetPath: "scripts/test_import_additional_instruments.py",
      sourceHasExports: false
    }
  ], { baseSha: "a".repeat(40) });
  assert.equal(plan.selected.lane, "ai_assisted");
  assert.equal(plan.selected.requiresAI, true);
  assert.equal(plan.selected.targetPath, "scripts/test_import_additional_instruments.py");
  assert.equal(plan.selected.sourcePath, "scripts/import-additional-instruments.py");
  assert.equal(plan.selected.executable, false);
  assert.match(plan.selected.reason, /static_source_contract_test_authoring_lane/);
});

test("focused test-authoring candidates use the bounded Worker AI lane", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_0123456789ab", priority: "high", evidence: "test gap", objective: "Add tests.", sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs", sourceHasExports: true }
  ]);
  assert.equal(plan.selected.lane, "ai_assisted");
  assert.equal(plan.selected.requiresAI, true);
  assert.equal(plan.selected.targetPath, "scripts/example.test.mjs");
  assert.equal(plan.selected.executable, false);
  assert.equal(plan.selected.sourcePath, "scripts/example.mjs");
  assert.match(plan.selected.reason, /bounded_worker_ai_test_authoring_lane_available_plan_remains_non_executable/);
});

test("planner prioritizes allowlisted executable test targets over manual-review test gaps at equal priority", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_000000000001", priority: "medium", evidence: "Python gap", objective: "Review Python tests." },
    { id: "test_coverage_ffffffffffff", priority: "medium", evidence: "Node gap", objective: "Add Node tests.", sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs", sourceHasExports: true }
  ]);
  assert.equal(plan.selected.backlogId, "test_coverage_ffffffffffff");
  assert.equal(plan.selected.targetPath, "scripts/example.test.mjs");
  assert.equal(plan.selected.lane, "ai_assisted");
  assert.equal(plan.remaining, 1);
});

test("protected schedule and control-plane candidates stay in manual review", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "hourly_diagnosis_schedule", priority: "high", evidence: "schedule gap" }
  ]);
  assert.equal(plan.selected.lane, "manual_review");
  assert.equal(plan.selected.executable, false);
  assert.match(plan.selected.reason, /protected/);
});

test("empty backlog returns an empty plan and malformed backlog is rejected", () => {
  assert.equal(planNextSelfEvolutionMission([]).status, "empty");
  assert.throws(() => planNextSelfEvolutionMission(null), /backlog_must_be_an_array/);
});

test("mission identifier is stable across assessment digests for one base SHA and changes with the base SHA", () => {
  const backlog = [{ id: "test_coverage_0123456789ab", priority: "high", evidence: "same evidence" }];
  const baseSha = "a".repeat(40);
  const first = planNextSelfEvolutionMission(backlog, { assessmentDigest: "same", baseSha });
  const second = planNextSelfEvolutionMission(backlog, { assessmentDigest: "different", baseSha });
  assert.equal(first.selected.id, second.selected.id);
  assert.notEqual(first.selected.id, planNextSelfEvolutionMission(backlog, { assessmentDigest: "same", baseSha: "b".repeat(40) }).selected.id);
});

test("planner skips backlog items already persisted in the durable mission state", () => {
  const backlog = [
    { id: "test_coverage_aaaaaaaaaaaa", priority: "high", evidence: "first" },
    { id: "test_coverage_bbbbbbbbbbbb", priority: "high", evidence: "second" },
    { id: "hourly_repair_schedule", priority: "critical", evidence: "protected" }
  ];
  const first = planNextSelfEvolutionMission(backlog, { assessmentDigest: "digest" });
  assert.equal(first.selected.backlogId, "hourly_repair_schedule");
  const second = planNextSelfEvolutionMission(backlog, {
    assessmentDigest: "digest",
    excludedBacklogIds: [first.selected.backlogId]
  });
  assert.notEqual(second.status, "empty");
  assert.equal(second.selected.backlogId, "test_coverage_aaaaaaaaaaaa");
  assert.equal(second.remaining, 1);
  assert.equal(planNextSelfEvolutionMission(backlog, {
    excludedBacklogIds: backlog.map(item => item.id)
  }).status, "empty");
  assert.throws(() => planNextSelfEvolutionMission(backlog, { excludedBacklogIds: "not-an-array" }), /excluded_backlog_ids_must_be_an_array/);
});

test("test-authoring missions without an allowlisted test target stay manual", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_0123456789ab", priority: "high", evidence: "test gap", objective: "Add tests.", targetPath: "worker.js" }
  ]);
  assert.equal(plan.selected.lane, "manual_review");
  assert.equal(plan.selected.requiresAI, false);
  assert.equal(plan.selected.targetPath, undefined);
  assert.match(plan.selected.reason, /target_missing_or_disallowed/);
});


test("planner permits test-only authoring for protected sources that are safe to inspect read-only", () => {
  const plan = planNextSelfEvolutionMission([
    {
      id: "test_coverage_aaaaaaaaaaaa",
      priority: "high",
      evidence: "protected agent source has no paired test",
      objective: "Review agent tests.",
      sourcePath: "scripts/intelligence-agent.mjs",
      targetPath: "scripts/intelligence-agent.test.mjs",
      sourceHasExports: false,
      deterministicStaticSourceContract: true
    },
    {
      id: "test_coverage_bbbbbbbbbbbb",
      priority: "medium",
      evidence: "bounded response source has no paired test",
      objective: "Add bounded response tests.",
      sourcePath: "scripts/intelligence-bounded-response.mjs",
      targetPath: "scripts/intelligence-bounded-response.test.mjs",
      sourceHasExports: true
    }
  ]);
  assert.equal(plan.selected.backlogId, "test_coverage_aaaaaaaaaaaa");
  assert.equal(plan.selected.lane, "deterministic_static_source_contract");
  assert.equal(plan.selected.requiresAI, false);
  assert.equal(plan.selected.sourcePath, "scripts/intelligence-agent.mjs");
  assert.equal(plan.selected.targetPath, "scripts/intelligence-agent.test.mjs");
  assert.equal(plan.selected.executable, false);
  assert.match(plan.selected.reason, /no_ai_or_d1/);
});


test("non-exporting modules use static source-contract tests without importing or executing the module", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_aaaaaaaaaaaa", priority: "high", evidence: "CLI entrypoint has no exports", objective: "Add static source-contract tests.", sourcePath: "scripts/intelligence-agent.mjs", targetPath: "scripts/intelligence-agent.test.mjs", sourceHasExports: false, deterministicStaticSourceContract: true }
  ]);
  assert.equal(plan.selected.lane, "deterministic_static_source_contract");
  assert.equal(plan.selected.requiresAI, false);
  assert.equal(plan.selected.executable, false);
  assert.match(plan.selected.reason, /no_ai_or_d1/);
});

test("planner prioritizes deterministic JavaScript source-contract missions over AI and manual review at equal priority", () => {
  const plan = planNextSelfEvolutionMission([
    {
      id: "test_coverage_000000000001", priority: "medium", evidence: "AI-assisted test gap",
      objective: "Add behavior tests.", sourcePath: "scripts/exported-module.mjs",
      targetPath: "scripts/exported-module.test.mjs", sourceHasExports: true
    },
    {
      id: "test_coverage_000000000002", priority: "medium", evidence: "manual review gap",
      objective: "Review unsupported target.", sourcePath: "scripts/manual-module.mjs",
      targetPath: "scripts/manual-module.test.js", sourceHasExports: false
    },
    {
      id: "test_coverage_ffffffffffff", priority: "medium", evidence: "static source gap",
      objective: "Add static source-contract tests.", sourcePath: "scripts/cli-entry.mjs",
      targetPath: "scripts/cli-entry.test.mjs", sourceHasExports: false,
      deterministicStaticSourceContract: true
    }
  ]);
  assert.equal(plan.selected.backlogId, "test_coverage_ffffffffffff");
  assert.equal(plan.selected.lane, "deterministic_static_source_contract");
  assert.equal(plan.selected.requiresAI, false);
  assert.equal(plan.selected.sourceHasExports, false);
  assert.equal(plan.selected.deterministicStaticSourceContract, true);
});

test("test-authoring candidates with missing export metadata remain manual review", () => {
  const plan = planNextSelfEvolutionMission([
    { id: "test_coverage_aaaaaaaaaaaa", priority: "high", evidence: "unknown export state", objective: "Review source tests.", sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs" }
  ]);
  assert.equal(plan.selected.lane, "manual_review");
  assert.equal(plan.selected.requiresAI, false);
  assert.match(plan.selected.reason, /export_metadata_missing/);
});


test("one transient failure remains eligible for a same-base retry while active work stays excluded", () => {
  const backlogId = "test_coverage_aaaaaaaaaaaa";
  const failed = {backlogId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "isolated_test_suite_not_verified_pass"};
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([failed], "a".repeat(40)), []);
  const active = {backlogId, baseSha: "a".repeat(40), status: "awaiting_ai_quota"};
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([active], "a".repeat(40)), [backlogId]);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([{...failed, retryCount: 1}, failed], "a".repeat(40)), [backlogId]);
});

test("transient source and main-ref lookup failures receive one bounded retry", () => {
  const baseSha = "a".repeat(40);
  for (const [index, error] of [
    "main_commit_recheck_failed",
    "source_size_invalid",
    "source_target_exceeds_test_authoring_limit"
  ].entries()) {
    const backlogId = "test_coverage_123456789ab" + index;
    const failed = {
      backlogId,
      baseSha,
      status: "failed",
      queueStatus: "failed",
      queueLastError: error,
      retryCount: 0
    };
    assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([failed], baseSha), [], error);
    assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([{ ...failed, retryCount: 1 }], baseSha), [backlogId], error);
    assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([failed], "b".repeat(40)), [], error);
  }
});

test("transient failures on older base SHAs do not block planning on the current base", () => {
  const backlogId = "test_coverage_bbbbbbbbbbbb";
  const transient = (sha, error = "model_request_failed") => ({backlogId, baseSha: sha, status: "superseded", queueStatus: "failed", queueLastError: error});
  const repeated = [transient("a".repeat(40)), transient("b".repeat(40))];
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds(repeated, "c".repeat(40)), []);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([transient("a".repeat(40), "isolated_test_suite_failed")], "c".repeat(40)), []);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([transient("a".repeat(40), "new_test_file_must_be_additive_from_line_one")], "c".repeat(40)), [], "an old malformed additive-only diff must not permanently suppress current-base replanning");
  const permanent = {...transient("a".repeat(40)), queueLastError: "invalid_hunk_header"};
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([permanent], "c".repeat(40)), [backlogId]);
});

test("repeated transient failures on the same current base are excluded", () => {
  const backlogId = "test_coverage_cccccccccccc";
  const sameBase = "d".repeat(40);
  const failed = () => ({
    backlogId, baseSha: sameBase, status: "failed",
    queueStatus: "failed", queueLastError: "model_request_failed", retryCount: 0
  });
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([failed(), failed()], sameBase), [backlogId]);
});

test("an exhausted same-base transient retry is excluded from further planning", () => {
  const backlogId = "test_coverage_eeeeeeeeeeee";
  const exhausted = {
    backlogId, baseSha: "a".repeat(40), status: "failed",
    queueStatus: "failed", queueLastError: "model_request_failed", retryCount: 1
  };
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([exhausted], "a".repeat(40)), [backlogId]);
});

test("completed work stays excluded while old source-mapping failures replan only on a newer base", () => {
  const completedId = "test_coverage_cccccccccccc";
  const staleId = "test_coverage_dddddddddddd";
  const retiredId = "test_coverage_eeeeeeeeeeee";
  const encodingId = "test_coverage_ffffffffffff";
  const mappingId = "test_coverage_aaaaaaaaaaaa";
  const policyBlockedId = "test_coverage_bbbbbbbbbbbb";
  const missions = [
    {backlogId: completedId, baseSha: "a".repeat(40), status: "superseded", queueStatus: "completed"},
    {backlogId: staleId, baseSha: "a".repeat(40), status: "superseded", queueStatus: "failed", queueLastError: "stale_mission_base_sha"},
    {backlogId: retiredId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "legacy_test_authoring_lane_retired"},
    {backlogId: encodingId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "patch_encoding_invalid"},
    {backlogId: mappingId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "test_authoring_source_mapping_invalid"},
    {backlogId: policyBlockedId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "intelligence_ai_operation_not_complex"}
  ];
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds(missions, "b".repeat(40)), [completedId]);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: encodingId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "patch_encoding_invalid"}
  ], "b".repeat(40)), []);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: encodingId, baseSha: "b".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "patch_encoding_invalid"}
  ], "b".repeat(40)), [encodingId]);
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: mappingId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "test_authoring_source_mapping_invalid"}
  ], "b".repeat(40)), [], "an old source-mapping failure must be reconsidered after the source revision changes");
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: mappingId, baseSha: "b".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "test_authoring_source_mapping_invalid"}
  ], "b".repeat(40)), [mappingId], "a same-base source-mapping failure must not loop forever");
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: policyBlockedId, baseSha: "a".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "intelligence_ai_operation_not_complex"}
  ], "b".repeat(40)), [], "a policy-blocked mission must be reconsidered after a newer executor revision");
  assert.deepEqual(buildExcludedSelfEvolutionBacklogIds([
    {backlogId: policyBlockedId, baseSha: "b".repeat(40), status: "failed", queueStatus: "failed", queueLastError: "intelligence_ai_operation_not_complex"}
  ], "b".repeat(40)), [policyBlockedId], "a same-base policy refusal must not loop forever");
});
