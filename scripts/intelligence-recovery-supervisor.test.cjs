const test = require("node:test");
const assert = require("node:assert/strict");
const superviseRunner = require("./intelligence-recovery-supervisor.cjs");

const repository = { owner: "Mehranmsh", repo: "mehranmsh.github.io" };
const baseRun = {
  id: 12345,
  workflow_id: 426834000,
  name: "MEHRAN INTELLIGENCE private work-package runner",
  path: ".github/workflows/mehran-intelligence-runner.yml",
  event: "schedule",
  head_branch: "main",
  head_repository: { full_name: "Mehranmsh/mehranmsh.github.io" },
  conclusion: "failure",
  run_attempt: 1,
  head_sha: "abcdef0123456789",
  html_url: "https://github.com/Mehranmsh/mehranmsh.github.io/actions/runs/12345"
};
const cleanOutcome = {
  schemaVersion: 1, runId: "12345", runAttempt: 1, selfRepairStepOutcome: "success", runnerJobStatus: "success",
  taskStatuses: ["completed"], packageStatuses: ["completed"],
  noEligibleTasks: false
};
const cleanDiagnostics = {
  schemaVersion: 1, runId: "12345", runAttempt: 1,
  readOnly: true, packages: { attentionRequired: 0, byStatus: [{ status: "completed", count: 1 }] },
  blockedTaskCauses: [], taskLedger: []
};

function harness({ alert = null, retryError = null } = {}) {
  const calls = { retry: [], created: [], updated: [], comments: [], failed: [], info: [], warnings: [], list: 0 };
  const github = {
    async request(route, args) {
      calls.retry.push({ route, args });
      if (retryError) throw retryError;
      return { status: 201 };
    },
    rest: { issues: {
      async listForRepo() {
        calls.list++;
        return { data: alert ? [{ number: 77, title: "[MEHRAN ALERT] Independent recovery required", ...alert }] : [] };
      },
      async create(args) { calls.created.push(args); return { data: { number: 88 } }; },
      async update(args) { calls.updated.push(args); return { data: {} }; },
      async createComment(args) { calls.comments.push(args); return { data: {} }; }
    } }
  };
  const core = {
    setFailed(message) { calls.failed.push(message); },
    info(message) { calls.info.push(message); },
    notice(message) { calls.info.push(message); },
    warning(message) { calls.warnings.push(message); }
  };
  return { calls, github, core };
}

test("first production-runner failure requests exactly one failed-jobs retry", async () => {
  const h = harness();
  const result = await superviseRunner({ run: { ...baseRun }, repository, ...h });
  assert.equal(result, "retry-requested");
  assert.equal(h.calls.retry.length, 1);
  assert.equal(h.calls.retry[0].route, "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs");
  assert.deepEqual(h.calls.retry[0].args, { owner: repository.owner, repo: repository.repo, run_id: 12345 });
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.failed.length, 0);
});

test("isolated manual E2E workflow is accepted by exact path and event", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, path: ".github/workflows/intelligence-recovery-e2e-harness.yml", event: "workflow_dispatch" },
    repository, ...h
  });
  assert.equal(result, "retry-requested");
  assert.equal(h.calls.retry.length, 1);
});

test("second failure escalates to an issue and never requests another retry", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, run_attempt: 2 },
    repository, ...h, now: () => new Date("2026-11-29T00:00:00.000Z")
  });
  assert.equal(result, "escalated");
  assert.equal(h.calls.retry.length, 0);
  assert.equal(h.calls.created.length, 1);
  assert.match(h.calls.created[0].body, /At most one automatic retry is permitted/);
  assert.match(h.calls.created[0].body, /2026-11-29T00:00:00.000Z/);
  assert.equal(h.calls.failed.length, 1);
});

test("retry API failure escalates instead of silently losing recovery", async () => {
  const h = harness({ retryError: new Error("simulated API failure") });
  const result = await superviseRunner({ run: { ...baseRun }, repository, ...h });
  assert.equal(result, "escalated");
  assert.equal(h.calls.retry.length, 1);
  assert.equal(h.calls.created.length, 1);
  assert.equal(h.calls.warnings.length, 1);
});

test("non-failure conclusions are not retried or escalated", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "cancelled" }, repository, ...h
  });
  assert.equal(result, "not-retryable");
  assert.equal(h.calls.retry.length, 0);
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.failed.length, 0);
});

test("successful process with blocked task evidence is not marked healthy or retried", async () => {
  const h = harness({ alert: { pull_request: undefined } });
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: { schemaVersion: 1, runId: "12345", runAttempt: 1, selfRepairStepOutcome: "success", runnerJobStatus: "success", taskStatuses: ["blocked"], packageStatuses: ["attention_required"] },
    diagnostics: {
      schemaVersion: 1, runId: "12345", runAttempt: 1,
      readOnly: true, packages: { attentionRequired: 1, byStatus: [{ status: "attention_required", count: 1 }] },
      blockedTaskCauses: [{ cause: "non_retryable_agent_error", count: 1 }],
      taskLedger: [{ taskStatus: "blocked", count: 1 }]
    }
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.equal(h.calls.retry.length, 0);
  assert.equal(h.calls.comments.length, 0);
  assert.equal(h.calls.updated.length, 1, "an existing alert must be updated, not closed");
  assert.equal(h.calls.updated[0].state, undefined);
  assert.match(h.calls.updated[0].body, /task level/);
  assert.equal(h.calls.created.length, 0);
  assert.match(h.calls.failed[0], /task-level evidence remains incomplete/);
});

test("successful process without outcome evidence is never accepted as healthy", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.equal(h.calls.created.length, 1);
  assert.match(h.calls.created[0].body, /task_level_evidence_missing_or_invalid/);
});

test("empty runner evidence without an explicit idle marker is not healthy", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: { schemaVersion: 1, runId: "12345", runAttempt: 1, selfRepairStepOutcome: "success", runnerJobStatus: "success", taskStatuses: [], packageStatuses: [] },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.equal(h.calls.created.length, 1);
});

test("historical objective-verification aggregates do not block a clean current run", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: cleanOutcome,
    diagnostics: {
      ...cleanDiagnostics,
      attentionRequiredDiagnostics: {
        objectiveVerification: [{
          verificationStatus: "acceptance_criteria_unproven",
          count: 2,
          criteriaPassed: 1,
          criteriaTotal: 3
        }],
        objectiveReportShapes: [
          { shape: "objective_verification_missing", count: 2 },
          { shape: "untrusted_private_value", count: 99 }
        ]
      }
    }
  });
  assert.equal(result, "healthy");
  assert.equal(h.calls.created.length, 0);
});

test("verified objective evidence uses the Worker reason contract, not a package status label", () => {
  const assessment = superviseRunner.assessTaskOutcome(
    { ...baseRun, conclusion: "success" },
    cleanOutcome,
    {
      ...cleanDiagnostics,
      packages: {
        attentionRequired: 1,
        byStatus: [{ status: "attention_required", count: 1 }]
      },
      attentionRequiredDiagnostics: {
        objectiveVerification: [{
          verificationStatus: "all_acceptance_criteria_verified",
          count: 1,
          criteriaPassed: 2,
          criteriaTotal: 2
        }]
      }
    }
  );
  assert.equal(assessment.objectiveVerificationPackages, 0);
  assert.equal(assessment.attentionPackages, 1);
  assert.equal(assessment.healthy, true);
  assert.equal(assessment.reason, "all_task_and_package_evidence_completed");
});

test("clean task and aggregate evidence is required before closing an alert", async () => {
  const h = harness({ alert: { pull_request: undefined } });
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: cleanOutcome, diagnostics: cleanDiagnostics
  });
  assert.equal(result, "healthy");
  assert.equal(h.calls.retry.length, 0);
  assert.equal(h.calls.comments.length, 1);
  assert.equal(h.calls.updated.length, 1);
  assert.equal(h.calls.updated[0].state, "closed");
});

test("unexpected runner identity, branch, or test event is rejected before GitHub side effects", async () => {
  for (const run of [
    { ...baseRun, workflow_id: 999999999 },
    { ...baseRun, head_branch: "feature/untrusted" },
    { ...baseRun, workflow_id: 999999999, path: ".github/workflows/unrelated.yml" },
    { ...baseRun, workflow_id: 999999999, path: ".github/workflows/intelligence-recovery-e2e-harness.yml", event: "push" }
  ]) {
    const h = harness();
    const result = await superviseRunner({ run, repository, ...h });
    assert.equal(result, "rejected");
    assert.equal(h.calls.list, 0);
    assert.equal(h.calls.retry.length, 0);
    assert.equal(h.calls.created.length, 0);
    assert.equal(h.calls.failed.length, 1);
  }
});

test("package-only completion cannot substitute for task-level evidence", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: { schemaVersion: 1, runId: "12345", runAttempt: 1, selfRepairStepOutcome: "success", runnerJobStatus: "success", taskStatuses: [], packageStatuses: ["completed"], noEligibleTasks: false },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.equal(h.calls.created.length, 1);
});

test("partial aggregate diagnostics are rejected instead of defaulting missing counts to zero", async () => {
  for (const diagnostics of [
    { readOnly: true, packages: {}, blockedTaskCauses: [], taskLedger: [] },
    { readOnly: true, packages: { attentionRequired: 0 }, blockedTaskCauses: [] },
    { readOnly: true, packages: { attentionRequired: 0, byStatus: [] }, blockedTaskCauses: [{ cause: "blocked", count: "unknown" }], taskLedger: [] },
    { readOnly: true, packages: { attentionRequired: 0, byStatus: [] }, blockedTaskCauses: [], taskLedger: [{ taskStatus: "blocked", count: "unknown" }] }
  ]) {
    const h = harness();
    const result = await superviseRunner({
      run: { ...baseRun, conclusion: "success" }, repository, ...h,
      outcome: cleanOutcome, diagnostics
    });
    assert.equal(result, "task-outcome-unhealthy");
    assert.equal(h.calls.created.length, 1);
  }
});

test("evidence from an earlier rerun attempt is rejected even when the run ID matches", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success", run_attempt: 2 }, repository, ...h,
    outcome: cleanOutcome,
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.equal(h.calls.created.length, 1);
  assert.match(h.calls.created[0].body, /task_level_evidence_missing_or_invalid/);
});

test("successful idle marker cannot close recovery while a queued or retrying package remains", async () => {
  for (const status of ["queued", "in_progress", "waiting_retry", "pending", "running", "processing"]) {
    const h = harness();
    const result = await superviseRunner({
      run: { ...baseRun, conclusion: "success" }, repository, ...h,
      outcome: { schemaVersion: 1, runId: "12345", runAttempt: 1, selfRepairStepOutcome: "success", runnerJobStatus: "success", taskStatuses: ["queued"], packageStatuses: [status], noEligibleTasks: false },
      diagnostics: {
        schemaVersion: 1, runId: "12345", runAttempt: 1,
        readOnly: true,
        packages: { attentionRequired: 0, byStatus: [{ status, count: 1 }] },
        blockedTaskCauses: [],
        taskLedger: [{ packageStatus: status, taskStatus: "queued", count: 1 }]
      }
    });
    assert.equal(result, "task-outcome-unhealthy");
    assert.equal(h.calls.created.length, 1);
    assert.match(h.calls.created[0].body, /Incomplete work packages: 1/);
  }
});

test("historical aggregate package status does not override clean run-scoped outcome", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: cleanOutcome,
    diagnostics: {
      schemaVersion: 1, runId: "12345", runAttempt: 1,
      readOnly: true,
      packages: { attentionRequired: 0, byStatus: [{ status: "attention_required", count: 1 }] },
      blockedTaskCauses: [],
      taskLedger: []
    }
  });
  assert.equal(result, "healthy");
  assert.equal(h.calls.created.length, 0);
});

test("diagnostics from an earlier rerun attempt are rejected independently of runner outcome", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success", run_attempt: 2 }, repository, ...h,
    outcome: { ...cleanOutcome, runAttempt: 2 },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.match(h.calls.created[0].body, /task_level_evidence_missing_or_invalid/);
});

test("unhealthy alert includes bounded safe failure fingerprints for root-cause triage", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: { ...cleanOutcome, taskStatuses: ["blocked"], packageStatuses: ["attention_required"] },
    diagnostics: {
      ...cleanDiagnostics,
      packages: {
        attentionRequired: 1,
        byStatus: [{ status: "attention_required", count: 1 }]
      },
      attentionRequiredDiagnostics: {
        objectiveVerification: [{
          verificationStatus: "not_recorded", count: 1,
          criteriaPassed: null, criteriaTotal: null
        }]
      },
      nonRetryableFailureDiagnostics: {
        failureFingerprints: [{
          actionType: "inspect_repository",
          id: "http_5xx_server_error",
          failureStage: "agent_api_request",
          httpStatus: 503,
          apiOperation: "repository_analyze",
          httpMethod: "GET",
          requestAttempt: 3,
          apiElapsedMs: 1200,
          confidence: "high",
          count: 42,
          rootCause: "The HTTP request failed at an upstream or server boundary",
          recommendation: "Identify the failing upstream boundary from safe status and timing evidence."
        }, {
          actionType: "inspect_repository",
          id: "unclassified_failure",
          failureStage: "repository_inspection",
          httpStatus: null,
          apiOperation: null,
          httpMethod: null,
          requestAttempt: null,
          apiElapsedMs: null,
          confidence: "insufficient_evidence",
          count: 21,
          rootCause: "Insufficient safe evidence to identify the failure mechanism",
          recommendation: "Capture a bounded allowlisted failure code."
        }, {
          actionType: "other",
          id: "private_secret_read",
          failureStage: "secret_dump",
          count: 999
        }]
      }
    }
  });
  assert.equal(result, "task-outcome-unhealthy");
  const body = h.calls.created[0].body;
  assert.match(body, /Failure fingerprint http_5xx_server_error \(inspect_repository, agent_api_request\): 42; HTTP 503; API repository_analyze GET; attempt 3; high/);
  assert.match(body, /Failure fingerprint unclassified_failure \(inspect_repository, repository_inspection\): 21/);
  assert.match(body, /Cause: The HTTP request failed at an upstream or server boundary/);
  assert.doesNotMatch(body, /private_secret_read|secret_dump/);
});

test("failed self-repair planning does not stop task execution but cannot be reported healthy", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: { ...cleanOutcome, selfRepairStepOutcome: "failure" },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "task-outcome-unhealthy");
  assert.match(h.calls.created[0].body, /self_repair_planning_failed/);
  assert.match(h.calls.created[0].body, /Self-repair planner step: failed or incomplete/);
});


test("successful idle tick cannot close an existing recovery alert without run-scoped completion", async () => {
  const h = harness({ alert: { pull_request: undefined } });
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: {
      ...cleanOutcome,
      taskStatuses: [],
      packageStatuses: [],
      noEligibleTasks: true
    },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "idle-alert-retained");
  assert.equal(h.calls.comments.length, 0);
  assert.equal(h.calls.updated.length, 0, "an idle run must not close or rewrite the unresolved alert");
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.failed.length, 1);
  assert.match(h.calls.failed[0], /no run-scoped completion evidence/);
});

test("successful idle tick without a pre-existing alert remains healthy", async () => {
  const h = harness();
  const result = await superviseRunner({
    run: { ...baseRun, conclusion: "success" }, repository, ...h,
    outcome: {
      ...cleanOutcome,
      taskStatuses: [],
      packageStatuses: [],
      noEligibleTasks: true
    },
    diagnostics: cleanDiagnostics
  });
  assert.equal(result, "healthy");
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.updated.length, 0);
  assert.equal(h.calls.failed.length, 0);
});
