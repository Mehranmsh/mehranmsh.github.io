const test = require("node:test");
const assert = require("node:assert/strict");
const superviseRunner = require("./intelligence-recovery-supervisor.cjs");

const repository = { owner: "Mehranmsh", repo: "mehranmsh.github.io" };
const isolatedRun = {
  id: 64006,
  name: "MEHRAN INTELLIGENCE private work-package runner",
  path: ".github/workflows/intelligence-recovery-e2e-harness.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  head_repository: { full_name: "Mehranmsh/mehranmsh.github.io" },
  conclusion: "failure",
  run_attempt: 1,
  head_sha: "d5e235fef936feed9dc8c5f915f0c3ade3c00663",
  html_url: "https://example.invalid/isolated-run/64006"
};

test("stage 6 isolated autonomy cycle: one retry, quarantine, escalation, no loop", async () => {
  const [{ classifyIntelligenceFailure, isActiveIntelligenceQuarantine }, { planIntelligenceRetry }] =
    await Promise.all([
      import("./intelligence-error-quarantine.mjs"),
      import("./intelligence-retry-policy.mjs")
    ]);

  // A transient execution failure receives one bounded retry (two attempts total).
  const transient = classifyIntelligenceFailure("HTTP 503 upstream unavailable");
  assert.equal(transient.kind, "transient");
  assert.equal(transient.quarantine, false);
  const firstAttempt = planIntelligenceRetry({
    attempts: 1, maxAttempts: 2, error: "HTTP 503 upstream unavailable", now: 1000
  });
  assert.equal(firstAttempt.retryable, true);
  assert.equal(firstAttempt.nextAttemptAt, new Date(31000).toISOString());
  const retryAttempt = planIntelligenceRetry({
    attempts: 2, maxAttempts: 2, error: "HTTP 503 upstream unavailable", now: 1000
  });
  assert.equal(retryAttempt.retryable, false);
  assert.equal(retryAttempt.exhausted, true);

  // An unknown failure is fail-closed: quarantine it and never retry it.
  const unknown = classifyIntelligenceFailure("Unexpected isolated executor invariant 0xSTAGE6");
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.quarantine, true);
  const quarantineRecord = {
    task_id: "stage6-isolated-task",
    status: "active",
    reason_code: unknown.reasonCode
  };
  assert.equal(isActiveIntelligenceQuarantine(quarantineRecord), true);
  assert.equal(planIntelligenceRetry({
    attempts: 1, maxAttempts: 2, error: "Unexpected isolated executor invariant 0xSTAGE6"
  }).retryable, false);
  assert.equal(isActiveIntelligenceQuarantine({ ...quarantineRecord, status: "released" }), false);

  // Exercise the real supervisor with a mocked GitHub API: first failure retries,
  // second failure creates one alert, and a later success closes that alert.
  const calls = { retry: 0, created: [], updated: [], comments: [], failures: [] };
  let alert = null;
  const github = {
    async request(route, args) {
      assert.equal(route, "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs");
      assert.equal(args.run_id, isolatedRun.id);
      calls.retry++;
      return { status: 201 };
    },
    rest: { issues: {
      async listForRepo() { return { data: alert ? [alert] : [] }; },
      async create(args) {
        calls.created.push(args);
        alert = { number: 91, title: args.title, pull_request: undefined, body: args.body };
        return { data: alert };
      },
      async update(args) {
        calls.updated.push(args);
        if (args.state === "closed") alert = null;
        else if (alert) alert.body = args.body;
        return { data: {} };
      },
      async createComment(args) { calls.comments.push(args); return { data: {} }; }
    } }
  };
  const core = {
    setFailed(message) { calls.failures.push(message); },
    info() {},
    notice() {},
    warning() {}
  };

  const first = await superviseRunner({
    run: { ...isolatedRun, run_attempt: 1 }, repository, github, core
  });
  assert.equal(first, "retry-requested");
  assert.equal(calls.retry, 1);
  assert.equal(calls.created.length, 0);

  const second = await superviseRunner({
    run: { ...isolatedRun, run_attempt: 2 }, repository, github, core,
    now: () => new Date("2026-11-29T00:00:00.000Z")
  });
  assert.equal(second, "escalated");
  assert.equal(calls.retry, 1, "a second failure must never trigger a second retry");
  assert.equal(calls.created.length, 1);
  assert.match(calls.created[0].body, /At most one automatic retry is permitted/);
  assert.equal(calls.failures.length, 1);

  const recovered = await superviseRunner({
    run: { ...isolatedRun, conclusion: "success", run_attempt: 2 }, repository, github, core,
    outcome: { schemaVersion: 1, runId: String(isolatedRun.id), runAttempt: 2, selfRepairStepOutcome: "success", runnerJobStatus: "success", taskStatuses: ["completed"], packageStatuses: ["completed"] },
    diagnostics: { schemaVersion: 1, runId: String(isolatedRun.id), runAttempt: 2, readOnly: true, packages: { attentionRequired: 0, byStatus: [{ status: "completed", count: 1 }] }, blockedTaskCauses: [], taskLedger: [] }
  });
  assert.equal(recovered, "healthy");
  assert.equal(calls.retry, 1);
  assert.equal(calls.comments.length, 1);
  assert.equal(calls.updated.at(-1).state, "closed");
  assert.equal(alert, null);
});
