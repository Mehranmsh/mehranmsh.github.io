import test from "node:test";
import assert from "node:assert/strict";
import { buildIntelligenceFailureFingerprints, buildIntelligenceRemediationPlan } from "./intelligence-remediation-planner.mjs";

test("remediation planner prioritizes unknown failures without pretending to know their root cause", () => {
  const plan = buildIntelligenceRemediationPlan({
    nonRetryableFailureDiagnostics: { categories: [
      { actionType: "inspect_repository", category: "other_non_retryable", taskCount: 67 },
      { actionType: "propose_code_patch", category: "other_non_retryable", taskCount: 21 },
      { actionType: "run_repository_tests", category: "schema_verification_failed", taskCount: 5 }
    ] },
    blockedTaskCauses: [{ cause: "dependency_terminal", taskCount: 19 }],
    taskEligibility: [{ eligibility: "dependency_pending", taskCount: 2 }]
  });
  assert.equal(plan.mode, "deterministic_read_only_plan");
  assert.equal(plan.status, "actionable_plan_available");
  assert.equal(plan.items[0].id, "collect_safe_failure_fingerprints");
  assert.equal(plan.items[0].count, 88);
  assert.match(plan.items[0].plan, /Root cause is not yet evidenced/);
  assert.ok(plan.items.some(item => item.id === "inspect_dependency_chain" && item.count === 19));
  assert.ok(plan.items.some(item => item.id === "inspect_pending_dependencies" && item.count === 2));
  assert.equal(plan.items.every(item => item.automaticExecution === false && item.requiresReview === true), true);
});

test("remediation plan is deterministic, bounded, and rejects unrecognized category labels", () => {
  const input = {
    nonRetryableFailureDiagnostics: { categories: [
      { category: "invented_instruction", taskCount: 4 },
      { category: "http_client_error", taskCount: 2 },
      { category: "invalid_input", taskCount: -8 },
      { category: "invalid_input", taskCount: 1 }
    ] },
    blockedTaskCauses: [{ cause: "dependency_terminal", taskCount: 3 }],
    taskEligibility: [{ eligibility: "dependency_pending", taskCount: 1 }]
  };
  const first = buildIntelligenceRemediationPlan(input);
  const second = buildIntelligenceRemediationPlan(input);
  assert.deepEqual(first, second);
  assert.ok(first.items.length <= 20);
  assert.equal(first.items.find(item => item.id === "collect_safe_failure_fingerprints").count, 4);
  assert.equal(first.safety.readOnly, true);
  assert.equal(first.safety.taskMutation, false);
  assert.equal(first.safety.automaticRetry, false);
  assert.equal(first.safety.sourceWrite, false);
  assert.equal(first.safety.aiInference, false);
  assert.equal(first.safety.secretAccess, false);
  assert.equal(first.safety.userDataAccess, false);
  assert.equal(first.safety.walletAccess, false);
  assert.equal(first.safety.transactionExecution, false);
});

test("empty diagnostics produce an explicit no-action plan", () => {
  const plan = buildIntelligenceRemediationPlan({});
  assert.equal(plan.status, "no_actionable_blockers");
  assert.deepEqual(plan.items, []);
});


test("failure fingerprints identify evidenced root causes without returning raw failure text", () => {
  const rows = [
    { action_type: "run_repository_tests", result_text: "AssertionError: expected true but got false" },
    { action_type: "run_repository_tests", result_text: "AssertionError: expected true but got false" },
    { action_type: "inspect_repository", result_text: "Error: Cannot find module './missing.mjs'" },
    { action_type: "propose_code_patch", result_text: "Workers AI quota exceeded (429)" },
    { action_type: "service_health_report", result_text: "private token=do-not-return-this-value; opaque failure" }
  ];
  const fingerprints = buildIntelligenceFailureFingerprints(rows);
  assert.ok(fingerprints.some(item => item.id === "test_assertion" && item.count === 2 && item.confidence === "high"));
  assert.ok(fingerprints.some(item => item.id === "module_resolution" && item.count === 1));
  assert.ok(fingerprints.some(item => item.id === "workers_ai_quota" && item.count === 1));
  assert.ok(fingerprints.some(item => item.id === "unclassified_failure" && item.confidence === "insufficient_evidence"));
  assert.equal(JSON.stringify(fingerprints).includes("do-not-return-this-value"), false);
  assert.equal(JSON.stringify(fingerprints).includes("private token"), false);
});

test("remediation plan uses evidence fingerprints and keeps all recommendations review-only", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "run_repository_tests", result_text: "AssertionError: expected status 200" },
    { action_type: "run_repository_tests", result_text: "AssertionError: expected status 200" }
  ]);
  const plan = buildIntelligenceRemediationPlan({ failureFingerprints: fingerprints });
  assert.equal(plan.items[0].id, "root_cause_test_assertion");
  assert.equal(plan.items[0].count, 2);
  assert.match(plan.items[0].rootCause, /test or acceptance assertion failed/);
  assert.equal(plan.items[0].automaticExecution, false);
  assert.equal(plan.items[0].requiresReview, true);
  assert.equal(plan.safety.aiInference, false);
  assert.equal(plan.safety.secretAccess, false);
  assert.equal(plan.safety.userDataAccess, false);
  assert.equal(plan.safety.walletAccess, false);
  assert.equal(plan.safety.transactionExecution, false);
});

test("structured executor fingerprints are classified without returning raw error text", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "propose_code_patch", result_text: JSON.stringify({ failureCode: "http_authorization", httpStatusLabel: "HTTP 403" }) },
    { action_type: "inspect_repository", result_text: JSON.stringify({ failureCode: "executor_precondition_failed" }) },
    { action_type: "run_repository_tests", result_text: JSON.stringify({ failureCode: "unclassified_executor_error", detail: "must-not-escape" }) }
  ]);
  assert.ok(fingerprints.some(item => item.id === "http_authorization" && item.count === 1));
  assert.ok(fingerprints.some(item => item.id === "executor_precondition" && item.count === 1));
  assert.ok(fingerprints.some(item => item.id === "unclassified_failure" && item.count === 1));
  assert.equal(JSON.stringify(fingerprints).includes("must-not-escape"), false);
});


test("HTTP failure fingerprints retain exact status, task action, and bounded executor stage", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: "Agent API HTTP 400: rejected input" },
    { action_type: "inspect_repository", result_text: "Agent API HTTP 403: rejected" },
    { action_type: "run_repository_tests", result_text: "stage=verify_report; HTTP 422: invalid report" },
    { action_type: "service_health_report", result_text: "Agent API HTTP 503: service error" }
  ]);
  const badRequest = fingerprints.find(item => item.id === "http_400_bad_request");
  const forbidden = fingerprints.find(item => item.id === "http_403_forbidden");
  const unprocessable = fingerprints.find(item => item.id === "http_422_unprocessable");
  const upstream = fingerprints.find(item => item.id === "http_5xx_server_error");
  assert.equal(badRequest.actionType, "inspect_repository");
  assert.equal(badRequest.failureStage, "agent_api_request");
  assert.equal(badRequest.httpStatus, 400);
  assert.equal(forbidden.httpStatus, 403);
  assert.equal(unprocessable.failureStage, "verify_report");
  assert.equal(unprocessable.httpStatus, 422);
  assert.equal(upstream.httpStatus, 503);
  assert.equal(JSON.stringify(fingerprints).includes("rejected input"), false);
});

test("legacy failures retain only their known action boundary, never unsafe stage text", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: "stage=read_secret_value; token=never-return-this-value HTTP 404" },
    { action_type: "run_repository_tests", result_text: "opaque test failure with no structured stage" },
    { action_type: "source_security_audit", result_text: "opaque audit failure with no structured stage" }
  ]);
  assert.equal(fingerprints.find(x => x.actionType === "inspect_repository").failureStage, "repository_inspection");
  assert.equal(fingerprints.find(x => x.actionType === "inspect_repository").httpStatus, 404);
  assert.equal(fingerprints.find(x => x.actionType === "run_repository_tests").failureStage, "repository_tests");
  assert.equal(fingerprints.find(x => x.actionType === "source_security_audit").failureStage, "source_security_audit");
  const genericApi = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: 'Safe diagnostic: {"stage":"agent_api","phase":"execute","httpStatus":503}' },
    { action_type: "propose_code_patch", result_text: 'Safe diagnostic: {"stage":"agent_api_request","phase":"execute","httpStatus":502}' }
  ]);
  assert.equal(genericApi.find(x => x.actionType === "inspect_repository").failureStage, "agent_api");
  assert.equal(genericApi.find(x => x.actionType === "propose_code_patch").failureStage, "agent_api_request");
  assert.equal(JSON.stringify(fingerprints).includes("never-return-this-value"), false);
  assert.equal(JSON.stringify(fingerprints).includes("read_secret_value"), false);
});


test("nested safe executor diagnostics retain bounded stage, HTTP status, and allowlisted error signatures", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type:"inspect_repository", result_text:'Safe diagnostic: {"stage":"execute","phase":"execute","failureCode":"unclassified_executor_error","httpStatus":null,"errorName":"TypeError","transportCode":"ECONNRESET"}' },
    { action_type:"inspect_repository", result_text:'Safe diagnostic: {"stage":"checkpoint","phase":"checkpoint","failureCode":"unclassified_executor_error","httpStatus":409,"errorName":"Error"}' },
    { action_type:"run_repository_tests", result_text:'Safe diagnostic: {"stage":"execute","phase":"execute","failureCode":"unclassified_executor_error","detail":"must-not-escape","errorName":"SecretError","transportCode":"PRIVATE_TOKEN"}' }
  ]);
  const execute = fingerprints.find(x=>x.actionType==="inspect_repository" && x.failureStage==="execute");
  const checkpoint = fingerprints.find(x=>x.actionType==="inspect_repository" && x.failureStage==="checkpoint");
  assert.equal(execute.id,"unclassified_executor_error");
  assert.equal(execute.count,1);
  assert.equal(execute.confidence,"insufficient_evidence");
  assert.equal(execute.errorName,"TypeError");
  assert.equal(execute.transportCode,"ECONNRESET");
  assert.equal(checkpoint.id,"unclassified_executor_error");
  assert.equal(checkpoint.errorName,"Error");
  assert.equal(checkpoint.httpStatus,409);
  assert.equal(JSON.stringify(fingerprints).includes("must-not-escape"),false);
  assert.equal(JSON.stringify(fingerprints).includes("PRIVATE_TOKEN"),false);
  assert.equal(JSON.stringify(fingerprints).includes("SecretError"),false);
});


test("safe diagnostic codes refine generic executor failures into actionable root causes", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type:"propose_code_patch", result_text:'Bounded runner failed: patch_generation_rejected. Safe diagnostic: {"stage":"patch_generation","phase":"execute","failureCode":"patch_generation_rejected","diagnosticCode":"ai_budget_exhausted","httpStatus":429}' },
    { action_type:"propose_code_patch", result_text:'Bounded runner failed: patch_request_contract_rejected. Safe diagnostic: {"stage":"patch_request_validation","phase":"execute","failureCode":"patch_request_contract_rejected","diagnosticCode":"request_contract_invalid","httpStatus":400}' },
    { action_type:"propose_code_patch", result_text:'Bounded runner failed: patch_generation_rejected. Safe diagnostic: {"stage":"generated_diff_validation","phase":"execute","failureCode":"patch_generation_rejected","diagnosticCode":"generated_diff_validation_failed","validationReason":"path_mismatch"}' },
    { action_type:"inspect_repository", result_text:'Bounded runner failed: unclassified_executor_error. Safe diagnostic: {"stage":"execute","phase":"execute","failureCode":"unclassified_executor_error","errorName":"TypeError","transportCode":"ECONNRESET"}' }
  ]);
  const quota = fingerprints.find(x=>x.id==="workers_ai_quota");
  const request = fingerprints.find(x=>x.id==="patch_request_contract_rejected");
  const diff = fingerprints.find(x=>x.id==="generated_diff_validation_failed");
  const unknown = fingerprints.find(x=>x.id==="unclassified_executor_error");
  assert.equal(quota.httpStatus,429);
  assert.equal(quota.failureStage,"patch_generation");
  assert.equal(request.httpStatus,400);
  assert.equal(request.failureStage,"patch_request_validation");
  assert.equal(diff.failureStage,"generated_diff_validation");
  assert.equal(unknown.confidence,"insufficient_evidence");
  assert.equal(unknown.errorName,"TypeError");
  assert.equal(unknown.transportCode,"ECONNRESET");
  assert.equal(JSON.stringify(fingerprints).includes("path_mismatch"),false);
  assert.equal(JSON.stringify(fingerprints).includes("ECONNRESET"),true);
});

test("structured HTTP failureCode JSON is classified by exact code", () => {
  const codes = [
    ["http_400_bad_request", "http_400_bad_request"],
    ["http_401_unauthorized", "http_401_unauthorized"],
    ["http_403_forbidden", "http_403_forbidden"],
    ["http_404_route_missing", "http_404_route_missing"],
    ["http_409_conflict", "http_409_conflict"],
    ["http_422_unprocessable", "http_422_unprocessable"],
    ["http_429_rate_limited", "http_429_rate_limited"],
    ["http_5xx_server_error", "http_5xx_server_error"],
    ["executor_unknown_error", "executor_unknown_error"]
  ];
  for (const [failureCode, expected] of codes) {
    const fingerprints = buildIntelligenceFailureFingerprints([{
      action_type: "inspect_repository",
      result_text: JSON.stringify({ failureCode })
    }]);
    assert.equal(fingerprints[0].id, expected, failureCode);
    assert.equal(fingerprints[0].confidence, "high", failureCode);
  }
});

test("runner failure categories normalize to actionable remediation groups", () => {
  const plan = buildIntelligenceRemediationPlan({
    nonRetryableFailureDiagnostics: { categories: [
      { actionType: "inspect_repository", category: "http_authorization", taskCount: 2 },
      { actionType: "inspect_repository", category: "upstream_unavailable", taskCount: 3 },
      { actionType: "inspect_repository", category: "network_transport", taskCount: 1 },
      { actionType: "inspect_repository", category: "timeout", taskCount: 1 },
      { actionType: "inspect_repository", category: "module_resolution", taskCount: 1 },
      { actionType: "inspect_repository", category: "patch_request_contract_rejected", taskCount: 1 }
    ] }
  });
  assert.ok(plan.items.some(item => item.id === "verify_service_authorization" && item.count === 2));
  assert.ok(plan.items.some(item => item.id === "inspect_http_5xx_upstream" && item.count === 3));
  assert.ok(plan.items.some(item => item.id === "inspect_network_transport" && item.count === 1));
  assert.ok(plan.items.some(item => item.id === "inspect_timeout_boundary" && item.count === 1));
  assert.ok(plan.items.some(item => item.id === "verify_module_resolution" && item.count === 1));
  assert.ok(plan.items.some(item => item.id === "validate_input_contract" && item.count === 1));
});


test("Agent API diagnostics preserve the actual allowlisted operation and group by route", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: 'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"execute","failureCode":"upstream_unavailable","operation":"repository_analyze","httpStatus":503}' },
    { action_type: "inspect_repository", result_text: 'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"execute","failureCode":"upstream_unavailable","operation":"task_claim","httpStatus":503}' },
    { action_type: "inspect_repository", result_text: 'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"execute","failureCode":"upstream_unavailable","operation":"private_secret_read","httpStatus":503}' }
  ]);
  const analyze = fingerprints.find(item => item.operation === "repository_analyze");
  const claim = fingerprints.find(item => item.operation === "task_claim");
  const rejected = fingerprints.find(item => item.operation === null);
  assert.equal(analyze.failureStage, "agent_api");
  assert.equal(analyze.httpStatus, 503);
  assert.equal(claim.failureStage, "agent_api");
  assert.equal(claim.httpStatus, 503);
  assert.ok(rejected);
  assert.equal(JSON.stringify(fingerprints).includes("private_secret_read"), false);
});

test("action-level executor stages remain visible in safe failure fingerprints", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: 'Safe diagnostic: {"stage":"repository_inspection","phase":"execute","failureCode":"unclassified_executor_error"}' },
    { action_type: "run_repository_tests", result_text: 'Safe diagnostic: {"stage":"repository_tests","phase":"execute","failureCode":"unclassified_executor_error"}' },
    { action_type: "source_security_audit", result_text: 'Safe diagnostic: {"stage":"source_security_audit","phase":"execute","failureCode":"unclassified_executor_error"}' },
    { action_type: "propose_code_patch", result_text: 'Safe diagnostic: {"stage":"patch_proposal_execution","phase":"execute","failureCode":"unclassified_executor_error"}' }
  ]);
  assert.ok(fingerprints.some(item => item.failureStage === "repository_inspection"));
  assert.ok(fingerprints.some(item => item.failureStage === "repository_tests"));
  assert.ok(fingerprints.some(item => item.failureStage === "source_security_audit"));
  assert.ok(fingerprints.some(item => item.failureStage === "patch_proposal_execution"));
  assert.equal(JSON.stringify(fingerprints).includes("Safe diagnostic"), false);
});


test("request-boundary diagnostics distinguish route, phase, method, attempts, and latency without leaking trace or raw data", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type:"inspect_repository", result_text:'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"execute","failureCode":"upstream_unavailable","operation":"repository_analyze","apiOperation":"repository_analyze","httpMethod":"POST","requestAttempt":3,"apiElapsedMs":4200,"traceId":"run-123-4","httpStatus":503}' },
    { action_type:"inspect_repository", result_text:'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"task_claim","failureCode":"upstream_unavailable","operation":"task_claim","apiOperation":"task_claim","httpMethod":"GET","requestAttempt":2,"apiElapsedMs":900,"traceId":"run-123-5","httpStatus":503}' },
    { action_type:"inspect_repository", result_text:'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"agent_api","phase":"execute","failureCode":"upstream_unavailable","operation":"repository_analyze","apiOperation":"repository_analyze","httpMethod":"POST","requestAttempt":1,"apiElapsedMs":100,"traceId":"private-token-must-not-escape","httpStatus":503,"detail":"never-return-this"}' }
  ]);
  const analyze = fingerprints.find(item => item.apiOperation === "repository_analyze" && item.requestAttempt === 3);
  const claim = fingerprints.find(item => item.apiOperation === "task_claim");
  assert.ok(analyze && claim);
  assert.equal(analyze.phase, "execute");
  assert.equal(analyze.httpMethod, "POST");
  assert.equal(analyze.apiElapsedMs, 4200);
  assert.equal(claim.phase, "task_claim");
  assert.equal(claim.httpMethod, "GET");
  assert.equal(claim.requestAttempt, 2);
  assert.equal(fingerprints.length, 3, "different safe boundary evidence must not be collapsed");
  assert.equal(JSON.stringify(fingerprints).includes("private-token-must-not-escape"), false);
  assert.equal(JSON.stringify(fingerprints).includes("never-return-this"), false);
  assert.equal(JSON.stringify(fingerprints).includes("run-123-4"), false);
});


test("provider inference failures retain only safe provider attempt fingerprints", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([
    { action_type: "inspect_repository", result_text: 'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"workers_ai_inference","phase":"execute","failureCode":"upstream_unavailable","httpStatus":503,"providerAttempts":[{"provider":"cloudflare","reason":"daily_quota","stage":"inference","status":429,"errorName":"Error","errorCode":"QUOTA","errorMessage":"quota exhausted"},{"provider":"openrouter","reason":"provider_error","stage":"provider_request","status":503,"errorMessage":"Bearer hidden-token"}]}' },
    { action_type: "inspect_repository", result_text: 'Bounded runner failed: upstream_unavailable. Safe diagnostic: {"stage":"workers_ai_inference","phase":"execute","failureCode":"upstream_unavailable","httpStatus":503,"providerAttempts":[{"provider":"gemini","reason":"authentication_failed","stage":"provider_request","status":401}]}' }
  ]);
  assert.equal(fingerprints.length, 2, "different provider outcomes must remain separately diagnosable");
  const cloudflare = fingerprints.find(item => item.providerAttempts?.some(attempt => attempt.provider === "cloudflare"));
  const gemini = fingerprints.find(item => item.providerAttempts?.some(attempt => attempt.provider === "gemini"));
  assert.equal(cloudflare.httpStatus, 503);
  assert.equal(cloudflare.providerAttempts[0].reason, "daily_quota");
  assert.equal(gemini.providerAttempts[0].reason, "authentication_failed");
  assert.equal(JSON.stringify(fingerprints).includes("hidden-token"), false);
  assert.equal(JSON.stringify(fingerprints).includes("Bearer [redacted]"), true);
});


test("objective-verification planner rejects fractional and unsafe package counts", () => {
  const plan = buildIntelligenceRemediationPlan({
    objectiveVerification: [
      { reason: "fractional", packages: 1.5 },
      { reason: "unsafe", packages: Number.MAX_SAFE_INTEGER + 1 },
      { reason: "bounded", packages: 999 }
    ]
  });
  assert.equal(plan.items.some(row => row.category === "fractional"), false);
  assert.equal(plan.items.some(row => row.category === "unsafe"), false);
  const bounded = plan.items.find(row => row.category === "bounded");
  assert.ok(bounded);
  assert.equal(bounded.count, 250);
  assert.equal(bounded.automaticExecution, false);
  assert.equal(bounded.requiresReview, true);
});

test("objective-verification blockers become high-priority review-only remediation items", () => {
  const plan = buildIntelligenceRemediationPlan({
    objectiveVerification: [{
      reason: "acceptance_criteria_unproven",
      packages: 2,
      criteriaPassed: 1,
      criteriaTotal: 3
    }]
  });
  const item = plan.items.find(row => row.id === "verify_objective_acceptance_criteria_unproven");
  assert.ok(item);
  assert.equal(item.priority, "high");
  assert.equal(item.source, "objective_verification");
  assert.equal(item.count, 2);
  assert.equal(item.criteriaPassed, 1);
  assert.equal(item.criteriaTotal, 3);
  assert.match(item.plan, /Do not mark the package complete/);
  assert.equal(item.automaticExecution, false);
  assert.equal(item.requiresReview, true);
  assert.equal(plan.safety.taskMutation, false);
  assert.equal(plan.safety.automaticRetry, false);
});


test("objective-verification planner rejects zero-after-floor counts and inconsistent criteria", () => {
  const plan = buildIntelligenceRemediationPlan({
    objectiveVerification: [
      { reason: "fractional_package_count", packages: 0.5, criteriaPassed: 0, criteriaTotal: 1 },
      { reason: "inconsistent_criteria", packages: 3, criteriaPassed: 4, criteriaTotal: 2 },
      { reason: "bounded_counts", packages: 999999, criteriaPassed: 1000001, criteriaTotal: 1000002 },
      { reason: "unsafe_reason_injection", packages: 1, reason: "private_secret_read;token" }
    ]
  });
  assert.equal(plan.items.some(item => item.id === "verify_objective_fractional_package_count"), false);
  const inconsistent = plan.items.find(item => item.id === "verify_objective_inconsistent_criteria");
  assert.ok(inconsistent);
  assert.equal(inconsistent.count, 3);
  assert.equal(inconsistent.criteriaPassed, null);
  assert.equal(inconsistent.criteriaTotal, null);
  const bounded = plan.items.find(item => item.id === "verify_objective_bounded_counts");
  assert.equal(bounded.count, 250);
  assert.equal(bounded.criteriaPassed, 1000000);
  assert.equal(bounded.criteriaTotal, 1000000);
  const unsafe = plan.items.find(item => item.id === "verify_objective_unclassified_objective_verification");
  assert.ok(unsafe);
  assert.equal(JSON.stringify(plan.items).includes("private_secret_read"), false);
  assert.equal(JSON.stringify(plan.items).includes("token"), false);
  assert.ok(plan.items.every(item => item.automaticExecution === false && item.requiresReview === true));
});

test("patch-analysis diagnostic codes produce specific safe root causes", () => {
  const codes = [
    ["invalid_finding_shape", "analysis_finding_shape_invalid"],
    ["invalid_severity", "analysis_severity_invalid"],
    ["field_limit_exceeded", "analysis_field_limit_exceeded"],
    ["invalid_evidence_array", "analysis_evidence_invalid"],
    ["invalid_evidence_shape", "analysis_evidence_invalid"],
    ["unknown_evidence_path", "analysis_evidence_path_unknown"],
    ["quote_mismatch", "analysis_evidence_quote_mismatch"],
    ["invalid_regression_tests", "analysis_regression_tests_invalid"]
  ];
  const rows = codes.map(([diagnosticCode]) => ({
    action_type: "propose_code_patch",
    result_text: `Bounded runner failed: patch_generation_rejected. Safe diagnostic: ${JSON.stringify({
      stage: "patch_generation", phase: "execute", failureCode: "patch_generation_rejected", diagnosticCode,
      detail: "must-not-escape"
    })}`
  }));
  const fingerprints = buildIntelligenceFailureFingerprints(rows);
  for (const [, expectedId] of codes) {
    assert.ok(fingerprints.some(item => item.id === expectedId), `missing safe classification: ${expectedId}`);
  }
  assert.equal(fingerprints.some(item => item.id === "unclassified_failure"), false);
  assert.equal(JSON.stringify(fingerprints).includes("must-not-escape"), false);
});


test("patch input-budget failures receive a specific root-cause fingerprint", () => {
  const fingerprints = buildIntelligenceFailureFingerprints([{
    action_type: "propose_code_patch",
    result_text: "Bounded runner failed: patch_generation_rejected. Safe diagnostic: " + JSON.stringify({
      stage: "patch_generation",
      phase: "execute",
      failureCode: "patch_generation_rejected",
      diagnosticCode: "input_budget_exceeded",
      httpStatus: 400,
      apiOperation: "agent_api",
      httpMethod: "POST",
      requestAttempt: 1,
      apiElapsedMs: 17441,
      traceId: "47270300755-18",
      inputChars: 42242,
      maxInputChars: 24000,
      detail: "must-not-escape"
    })
  }]);
  const item = fingerprints.find(row => row.id === "patch_input_budget_exceeded");
  assert.ok(item);
  assert.equal(item.httpStatus, 400);
  assert.equal(item.apiOperation, "agent_api");
  assert.equal(item.httpMethod, "POST");
  assert.equal(item.requestAttempt, 1);
  assert.equal(item.apiElapsedMs, 17441);
  assert.equal(item.failureStage, "patch_generation");
  assert.match(item.rootCause, /exceeded the configured character budget/);
  assert.equal(JSON.stringify(fingerprints).includes("must-not-escape"), false);
  assert.equal(item.confidence, "high");
});


test("request-boundary failures retain route, stage, attempt, and latency in remediation", () => {
  const plan = buildIntelligenceRemediationPlan({
    requestFailures: [
      { apiOperation:"repository_analyze", httpMethod:"POST", httpStatus:502, requestAttempt:1, apiElapsedMs:12034, stage:"agent_api", errorName:"Error" },
      { apiOperation:"repository_analyze", httpMethod:"POST", httpStatus:502, requestAttempt:1, apiElapsedMs:15000, stage:"agent_api", errorName:"Error" },
      { apiOperation:"task_claim", httpMethod:"GET", httpStatus:503, requestAttempt:2, apiElapsedMs:9000, stage:"task_claim", errorName:"TimeoutError" },
      { apiOperation:"agent_api", httpMethod:"POST", httpStatus:400, requestAttempt:1, apiElapsedMs:100, stage:"agent_api" },
      { apiOperation:"unknown-secret-route", httpMethod:"POST", httpStatus:502, requestAttempt:1, apiElapsedMs:100, stage:"bad stage" }
    ]
  });
  const analyze = plan.items.find(row => row.id === "request_boundary_http_502_repository_analyze_agent_api");
  assert.ok(analyze);
  assert.equal(analyze.count, 2);
  assert.equal(analyze.httpStatus, 502);
  assert.equal(analyze.apiOperation, "repository_analyze");
  assert.equal(analyze.httpMethod, "POST");
  assert.equal(analyze.failureStage, "agent_api");
  assert.equal(analyze.requestAttempt, 1);
  assert.equal(analyze.maxElapsedMs, 15000);
  assert.match(analyze.rootCause, /exact upstream component is not proven/);
  assert.equal(plan.items.some(row => row.httpStatus === 400), false);
  assert.equal(plan.items.some(row => row.apiOperation === "unknown-secret-route"), false);
  assert.ok(plan.items.every(row => row.automaticExecution === false && row.requiresReview === true));
});

test("classifies context-only generated patch diffs without weakening validation", () => {
  const plan = buildIntelligenceRemediationPlan({
    attentionTaskBreakdown: [{
      taskStatus: "retry_wait",
      actionType: "propose_code_patch",
      diagnosticCode: "generated_diff_validation_failed",
      failureCode: "http_input_rejected",
      validationReason: "contains_non_addition",
      additions: 0,
      deletions: 0,
      contexts: 7,
      correctiveRetryAttempted: true,
      count: 1
    }]
  });
  assert.equal(plan.status, "actionable_plan_available");
  const item = plan.items.find(row => row.id === "repair_context_only_patch_generation");
  assert.ok(item);
  assert.equal(item.source, "attention_task_diagnostic");
  assert.equal(item.count, 1);
  assert.equal(item.additions, 0);
  assert.equal(item.deletions, 0);
  assert.equal(item.contexts, 7);
  assert.match(item.rootCause, /only unchanged context lines/);
  assert.match(item.plan, /at least one addition or deletion/);
  assert.equal(item.automaticExecution, false);
  assert.equal(item.requiresReview, true);
});

