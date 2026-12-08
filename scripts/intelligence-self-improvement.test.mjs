import test from "node:test";
import assert from "node:assert/strict";
import { buildDeterministicRoutinePlan } from "./intelligence-routine-planner.mjs";
import {
  shouldRunIntelligenceSelfRepair,
  isSafeIntelligenceSelfRepairOutcome,
  summarizeIntelligenceDiagnostics,
  runIntelligenceSelfRepair
} from "./intelligence-self-improvement.mjs";

test("D1-backed self-repair diagnostics run once per four-hour window while task ticks remain independent", () => {
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T08:07:00.000Z" }), true);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T12:07:00.000Z" }), true);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T20:07:00.000Z" }), true);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T09:07:00.000Z" }), false);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T08:22:00.000Z" }), false);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T08:37:00.000Z" }), false);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "2026-11-30T08:52:00.000Z" }), false);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "schedule", now: "invalid-date" }), false);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "workflow_dispatch", now: "2026-11-30T08:22:00.000Z" }), true);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "push", now: "2026-11-30T08:07:00.000Z" }), true);
  assert.equal(shouldRunIntelligenceSelfRepair({ eventName: "pull_request", now: "2026-11-30T08:07:00.000Z" }), false);
});

test("diagnostic summary accepts the deployed attentionRequired field as well as the legacy count field", () => {
  const summary = summarizeIntelligenceDiagnostics({
    packages: { total: 395, attentionRequired: 147 }
  });
  assert.equal(summary.attentionRequiredPackages, 147);
});

test("diagnostic summary keeps only bounded aggregate failure evidence", () => {
  const summary = summarizeIntelligenceDiagnostics({
    packages: { total: 20, attentionRequiredCount: 4 },
    blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 3 }],
    taskEligibility: [{ eligibility: "dependency_terminal", taskCount: 2 }],
    attentionRequiredDiagnostics: {
      taskBreakdown: [{ taskStatus: "queued", category: "deferred_ai_patch", cause: "no_error_code", taskCount: 1 }],
      objectiveVerification: [{ reason: "acceptance_criteria_unproven", packageCount: 1, criteriaPassed: 2, criteriaTotal: 3 }]
    },
    nonRetryableFailureDiagnostics: {
      inspected: 10,
      failureFingerprints: [{
        actionType: "inspect_repository", id: "source_contract_mismatch",
        priority: "high", rootCause: "A bounded contract mismatch",
        recommendation: "Align the executor contract", count: 3,
        rawPayload: "must not be copied"
      }]
    },
    privateUserData: "must not be copied"
  });
  assert.equal(summary.attentionRequiredPackages, 4);
  assert.deepEqual(summary.taskEligibility, [{ eligibility: "dependency_terminal", count: 2 }]);
  assert.deepEqual(summary.attentionTaskBreakdown, [{
    taskStatus: "queued", actionType: "other", category: "deferred_ai_patch", cause: "no_error_code",
    failureCode: "", diagnosticCode: "", validationReason: "", additions: null, deletions: null,
    contexts: null, correctiveRetryAttempted: false, count: 1
  }]);
  assert.deepEqual(summary.objectiveVerification, [{
    reason: "acceptance_criteria_unproven", packages: 1, criteriaPassed: 2, criteriaTotal: 3
  }]);
  assert.equal(summary.failureFingerprints[0].count, 3);
  assert.equal("privateUserData" in summary, false);
  assert.equal("rawPayload" in summary.failureFingerprints[0], false);
});

test("diagnostic summary preserves bounded request-boundary evidence for remediation", () => {
  const summary = summarizeIntelligenceDiagnostics({
    nonRetryableFailureDiagnostics: {
      failureFingerprints: [{
        actionType: "propose_code_patch",
        id: "patch_input_budget_exceeded",
        priority: "high",
        rootCause: "Input budget exceeded",
        recommendation: "Reduce the bounded input",
        failureStage: "patch_generation",
        phase: "execute",
        operation: "agent_api",
        apiOperation: "repository_analyze",
        httpMethod: "POST",
        requestAttempt: 2,
        apiElapsedMs: 17441,
        httpStatus: 400,
        errorName: "TypeError",
        transportCode: "ETIMEDOUT",
        confidence: "high",
        providerAttempts: [{ provider: "cloudflare", reason: "daily_quota", stage: "provider_request", status: 429 }],
        count: 2,
        rawError: "PRIVATE_TOKEN"
      }]
    }
  });
  const item = summary.failureFingerprints[0];
  assert.equal(item.failureStage, "patch_generation");
  assert.equal(item.phase, "execute");
  assert.equal(item.operation, "agent_api");
  assert.equal(item.apiOperation, "repository_analyze");
  assert.equal(item.httpMethod, "POST");
  assert.equal(item.requestAttempt, 2);
  assert.equal(item.apiElapsedMs, 17441);
  assert.equal(item.httpStatus, 400);
  assert.equal(item.errorName, "TypeError");
  assert.equal(item.transportCode, "ETIMEDOUT");
  assert.equal(item.confidence, "high");
  assert.equal(item.providerAttempts[0].provider, "cloudflare");
  assert.equal(item.providerAttempts[0].reason, "daily_quota");
  assert.equal(item.providerAttempts[0].stage, "provider_request");
  assert.equal(item.providerAttempts[0].status, 429);
  assert.equal(JSON.stringify(summary).includes("PRIVATE_TOKEN"), false);
});

test("diagnostic summary rejects unallowlisted request metadata", () => {
  const summary = summarizeIntelligenceDiagnostics({
    nonRetryableFailureDiagnostics: {
      failureFingerprints: [{
        actionType: "delete_user_records",
        id: "bad code; token",
        failureStage: "private stage",
        phase: "read_secret",
        operation: "exfiltrate",
        apiOperation: "private_route",
        httpMethod: "TRACE",
        requestAttempt: 99,
        apiElapsedMs: -1,
        httpStatus: 999,
        errorName: "PrivateError",
        transportCode: "PRIVATE_SOCKET",
        providerAttempts: [{ provider: "private-provider", reason: "secret" }],
        count: 1
      }]
    }
  });
  const item = summary.failureFingerprints[0];
  assert.equal(item.actionType, "other");
  assert.equal(item.id, "unclassified_failure");
  assert.equal(item.failureStage, "unknown_stage");
  assert.equal(item.phase, null);
  assert.equal(item.operation, null);
  assert.equal(item.apiOperation, null);
  assert.equal(item.httpMethod, null);
  assert.equal(item.requestAttempt, null);
  assert.equal(item.apiElapsedMs, null);
  assert.equal(item.httpStatus, null);
  assert.equal(item.errorName, null);
  assert.equal(item.transportCode, null);
  assert.equal(item.providerAttempts.length, 1);
  assert.equal(item.providerAttempts[0].provider, "unknown");
  assert.equal(item.providerAttempts[0].reason, "unknown");
  assert.equal(item.providerAttempts[0].stage, "unknown");
  assert.doesNotMatch(JSON.stringify(item.providerAttempts), /private-provider|secret/);
});




test("objective-verification summary rejects fractional counts and sanitizes inconsistent evidence", () => {
  const summary = summarizeIntelligenceDiagnostics({
    attentionRequiredDiagnostics: {
      objectiveVerification: [
        { reason: "fractional_count", packageCount: 0.5, criteriaPassed: 0, criteriaTotal: 1 },
        { reason: "criteria_mismatch", packageCount: 3, criteriaPassed: 4, criteriaTotal: 2 },
        { reason: "private_secret_read;token", packageCount: 999, criteriaPassed: 1, criteriaTotal: 2 }
      ]
    }
  });
  assert.deepEqual(summary.objectiveVerification, [
    { reason: "criteria_mismatch", packages: 3, criteriaPassed: null, criteriaTotal: null },
    { reason: "unclassified_objective_verification", packages: 250, criteriaPassed: 1, criteriaTotal: 2 }
  ]);
  assert.equal(JSON.stringify(summary.objectiveVerification).includes("private_secret_read"), false);
  assert.equal(summary.objectiveVerification.some(item => item.packages === 0.5), false);
});

test("diagnostic summary detects active packages and generator reservations", () => {
  const summary = summarizeIntelligenceDiagnostics({
    packages: { total: 9, attentionRequiredCount: 2, byStatus: [
      { status: "queued", packageCount: 1 },
      { status: "in_progress", packageCount: 2 },
      { status: "waiting_retry", packageCount: 3 },
      { status: "completed", packageCount: 6 }
    ] },
    generatorLock: { status: "reserved", leaseActive: true }
  });
  assert.equal(summary.activePackages, 3, "retry-wait packages must not suppress a fresh repair cycle");
  assert.equal(summary.generatorLockActive, true);
});

test("diagnostic summary recognizes stale active package status only when its task ledger is terminal", () => {
  const stale = summarizeIntelligenceDiagnostics({
    packages: {
      total: 5, attentionRequiredCount: 2,
      byStatus: [{ status: "in_progress", packageCount: 1 }],
      blockers: [{
        id: "42e834b8-5167-4dc6-9eb8-fc7b89d2da86",
        status: "in_progress", updatedAt: "2026-11-30T08:00:00.000Z",
        tasks: { queued: 0, accepted: 0, inProgress: 0, retryWaiting: 0, awaitingApproval: 0 }
      }]
    },
    taskLedger: [{ packageStatus: "in_progress", taskStatus: "completed", taskCount: 4 }]
  });
  assert.equal(stale.activePackages, 1);
  assert.equal(stale.activePackagesAreStale, true);

  const live = summarizeIntelligenceDiagnostics({
    packages: {
      total: 5, attentionRequiredCount: 2,
      byStatus: [{ status: "in_progress", packageCount: 1 }],
      blockers: [{
        id: "42e834b8-5167-4dc6-9eb8-fc7b89d2da86",
        status: "in_progress", updatedAt: "2026-11-30T08:00:00.000Z",
        tasks: { queued: 0, accepted: 0, inProgress: 1, retryWaiting: 0, awaitingApproval: 0 }
      }]
    },
    taskLedger: [
      { packageStatus: "in_progress", taskStatus: "completed", taskCount: 3 },
      { packageStatus: "in_progress", taskStatus: "in_progress", taskCount: 1 }
    ]
  });
  assert.equal(live.activePackages, 1);
  assert.equal(live.activePackagesAreStale, false);

  const unknown = summarizeIntelligenceDiagnostics({
    packages: {
      total: 5, attentionRequiredCount: 2,
      byStatus: [{ status: "in_progress", packageCount: 1 }],
      blockers: [{
        id: "42e834b8-5167-4dc6-9eb8-fc7b89d2da86",
        status: "in_progress", updatedAt: "2026-11-30T08:00:00.000Z"
        // Missing task counts are unknown, never interpreted as an empty package.
      }]
    }
  });
  assert.equal(unknown.activePackages, 1, "missing task-ledger evidence must fail closed");
  assert.equal(unknown.activePackagesAreStale, false);
});

test("self-repair reconciles a stale empty active package that has no task-ledger rows", async () => {
  const calls = [];
  let diagnosticsRead = 0;
  const packageId = "42e834b8-5167-4dc6-9eb8-fc7b89d2da86";
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/scope-diagnostics")) {
      diagnosticsRead++;
      if (diagnosticsRead === 1) return {
        ok: true,
        json: async () => ({
          packages: {
            total: 10, attentionRequiredCount: 2,
            byStatus: [{ status: "in_progress", packageCount: 1 }],
            blockers: [{
              id: packageId, status: "in_progress", updatedAt: "2026-11-30T08:00:00.000Z",
              tasks: { queued: 0, accepted: 0, inProgress: 0, retryWaiting: 0, awaitingApproval: 0, terminalProblem: 0 }
            }]
          },
          // Empty orphan packages have no task-ledger rows at all.
          taskLedger: [],
          blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 2 }]
        })
      };
      return {
        ok: true,
        json: async () => ({
          packages: { total: 10, attentionRequiredCount: 3, byStatus: [{ status: "attention_required", packageCount: 3 }] },
          blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 2 }]
        })
      };
    }
    if (url.endsWith("/work-packages/" + packageId)) {
      return { ok: true, json: async () => ({ success: true, workPackage: { id: packageId, status: "attention_required" } }) };
    }
    return { ok: true, json: async () => ({ success: true, workPackageId: "fresh-package", status: "queued", taskCount: 2 }) };
  };

  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "a".repeat(40),
    eventName: "schedule",
    now: new Date("2026-11-30T08:07:00.000Z"),
    fetchImpl
  });
  assert.equal(result.success, true);
  assert.equal(result.workPackageId, "fresh-package");
  assert.equal(diagnosticsRead, 2);
  assert.equal(calls[1].url, "https://worker.example/agent/v1/work-packages/" + packageId);
  assert.equal(calls[2].url, "https://worker.example/agent/v1/work-packages/scope-diagnostics");
});

test("self-repair submits one idempotent owner-scoped mission from sanitized diagnostics", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/scope-diagnostics")) {
      return { ok: true, json: async () => ({
        packages: { total: 20, attentionRequiredCount: 4 },
        attentionRequiredDiagnostics: {
        objectiveVerification: [{ reason: "acceptance_criteria_unproven", packageCount: 2, criteriaPassed: 1, criteriaTotal: 3 }],
        taskBreakdown: [{
          taskStatus: "retry_wait", actionType: "propose_code_patch", cause: "http_input_rejected",
          failureCode: "http_input_rejected", diagnosticCode: "generated_diff_validation_failed",
          validationReason: "contains_non_addition", additions: 0, deletions: 0, contexts: 7,
          correctiveRetryAttempted: true, taskCount: 1
        }]
      },
        blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 3 }],
        nonRetryableFailureDiagnostics: { inspected: 3, categories: [{ actionType: "inspect_repository", category: "http_400_bad_request", taskCount: 3 }], failureFingerprints: [{ actionType: "inspect_repository", id: "root_cause_http_400_bad_request", priority: "high", rootCause: "The receiver rejected the request shape", recommendation: "Compare producer and consumer schemas", failureStage: "agent_api", phase: "execute", operation: "agent_api", apiOperation: "repository_analyze", httpMethod: "POST", requestAttempt: 2, apiElapsedMs: 17441, httpStatus: 400, errorName: "TypeError", transportCode: "ETIMEDOUT", confidence: "high", providerAttempts: [{ provider: "cloudflare", reason: "daily_quota", stage: "provider_request", status: 429 }], count: 3 }] }
      }) };
    }
    return { ok: true, json: async () => ({
      success: true, workPackageId: "package-1", status: "queued", taskCount: 2,
      planner: { provider: "deterministic_fallback" },
      fallback: true,
      fallbackReason: "ai_plan_validation_failed",
      plannerValidationCode: "task_action_not_authorized",
      diagnostic: {
        stage: "workers_ai_inference", operation: "mission_plan",
        traceId: "trace-123", elapsedMs: 1250, name: "TypeError",
        causeName: "Error", status: 503,
        message: "PRIVATE_TOKEN must never be returned",
        stack: "PRIVATE_TOKEN must never be returned"
      }
    }) };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "a".repeat(40),
    eventName: "schedule",
    now: new Date("2026-11-30T08:07:00.000Z"),
    fetchImpl
  });
  assert.equal(result.success, true);
  assert.equal(result.workPackageId, "package-1");
  assert.equal(result.fallback, true);
  assert.equal(result.fallbackReason, "ai_plan_validation_failed");
  assert.equal(result.plannerValidationCode, "task_action_not_authorized");
  assert.deepEqual(result.diagnostic, {
    stage: "workers_ai_inference", operation: "mission_plan",
    traceId: "trace-123", elapsedMs: 1250, name: "TypeError",
    causeName: "Error", status: 503
  });
  assert.equal(JSON.stringify(result).includes("PRIVATE_TOKEN"), false);
  assert.equal(calls.length, 2);
  const submitted = JSON.parse(calls[1].options.body);
  assert.equal(submitted.ownerUid, "mehran_intelligence");
  assert.equal(submitted.automatic, true);
  assert.equal(submitted.idempotencyKey, "intelligence-self-repair:20261130T0800");
  assert.match(submitted.mission, /non_retryable_agent_error/);
  assert.match(submitted.mission, /http_400_bad_request/);
  assert.match(submitted.mission, /root_cause_http_400_bad_request/);
  assert.match(submitted.mission, /"apiOperation":"repository_analyze"/);
  assert.match(submitted.mission, /"httpMethod":"POST"/);
  assert.match(submitted.mission, /"requestAttempt":2/);
  assert.match(submitted.mission, /"apiElapsedMs":17441/);
  assert.match(submitted.mission, /"errorName":"TypeError"/);
  assert.match(submitted.mission, /"transportCode":"ETIMEDOUT"/);
  assert.match(submitted.mission, /"confidence":"high"/);
  assert.match(submitted.mission, /"provider":"cloudflare"/);
  assert.match(submitted.mission, /"reason":"daily_quota"/);
  assert.match(submitted.mission, /repair_context_only_patch_generation/);
  assert.match(submitted.mission, /generated_diff_validation_failed/);
  assert.match(submitted.mission, /contains_non_addition/);
  assert.match(submitted.mission, /"additions":0/);
  assert.match(submitted.mission, /"contexts":7/);
  assert.match(submitted.mission, /bounded diagnostic codes and counters/);
  assert.match(submitted.mission, /self-repair cycle/i);
  assert.match(submitted.mission, /prefer an exact deterministic repair/);
  assert.match(submitted.mission, /quota-guarded AI patch proposal/);
  assert.match(submitted.mission, /set deterministicOnly=true/);
  assert.match(submitted.mission, /set deterministicOnly=false/);
  assert.match(submitted.mission, /one to four allowlisted targetPaths/);
  assert.match(submitted.mission, /exact 40-character baseSha/);
  assert.match(submitted.mission, /per-request budget reservation/);
  assert.match(submitted.mission, /if the AI task gate is disabled, the quota is exhausted/);
  assert.match(submitted.mission, /review-only/);
  assert.match(submitted.mission, /one standalone console\\.debug/);
  assert.match(submitted.mission, /verified proposal workflow/);
  assert.match(submitted.mission, /guarded bot-origin, immutable-main-base, allowlisted-path, all-checks-success merge gate/);
  assert.match(submitted.mission, /secrets, credentials, authentication material, security-policy and workflow definitions/);
  assert.doesNotMatch(submitted.mission, /Never write source directly, apply patches, create branches or pull requests, merge, deploy/);
  assert.doesNotMatch(submitted.mission, /do not set deterministicOnly=false/);
  assert.doesNotMatch(submitted.mission, /Automatic source patches in this runner are deterministic-only/);
  assert.match(submitted.mission, /preserve insufficient_evidence/);
  assert.equal(buildDeterministicRoutinePlan(submitted.mission, { baseSha: "a".repeat(40) }), null,
    "proposal intent must route through the AI planner instead of the read-only routine planner");
  assert.match(submitted.mission, /"id":"verify_objective_acceptance_criteria_unproven"/);
  assert.match(submitted.mission, /verify_objective_acceptance_criteria_unproven/);
  assert.match(submitted.mission, /"criteriaPassed":1/);
  assert.match(submitted.mission, /"automaticExecution":true/);
  assert.match(submitted.mission, /"requiresReview":false/);
  const routinePlan = buildDeterministicRoutinePlan(submitted.mission, { baseSha: "a".repeat(40) });
  assert.equal(routinePlan, null, "proposal-intent missions must not silently downgrade to read-only checks");
});


test("manual dispatch uses unique run-scoped keys and scheduled recovery advances every four-hour window", async () => {
  const submittedKeys = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith("/scope-diagnostics")) return { ok: true, json: async () => ({
      packages: { total: 3, attentionRequiredCount: 1 },
      blockedTaskCauses: [{ cause: "execution_blocked", taskCount: 1 }]
    }) };
    submittedKeys.push(JSON.parse(options.body).idempotencyKey);
    return { ok: true, json: async () => ({ success: true, workPackageId: "pkg", status: "queued", taskCount: 1 }) };
  };
  const common = {
    baseUrl: "https://worker.example", ownerToken: "x".repeat(48),
    baseSha: "c".repeat(40), now: new Date("2026-11-30T08:07:00.000Z"), fetchImpl
  };
  await runIntelligenceSelfRepair({ ...common, eventName: "workflow_dispatch", runId: "464900001" });
  await runIntelligenceSelfRepair({ ...common, eventName: "workflow_dispatch", runId: "464900002" });
  await runIntelligenceSelfRepair({ ...common, eventName: "schedule", runId: "464900003" });
  await runIntelligenceSelfRepair({ ...common, eventName: "schedule", runId: "464900004", now: new Date("2026-11-30T12:07:00.000Z") });
  assert.deepEqual(submittedKeys, [
    "intelligence-self-repair:manual-464900001",
    "intelligence-self-repair:manual-464900002",
    "intelligence-self-repair:20261130T0800",
    "intelligence-self-repair:20261130T1200"
  ]);
});

test("self-repair advances when the only existing package is waiting for a retry", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/scope-diagnostics")) return {
      ok: true,
      json: async () => ({
        packages: { total: 4, attentionRequiredCount: 1, byStatus: [{ status: "waiting_retry", packageCount: 1 }] },
        taskLedger: [{ packageStatus: "waiting_retry", taskStatus: "retry_wait", taskCount: 1 }],
        blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 2 }]
      })
    };
    return { ok: true, json: async () => ({ success: true, workPackageId: "fresh-cycle", status: "queued", taskCount: 3, planner: "workers_ai" }) };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example", ownerToken: "x".repeat(48),
    baseSha: "e".repeat(40), eventName: "schedule",
    now: new Date("2026-12-04T00:07:00.000Z"), fetchImpl
  });
  assert.equal(result.success, true);
  assert.equal(result.workPackageId, "fresh-cycle");
  assert.equal(calls.length, 2, "a retry-wait package must not prevent a new self-repair mission");
});

test("queued packages with only retry-waiting tasks do not block a fresh self-repair mission", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/scope-diagnostics")) return {
      ok: true,
      json: async () => ({
        packages: {
          total: 408,
          attentionRequiredCount: 150,
          byStatus: [{ status: "queued", packageCount: 1 }],
          blockersTruncated: false,
          blockers: [{
            id: "7278f904-2f82-4afe-bad8-7fa8d99ac24d",
            status: "queued",
            updatedAt: "2026-12-04 02:46:14",
            tasks: { queued: 0, accepted: 0, inProgress: 0, retryWaiting: 1, awaitingApproval: 0 }
          }]
        },
        blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 99 }],
        generatorLock: { status: "released", leaseActive: false }
      })
    };
    return {
      ok: true,
      json: async () => ({ success: true, workPackageId: "fresh-repair", status: "queued", taskCount: 3, planner: "workers_ai" })
    };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "f".repeat(40),
    eventName: "schedule",
    now: new Date("2026-12-04T04:07:00.000Z"),
    fetchImpl
  });
  assert.equal(result.success, true);
  assert.equal(result.workPackageId, "fresh-repair");
  assert.equal(calls.length, 2, "a queued package with only retry-waiting tasks must not block a new mission");
});

test("queued packages with claimable tasks still block overlapping self-repair missions", () => {
  const summary = summarizeIntelligenceDiagnostics({
    packages: {
      total: 2,
      attentionRequiredCount: 1,
      byStatus: [{ status: "queued", packageCount: 1 }],
      blockersTruncated: false,
      blockers: [{
        id: "7278f904-2f82-4afe-bad8-7fa8d99ac24d",
        status: "queued",
        updatedAt: "2026-12-04 02:46:14",
        tasks: { queued: 1, accepted: 0, inProgress: 0, retryWaiting: 1, awaitingApproval: 0 }
      }]
    }
  });
  assert.equal(summary.activePackages, 1);
  assert.equal(summary.retryWaitingPackages, 0);
});

test("self-repair waits for an active package instead of creating overlapping missions", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({
      packages: { total: 9, attentionRequiredCount: 2, byStatus: [{ status: "in_progress", packageCount: 1 }] },
      blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 2 }],
      generatorLock: { status: "reserved", leaseActive: true }
    }) };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example", ownerToken: "x".repeat(48),
    baseSha: "d".repeat(40), eventName: "schedule",
    now: new Date("2026-11-30T08:07:00.000Z"), fetchImpl
  });
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "active_work_package_exists");
  assert.equal(result.activePackages, 1);
  assert.equal(result.generatorLockActive, true);
  assert.equal(calls.length, 1, "the planner must not be called while an active package or reservation exists");
});

test("self-repair reports the actual task count and planner for an existing duplicate package", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/scope-diagnostics")) {
      return { ok: true, json: async () => ({
        packages: { total: 8, attentionRequiredCount: 2 },
        blockedTaskCauses: [{ cause: "execution_blocked", taskCount: 2 }]
      }) };
    }
    return { ok: true, json: async () => ({
      success: true, duplicate: true, workPackageId: "existing-package",
      status: "completed", taskCount: 4, planner: "deterministic_fallback",
      fallbackReason: "workers_ai_unavailable"
    }) };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "b".repeat(40),
    eventName: "schedule",
    now: new Date("2026-11-30T08:07:00.000Z"),
    fetchImpl
  });
  assert.equal(result.duplicate, true);
  assert.equal(result.workPackageId, "existing-package");
  assert.equal(result.taskCount, 4);
  assert.equal(result.planner, "deterministic_fallback");
  assert.equal(result.fallbackReason, "workers_ai_unavailable");
  assert.equal(calls.length, 2);
});


test("self-repair preserves every bounded work-package validation code", async () => {
  const validationCodes = [
    "work_package_invalid", "task_identity_invalid", "task_action_invalid",
    "task_action_not_authorized", "dependency_shape_invalid", "inspection_paths_invalid",
    "test_base_sha_invalid", "patch_objective_invalid", "patch_base_sha_invalid",
    "patch_target_path_invalid", "task_optional_field_invalid", "task_action_fields_invalid"
  ];
  for (const validationCode of validationCodes) {
    const fetchImpl = async url => url.endsWith("/scope-diagnostics")
      ? { ok: true, json: async () => ({ packages: { total: 1, attentionRequiredCount: 1 } }) }
      : { ok: true, json: async () => ({
          success: true, workPackageId: "package-1", status: "queued", taskCount: 1,
          fallback: true, fallbackReason: "ai_plan_validation_failed", plannerValidationCode: validationCode
        }) };
    const result = await runIntelligenceSelfRepair({
      baseUrl: "https://worker.example",
      ownerToken: "x".repeat(48),
      baseSha: "a".repeat(40),
      eventName: "schedule",
      now: new Date("2026-11-30T08:07:00.000Z"),
      fetchImpl
    });
    assert.equal(result.plannerValidationCode, validationCode);
  }
});

test("self-repair mission planning errors expose only bounded diagnostic codes", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    if (url.endsWith("/agent/v1/work-packages/scope-diagnostics")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, partial: true, routineOnly: true, packages: { total: 1, attentionRequiredCount: 1, byStatus: [{ status: "attention_required", packageCount: 1 }] } })
      };
    }
    return {
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: "Mission planning failed.",
        diagnostic: { stage: "workers_ai_inference", operation: "mission_plan", traceId: "trace_123", code: "ai_budget_exhausted", message: "do not surface raw details" },
        code: -32602,
        plannerValidationCode: "task_action_invalid"
      })
    };
  };
  await assert.rejects(() => runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "d".repeat(40),
    eventName: "schedule",
    runId: "123456",
    now: new Date("2026-11-30T08:07:00.000Z"),
    fetchImpl
  }), /Self-repair mission planning HTTP 400: Mission planning failed\. stage=workers_ai_inference code=ai_budget_exhausted traceId=trace_123 plannerCode=-32602 plannerValidationCode=task_action_invalid/);
  assert.equal(calls, 2);
});

test("self-repair surfaces only safe diagnostics stage and code when scope diagnostics fail", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ success: false, error: "Internal service error", diagnostic: {
      stage: "task_ledger", code: "d1_internal_error"
    } })
  });
  await assert.rejects(() => runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "c".repeat(40),
    eventName: "schedule",
    now: new Date("2026-11-30T08:07:00.000Z"),
    fetchImpl
  }), /Self-repair diagnostics HTTP 500 stage=task_ledger code=d1_internal_error/);
});

test("diagnostic summary accepts the deployed aggregate-count schema", () => {
  const summary = summarizeIntelligenceDiagnostics({
    packages: { total: 326, attentionRequiredCount: 124 },
    blockedTaskCauses: [{ cause: "non_retryable_agent_error", count: 98 }],
    taskEligibility: [{ eligibility: "dependency_terminal", count: 17 }],
    attentionRequiredDiagnostics: {
      taskBreakdown: [{ taskStatus: "blocked", count: 137 }],
      objectiveVerification: [{ verificationStatus: "acceptance_criteria_unproven", count: 4 }]
    },
    nonRetryableFailureDiagnostics: {
      inspected: 120,
      categories: [{ actionType: "propose_code_patch", category: "http_400_bad_request", count: 11 }],
      failureFingerprints: [{
        actionType: "propose_code_patch", id: "root_cause_http_400_bad_request",
        priority: "high", rootCause: "Request rejected", recommendation: "Inspect request contract", count: 11
      }]
    }
  });
  assert.deepEqual(summary.blockedTasks, [{ cause: "non_retryable_agent_error", count: 98 }]);
  assert.deepEqual(summary.taskEligibility, [{ eligibility: "dependency_terminal", count: 17 }]);
  assert.deepEqual(summary.attentionTaskBreakdown, [{
    taskStatus: "blocked", actionType: "other", category: "other", cause: "unknown",
    failureCode: "", diagnosticCode: "", validationReason: "", additions: null, deletions: null,
    contexts: null, correctiveRetryAttempted: false, count: 137
  }]);
  assert.deepEqual(summary.objectiveVerification, [{
    reason: "acceptance_criteria_unproven", packages: 4, criteriaPassed: null, criteriaTotal: null
  }]);
  assert.deepEqual(summary.failureCategories, [{
    actionType: "propose_code_patch", category: "http_400_bad_request", count: 11
  }]);
});

test("self-repair outcome is successful only for a submitted mission or explicit safe skip", () => {
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ success: true, workPackageId: "pkg-1" }), true);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ success: true, workPackageId: "" }), false);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ skipped: true, reason: "active_work_package_exists" }), true);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ skipped: true, reason: "no_actionable_failures" }), true);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ skipped: true, reason: "outside_scheduled_self_repair_window" }), true);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ skipped: true, reason: "owner_or_repository_identity_unavailable" }), false);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ success: false, skipped: true, reason: "planner_error" }), false);
  assert.equal(isSafeIntelligenceSelfRepairOutcome({ success: false }), false);
});

test("self-repair diagnostics request evidence-gated proposals without granting source-write authority", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/scope-diagnostics")) return {
      ok: true,
      json: async () => ({
        packages: { total: 4, attentionRequiredCount: 1 },
        blockedTaskCauses: [{ cause: "non_retryable_agent_error", taskCount: 2 }],
        taskEligibility: [{ eligibility: "dependency_terminal", taskCount: 1 }],
        attentionRequiredDiagnostics: {
          objectiveVerification: [{ reason: "acceptance_criteria_unproven", packageCount: 1, criteriaPassed: 2, criteriaTotal: 3 }]
        },
        nonRetryableFailureDiagnostics: {
          inspected: 2,
          categories: [{ actionType: "propose_code_patch", category: "http_400_bad_request", taskCount: 1 }],
          failureFingerprints: [{
            actionType: "propose_code_patch", id: "analysis_output_invalid", priority: "high", count: 1,
            rootCause: "Analysis output failed validation",
            recommendation: "Create a deterministic regression test and update the producer contract."
          }]
        }
      })
    };
    return {
      ok: true,
      json: async () => ({ success: true, workPackageId: "deterministic-package", status: "queued", taskCount: 2, planner: "deterministic_routine" })
    };
  };
  const result = await runIntelligenceSelfRepair({
    baseUrl: "https://worker.example",
    ownerToken: "x".repeat(48),
    baseSha: "a".repeat(40),
    eventName: "schedule",
    now: new Date("2026-11-30T12:07:00.000Z"),
    fetchImpl
  });
  assert.equal(result.success, true);
  const submitted = JSON.parse(calls[1].options.body);
  assert.equal(submitted.automatic, true);
  const deterministicPlan = buildDeterministicRoutinePlan(submitted.mission, { baseSha: "a".repeat(40) });
  assert.equal(deterministicPlan, null, "proposal intent must route through the evidence-aware AI planner");
  assert.match(submitted.mission, /analysis_output_invalid/);
  assert.match(submitted.mission, /deterministicOnly=true/);
  assert.match(submitted.mission, /verified-proposal pipeline/);
  assert.match(submitted.mission, /preserve insufficient_evidence/);
  assert.match(submitted.mission, /secrets, credentials, authentication material, security-policy and workflow definitions/);
  assert.doesNotMatch(submitted.mission, /Never write source directly, apply patches, create branches or pull requests, merge, deploy/);
  assert.doesNotMatch(submitted.mission, /Create a deterministic regression test/);
  assert.doesNotMatch(submitted.mission, /\b(secret|credential|wallet|transaction)\s*[:=]/i);
});
