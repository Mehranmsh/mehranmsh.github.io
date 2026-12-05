import test from "node:test";
import assert from "node:assert/strict";
import { assessLegacyObjectiveBackfillCandidate, buildIntelligenceAcceptanceCriteria, classifyIntelligenceObjectiveReportShape, getIntelligenceAcceptanceEvidenceContract, normalizeIntelligenceAcceptanceCriteria, verifyIntelligenceObjective } from "./intelligence-objective-verification.mjs";

test("planner evidence contract is exported from the same allowlist used by validation", () => {
  const contract = getIntelligenceAcceptanceEvidenceContract();
  assert.deepEqual(contract.service_health_report, ["type", "generatedAt", "worker", "database", "scheduler", "scope"]);
  assert.deepEqual(contract.propose_code_patch, ["type", "generatedAt", "requestId", "requestHash", "proposalId", "path", "artifactSha256", "diffSha256", "status", "baseSha", "targetPath", "validationMode", "summary"]);
  assert.equal(contract.worker, undefined);
});

const tasks = [
  { taskId: "health", actionType: "service_health_report", status: "completed", result_text: JSON.stringify({ type: "service_health_report", worker: "online", database: true }) },
  { taskId: "quality", actionType: "repository_quality_check", status: "completed", result_text: JSON.stringify({ type: "repository_quality_check", openIssues: 0 }) }
];

test("objective completion requires explicit criteria backed by completed task evidence", () => {
  const criteria = [
    { id: "worker-online", description: "Worker is online", evidence: [{ taskId: "health", path: "worker", operator: "equals", expected: "online" }] },
    { id: "database-connected", description: "Database is connected", evidence: [{ taskId: "health", path: "database", operator: "equals", expected: true }] }
  ];
  assert.equal(verifyIntelligenceObjective(criteria, tasks).verified, true);
});

test("completed generic tasks do not prove an objective without acceptance criteria", () => {
  const result = verifyIntelligenceObjective([], tasks);
  assert.equal(result.verified, false);
  assert.equal(result.status, "attention_required");
  assert.equal(result.reason, "acceptance_criteria_required");
});

test("criteria remain unverified when task is completed but evidence does not match", () => {
  const result = verifyIntelligenceObjective([
    { id: "no-open-issues", description: "No open issues", evidence: [{ taskId: "quality", path: "openIssues", operator: "equals", expected: 0 }] }
  ], [{ ...tasks[1], result_text: JSON.stringify({ type: "repository_quality_check", openIssues: 2 }) }]);
  assert.equal(result.verified, false);
  assert.equal(result.status, "attention_required");
});

test("criteria cannot cite tasks outside the package or arbitrary paths", () => {
  assert.equal(normalizeIntelligenceAcceptanceCriteria([
    { id: "x", description: "x", evidence: [{ taskId: "other", path: "secret.token", operator: "exists" }] }
  ], tasks).valid, false);
});

test("all evidence checks must pass before an objective is completed", () => {
  const result = verifyIntelligenceObjective([
    { id: "health", description: "Health is good", evidence: [
      { taskId: "health", path: "worker", operator: "equals", expected: "online" },
      { taskId: "health", path: "database", operator: "equals", expected: false }
    ] }
  ], tasks);
  assert.equal(result.verified, false);
  assert.equal(result.criteria[0].verified, false);
});

test("persisted task IDs resolve to their original planner task IDs", () => {
  const persistedTasks = [
    {
      id: "package-123:health",
      action_type: "service_health_report",
      action_payload: JSON.stringify({ sourceTaskId: "health" }),
      status: "completed",
      result_text: JSON.stringify({ worker: "online" })
    }
  ];
  const criteria = [
    { id: "worker-online", description: "Worker is online", evidence: [
      { taskId: "health", path: "worker", operator: "equals", expected: "online" }
    ] }
  ];
  const result = verifyIntelligenceObjective(criteria, persistedTasks);
  assert.equal(result.verified, true);
  assert.equal(result.criteria[0].evidence[0].reason, "evidence_verified");
});

test("planner cannot bind acceptance evidence to a field absent from the executor report contract", () => {
  const result = normalizeIntelligenceAcceptanceCriteria([
    { id: "fake-health-field", description: "Invented health field", evidence: [
      { taskId: "health", path: "worker.status", operator: "equals", expected: "online" }
    ] }
  ], tasks);
  assert.equal(result.valid, false);
  assert.equal(result.reason, "acceptance_evidence_invalid");
});

test("planner may use only the declared nested source-audit report fields", () => {
  const auditTask = {
    taskId: "audit",
    actionType: "source_security_audit",
    status: "completed",
    result_text: JSON.stringify({ summary: { status: "passed", failed: 0 } })
  };
  const accepted = normalizeIntelligenceAcceptanceCriteria([
    { id: "audit-passed", description: "Audit passed", evidence: [
      { taskId: "audit", path: "summary.status", operator: "equals", expected: "passed" }
    ] }
  ], [auditTask]);
  const rejected = normalizeIntelligenceAcceptanceCriteria([
    { id: "audit-invented", description: "Invented audit field", evidence: [
      { taskId: "audit", path: "summary.privateToken", operator: "exists" }
    ] }
  ], [auditTask]);
  assert.equal(accepted.valid, true);
  assert.equal(rejected.valid, false);
});


test("acceptance criteria are deterministically derived from executor report contracts", () => {
  const plannedTasks = [
    { taskId: "health", actionType: "service_health_report" },
    { taskId: "quality", actionType: "repository_quality_check" },
    { taskId: "audit", actionType: "source_security_audit" },
    { taskId: "inspect", actionType: "inspect_repository" },
    { taskId: "patch", actionType: "propose_code_patch" }
  ];
  const result = buildIntelligenceAcceptanceCriteria(plannedTasks);
  assert.equal(result.valid, true);
  assert.equal(result.criteria.length, 4);
  assert.deepEqual(result.criteria[0].evidence, [
    { taskId: "health", path: "worker", operator: "equals", expected: "online" },
    { taskId: "health", path: "database", operator: "equals", expected: true }
  ]);
  assert.equal(result.criteria[1].evidence[1].path, "latestCommit");
  assert.equal(result.criteria[2].evidence[1].path, "summary.failed");
  assert.equal(result.criteria[3].evidence[0].path, "summary.filesInspected");
  assert.equal(result.criteria.some(item => item.evidence.some(entry => entry.taskId === "patch")), false);
});

test("deterministic acceptance criteria verify against real executor-shaped reports", () => {
  const plannedTasks = [
    { taskId: "health", actionType: "service_health_report" },
    { taskId: "quality", actionType: "repository_quality_check" },
    { taskId: "audit", actionType: "source_security_audit" },
    { taskId: "inspect", actionType: "inspect_repository" }
  ];
  const built = buildIntelligenceAcceptanceCriteria(plannedTasks);
  assert.equal(built.valid, true);
  const completedTasks = [
    { ...plannedTasks[0], status: "completed", result_text: JSON.stringify({ type: "service_health_report", worker: "online", database: true }) },
    { ...plannedTasks[1], status: "completed", result_text: JSON.stringify({ type: "repository_quality_check", repository: "Mehranmsh/mehranmsh.github.io", latestCommit: "a".repeat(12) }) },
    { ...plannedTasks[2], status: "completed", result_text: JSON.stringify({ type: "source_security_audit", summary: { status: "passed", failed: 0 } }) },
    { ...plannedTasks[3], status: "completed", result_text: JSON.stringify({ type: "inspect_repository", summary: { filesInspected: 3 } }) }
  ];
  const verified = verifyIntelligenceObjective(built.criteria, completedTasks);
  assert.equal(verified.verified, true);
  assert.equal(verified.passed, 4);
  assert.equal(verified.total, 4);
});

test("deterministic acceptance criteria fail closed for unsupported required actions", () => {
  const result = buildIntelligenceAcceptanceCriteria([
    { taskId: "unknown", actionType: "unapproved_action" }
  ]);
  assert.equal(result.valid, false);
  assert.equal(result.reason, "acceptance_action_unsupported");
});


test("persisted objective report shapes are classified without conflating missing and invalid evidence", () => {
  assert.equal(classifyIntelligenceObjectiveReportShape(null), "report_missing");
  assert.equal(classifyIntelligenceObjectiveReportShape("   "), "report_missing");
  assert.equal(classifyIntelligenceObjectiveReportShape("{"), "invalid_report_json");
  assert.equal(classifyIntelligenceObjectiveReportShape("{}"), "objective_verification_missing");
  assert.equal(classifyIntelligenceObjectiveReportShape(JSON.stringify({ objectiveVerification: null })), "objective_verification_invalid");
  assert.equal(classifyIntelligenceObjectiveReportShape(JSON.stringify({ objectiveVerification: {} })), "reason_missing");
  assert.equal(classifyIntelligenceObjectiveReportShape(JSON.stringify({ objectiveVerification: { reason: "not_recorded" } })), "reason_explicit_not_recorded");
  assert.equal(classifyIntelligenceObjectiveReportShape(JSON.stringify({ objectiveVerification: { reason: "acceptance_criteria_unproven" } })), "reason_present");
});


test("legacy objective backfill candidate is eligible only when deterministic persisted evidence already passes", async () => {
  const { assessLegacyObjectiveBackfillCandidate } = await import("./intelligence-objective-verification.mjs");
  const persisted = [
    { id: "pkg:health", action_type: "service_health_report", action_payload: JSON.stringify({ sourceTaskId: "health" }), status: "completed", result_text: JSON.stringify({ worker: "online", database: true }) },
    { id: "pkg:quality", action_type: "repository_quality_check", action_payload: JSON.stringify({ sourceTaskId: "quality" }), status: "completed", result_text: JSON.stringify({ repository: "Mehranmsh/mehranmsh.github.io", latestCommit: "a".repeat(12) }) }
  ];
  const result = assessLegacyObjectiveBackfillCandidate(persisted);
  assert.equal(result.eligible, true);
  assert.equal(result.reason, "all_acceptance_criteria_verified");
  assert.equal(result.passed, 2);
  assert.equal(result.total, 2);
  assert.equal(result.criteria.length, 2);
  assert.deepEqual(result.criteria[0].evidence[0], {
    taskId: "health", path: "worker", operator: "equals", expected: "online"
  });
});

test("legacy objective backfill candidate rejects incomplete or mismatched task evidence", async () => {
  const { assessLegacyObjectiveBackfillCandidate } = await import("./intelligence-objective-verification.mjs");
  const persisted = [
    { id: "pkg:health", action_type: "service_health_report", action_payload: JSON.stringify({ sourceTaskId: "health" }), status: "completed", result_text: JSON.stringify({ worker: "online", database: false }) }
  ];
  const result = assessLegacyObjectiveBackfillCandidate(persisted);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "acceptance_criteria_unproven");
});

test("legacy objective backfill candidate rejects unsupported required actions", async () => {
  const { assessLegacyObjectiveBackfillCandidate } = await import("./intelligence-objective-verification.mjs");
  const result = assessLegacyObjectiveBackfillCandidate([{ id: "x", action_type: "unsupported_action", status: "completed", result_text: "{}" }]);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "acceptance_action_unsupported");
});
