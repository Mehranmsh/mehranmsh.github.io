/**
 * Deterministic, read-only remediation planner for aggregate INTELLIGENCE diagnostics.
 * Emits safe next-step plans only; it never mutates tasks, retries work, invokes AI,
 * accesses credentials, or reads user/wallet data.
 */
import { sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";

const FAILURE_CATEGORIES = new Set(["acceptance_verification_failed","schema_verification_failed","unsupported_action","invalid_input","immutable_evidence_mismatch","authorization_blocker","http_client_error","http_400_bad_request","http_401_unauthorized","http_403_forbidden","http_404_route_missing","http_409_conflict","http_422_unprocessable","http_429_rate_limited","http_5xx_server_error","timeout","network_transport_error","module_resolution_error","other_non_retryable"]);
const FAILURE_CATEGORY_ALIASES = new Map([
 ["http_authorization","authorization_blocker"], ["http_input_rejected","invalid_input"],
 ["http_route_missing","http_404_route_missing"], ["http_conflict_or_stale_claim","http_409_conflict"],
 ["http_conflict_retryable","http_409_conflict"], ["rate_limited","http_429_rate_limited"],
 ["upstream_unavailable","http_5xx_server_error"], ["aborted","timeout"],
 ["network_transport","network_transport_error"], ["module_resolution","module_resolution_error"],
 ["json_parse","schema_verification_failed"], ["invalid_json","schema_verification_failed"],
 ["schema_mismatch","schema_verification_failed"], ["test_assertion","acceptance_verification_failed"],
 ["executor_precondition_failed","invalid_input"], ["patch_request_contract_rejected","invalid_input"],
 ["acceptance_or_schema_verification","acceptance_verification_failed"],
 ["patch_generation_rejected","other_non_retryable"], ["unclassified_executor_error","other_non_retryable"],
 ["executor_unknown_error","other_non_retryable"]
]);
const BLOCKED_CAUSES = new Set(["claim_expired_max_attempts","dependency_terminal","execution_blocked","dependency_missing","dependency_cross_package","attempt_limit_reached","unsupported_action","action_not_in_package_scope","approval_required","claim_expired_retry","transient_execution_error","retry_limit_reached","no_error_code","other"]);
const ELIGIBILITY = new Set(["dependency_pending","dependency_terminal","approval_required","not_assigned_to_runner","unsupported_action","attempt_limit_reached","retry_not_due","action_not_in_package_scope","dependency_missing","dependency_cross_package","eligible"]);
const definitions = {
 acceptance_verification_failed:{priority:"high",id:"verify_acceptance_contract",plan:"Reconcile the task objective and acceptance criteria against recorded evidence; add a deterministic regression test before proposing a change."},
 schema_verification_failed:{priority:"high",id:"align_schema_contract",plan:"Compare producer and consumer schemas, identify the first mismatched field, and add a fixture covering the rejected shape."},
 unsupported_action:{priority:"high",id:"reconcile_action_allowlists",plan:"Compare the requested action with the capability registry, package scope, and runner allowlist; do not widen permissions automatically."},
 invalid_input:{priority:"medium",id:"validate_input_contract",plan:"Validate the bounded input contract and add a negative test for the rejected payload shape."},
 immutable_evidence_mismatch:{priority:"high",id:"refresh_immutable_evidence",plan:"Re-read the exact immutable base revision and compare evidence hashes; discard stale evidence rather than rewriting history."},
 authorization_blocker:{priority:"high",id:"verify_service_authorization",plan:"Verify the documented service identity and permission boundary; never inspect or print credential values and do not bypass authorization."},
 http_client_error:{priority:"medium",id:"inspect_http_contract",plan:"Inspect the bounded HTTP status and route contract, then verify endpoint path, method, and service identity without exposing response bodies."},
 http_400_bad_request:{priority:"medium",id:"inspect_http_400_contract",plan:"Inspect the rejected request shape and required fields at the producer/consumer boundary; add a safe negative fixture."},
 http_401_unauthorized:{priority:"high",id:"inspect_http_401_identity",plan:"Verify the documented service identity and authorization contract without reading, printing, or changing credentials."},
 http_403_forbidden:{priority:"high",id:"inspect_http_403_permission",plan:"Verify the least-privilege permission boundary and owner authorization; never bypass or broaden access automatically."},
 http_404_route_missing:{priority:"medium",id:"inspect_http_404_route",plan:"Compare the exact route template and HTTP method with the deployed Worker route table and version."},
 http_409_conflict:{priority:"medium",id:"inspect_http_409_precondition",plan:"Inspect claim, lease, and idempotency preconditions; do not reset claims or retry stale mutations."},
 http_422_unprocessable:{priority:"medium",id:"inspect_http_422_schema",plan:"Compare validated input fields and action-specific schema versions; add a fixture for the rejected shape."},
 http_429_rate_limited:{priority:"high",id:"respect_http_429_budget",plan:"Respect the rate-limit or quota response, preserve deterministic work, and avoid repeated inference or retries during cooldown."},
 http_5xx_server_error:{priority:"high",id:"inspect_http_5xx_upstream",plan:"Identify the failing upstream boundary from safe status and timing evidence; use bounded retry only when explicitly retryable."},
 timeout:{priority:"medium",id:"inspect_timeout_boundary",plan:"Compare the request deadline, abort source, and bounded execution window; retry only when the operation is transient and idempotent."},
 network_transport_error:{priority:"high",id:"inspect_network_transport",plan:"Use the allowlisted transport code and timing evidence to identify the failing service boundary; do not retry permanent DNS or configuration errors."},
 module_resolution_error:{priority:"high",id:"verify_module_resolution",plan:"Verify the exact import path and pinned runtime dependency; do not widen repository or network permissions."},
 other_non_retryable:{priority:"high",id:"collect_safe_failure_fingerprints",plan:"Root cause is not yet evidenced. Add a bounded allowlisted failure fingerprint at the executor boundary, then reclassify; do not retry or expose raw result text."}
};
function aggregate(rows,key,allowed){
 const totals=new Map();
 for(const row of (Array.isArray(rows)?rows:[]).slice(0,50)){
  const raw=row&&typeof row==="object"?row[key]:"";
  const canonical=allowed.has(raw)?raw:FAILURE_CATEGORY_ALIASES.get(raw);
  const value=allowed.has(canonical)?canonical:"other";
  const n=Number(row?.taskCount??row?.count);
  if(!Number.isFinite(n)||n<=0)continue;
  totals.set(value,(totals.get(value)||0)+Math.min(1000000,Math.floor(n)));
 }
 return totals;
}
const FAILURE_FINGERPRINTS = [
  { id:"http_authorization", pattern:/failureCode\s*["']?\s*:\s*["']http_authorization/i, priority:"high", rootCause:"The request was rejected by an authorization boundary", recommendation:"Check the documented service identity and least-privilege permission contract without reading or exposing credential values." },
  { id:"http_input_rejected", pattern:/failureCode\s*["']?\s*:\s*["']http_input_rejected/i, priority:"medium", rootCause:"The receiver rejected the request shape or input contract", recommendation:"Compare producer and consumer schemas and add a negative fixture for the rejected shape." },
  { id:"http_route_missing", pattern:/failureCode\s*["']?\s*:\s*["']http_route_missing/i, priority:"medium", rootCause:"The requested route or resource was not found", recommendation:"Compare the caller's route and method with the deployed Worker route table and version." },
  { id:"http_conflict", pattern:/failureCode\s*["']?\s*:\s*["']http_conflict_(?:retryable|or_stale_claim)/i, priority:"medium", rootCause:"The request conflicted with a current claim or resource state", recommendation:"Inspect bounded claim and concurrency preconditions; do not reset attempts or repeat a stale claim." },
  { id:"workers_ai_quota", pattern:/(?:failureCode\s*["']?\s*:\s*["']rate_limited|quota exceeded|daily_ai_budget_unavailable|workers ai.*429|rate limit)/i, priority:"high", rootCause:"Workers AI quota or rate limit blocked inference", recommendation:"Keep deterministic tasks available, respect the quota circuit, and retry AI work only after the configured reset/cooldown." },
  { id:"upstream_unavailable", pattern:/failureCode\s*["']?\s*:\s*["']upstream_unavailable/i, priority:"high", rootCause:"An upstream service was unavailable", recommendation:"Verify service availability and use bounded backoff only for explicitly retryable operations." },
  { id:"timeout", pattern:/failureCode\s*["']?\s*:\s*["']timeout|TimeoutError|timed? out|deadline exceeded|operation timeout/i, priority:"medium", rootCause:"The operation exceeded its allowed execution time", recommendation:"Separate slow external dependencies from local processing and inspect bounded timing metrics before changing limits." },
  { id:"module_resolution", pattern:/failureCode\s*["']?\s*:\s*["']module_resolution|ERR_MODULE_NOT_FOUND|cannot find module|module not found/i, priority:"high", rootCause:"A required module or import could not be resolved", recommendation:"Verify the exact import path, filename casing, and package/module availability in the tested revision." },
  { id:"json_parse", pattern:/failureCode\s*["']?\s*:\s*["']invalid_json|unexpected token|json parse|invalid json|unexpected end of json/i, priority:"medium", rootCause:"A JSON document or serialized payload could not be parsed", recommendation:"Identify the producer boundary and validate the serialized shape before parsing; add a malformed-input test." },
  { id:"executor_precondition", pattern:/failureCode\s*["']?\s*:\s*["']executor_precondition_failed/i, priority:"high", rootCause:"A bounded executor precondition was not satisfied", recommendation:"Compare task assignment, approval state, immutable objective, and action-specific input contract; do not bypass the precondition." },
  { id:"workers_ai_quota", pattern:/(?:quota exceeded|daily_ai_budget_unavailable|workers ai.*429|rate limit)/i, priority:"high", rootCause:"Workers AI quota or rate limit blocked inference", recommendation:"Keep deterministic tasks available, respect the quota circuit, and retry AI work only after the configured reset/cooldown." },
  { id:"workers_ai_unavailable", pattern:/(?:ai_binding_unavailable|workers.?ai.*(?:unavailable|not configured)|inference.*503)/i, priority:"high", rootCause:"Workers AI binding or inference service was unavailable", recommendation:"Verify the non-secret AI binding configuration and service availability; do not repeatedly retry a persistent 503." },
  { id:"http_authorization", pattern:/(?:not authorized|forbidden|unauthorized)/i, priority:"high", rootCause:"The request was rejected by an authorization boundary", recommendation:"Check the documented service identity and least-privilege permission contract without reading or exposing credential values." },
  { id:"http_route_missing", pattern:/(?:route|endpoint|resource) not found/i, priority:"medium", rootCause:"The requested route or resource was not found", recommendation:"Compare the caller's route and method with the deployed Worker route table and version." },
  { id:"http_input_rejected", pattern:/(?:invalid|malformed) (?:json|payload|request)/i, priority:"medium", rootCause:"The receiver rejected the request shape or input contract", recommendation:"Compare producer and consumer schemas and add a negative fixture for the rejected shape." },
  { id:"module_resolution", pattern:/(?:ERR_MODULE_NOT_FOUND|cannot find module|module not found)/i, priority:"high", rootCause:"A required module or import could not be resolved", recommendation:"Verify the exact import path, filename casing, and package/module availability in the tested revision." },
  { id:"json_parse", pattern:/(?:unexpected token|json parse|invalid json|unexpected end of json)/i, priority:"medium", rootCause:"A JSON document or serialized payload could not be parsed", recommendation:"Identify the producer boundary and validate the serialized shape before parsing; add a malformed-input test." },
  { id:"test_assertion", pattern:/(?:AssertionError|assertion failed|test failed|tests?\s+failed)/i, priority:"high", rootCause:"A deterministic test or acceptance assertion failed", recommendation:"Locate the first failing assertion and compare expected behavior with the acceptance contract before changing implementation." },
  { id:"timeout", pattern:/(?:TimeoutError|timed? out|deadline exceeded|operation timeout)/i, priority:"medium", rootCause:"The operation exceeded its allowed execution time", recommendation:"Separate slow external dependencies from local processing and inspect bounded timing metrics before changing limits." },
  { id:"network_transport", pattern:/(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network error|socket hang up)/i, priority:"medium", rootCause:"A network or transport failure interrupted the operation", recommendation:"Check the target service availability and transport status; use bounded backoff only for explicitly retryable operations." },
  { id:"schema_mismatch", pattern:/(?:schema mismatch|schema validation|missing required field|unknown field)/i, priority:"high", rootCause:"The produced data did not satisfy the expected schema", recommendation:"Compare the producer and consumer schema versions and add a fixture for the exact rejected field shape." },
  { id:"http_400_bad_request", pattern:/failureCode["']?\s*:\s*["']http_400_bad_request/i, priority:"medium", rootCause:"The executor received a rejected HTTP request", recommendation:"Compare the request fields and endpoint contract; add a negative fixture." },
  { id:"http_401_unauthorized", pattern:/failureCode["']?\s*:\s*["']http_401_unauthorized/i, priority:"high", rootCause:"The executor request was not authenticated", recommendation:"Verify service identity configuration without reading or exposing credential values." },
  { id:"http_403_forbidden", pattern:/failureCode["']?\s*:\s*["']http_403_forbidden/i, priority:"high", rootCause:"The executor request crossed a denied permission boundary", recommendation:"Verify least-privilege authorization; never bypass the boundary." },
  { id:"http_404_route_missing", pattern:/failureCode["']?\s*:\s*["']http_404_route_missing/i, priority:"medium", rootCause:"The executor called a missing route", recommendation:"Compare the route template and method with the deployed route table." },
  { id:"http_409_conflict", pattern:/failureCode["']?\s*:\s*["']http_409_conflict/i, priority:"medium", rootCause:"The executor encountered a stale claim or conflicting state", recommendation:"Inspect bounded lease and idempotency preconditions; do not reset claims." },
  { id:"http_422_unprocessable", pattern:/failureCode["']?\s*:\s*["']http_422_unprocessable/i, priority:"medium", rootCause:"The executor request failed schema validation", recommendation:"Compare action-specific input schema and rejected fields." },
  { id:"http_429_rate_limited", pattern:/failureCode["']?\s*:\s*["']http_429_rate_limited/i, priority:"high", rootCause:"The executor hit a rate or quota limit", recommendation:"Respect cooldown and preserve deterministic work." },
  { id:"http_5xx_server_error", pattern:/failureCode["']?\s*:\s*["']http_5xx_server_error/i, priority:"high", rootCause:"The executor encountered an upstream server failure", recommendation:"Identify the failing upstream boundary from status and timing evidence." },
  { id:"executor_unknown_error", pattern:/failureCode["']?\s*:\s*["']executor_unknown_error/i, priority:"high", rootCause:"The executor failed without a recognized safe signature", recommendation:"Collect a narrowly scoped allowlisted diagnostic at the exact failing operation; never expose raw error text." }
];

function classifyFailureStage(message) {
  const explicit = /\bstage\s*=\s*([a-z0-9_]{1,48})/i.exec(message)?.[1]?.toLowerCase();
  const allowed = new Set(["task_claim","load_claimed_task","record_claim_event","execute_task","execute","checkpoint","verify_report","commit_task_result","record_task_failure","refresh_package_snapshot","finalize_run","safe_report_execution","agent_api","agent_api_request","patch_generation","patch_validation","patch_request_validation","generated_diff_validation","workers_ai_inference","model_response_extraction","budget_reservation","analysis_validation","input_validation","repository_inspection","repository_tests","source_security_audit","repository_quality_check","service_health_report","patch_proposal_execution","repository_tests_input","repository_tests_ancestry","repository_tests_worktree","repository_tests_container","repository_tests_result_parse","patch_proposal_input","patch_proposal_base_lookup","patch_proposal_generation","patch_proposal_result_validation","service_health_validation","repository_quality_metadata_fetch","repository_quality_commit_fetch","repository_inspection_input","repository_inspection_commit_lookup","repository_inspection_source_fetch","repository_inspection_source_decode","repository_inspection_output_validation","source_security_audit_source_fetch","source_security_audit_document_fetch","source_security_audit_analysis"]);
  if (explicit && allowed.has(explicit)) return explicit;
  const safeDiagnosticText = /Safe diagnostic:\s*(\{[^\r\n]{1,2800}\})/i.exec(message)?.[1];
  if (safeDiagnosticText) {
    try {
      const diagnostic = JSON.parse(safeDiagnosticText);
      if (typeof diagnostic.stage === "string" && allowed.has(diagnostic.stage)) return diagnostic.stage;
      if (typeof diagnostic.phase === "string" && allowed.has(diagnostic.phase)) return diagnostic.phase;
    } catch {}
  }
  if (/Acceptance verification failed/i.test(message)) return "verify_report";
  if (/Safe report execution failed/i.test(message)) return "safe_report_execution";
  if (/Agent API HTTP/i.test(message)) return "agent_api_request";
  if (/patch.*(?:generation|validation)|generated diff/i.test(message)) return "patch_generation";
  if (/schema|invalid (?:json|payload|task|report)/i.test(message)) return "input_validation";
  return "unknown_stage";
}
function classifyFailureFingerprint(message) {
  let status = Number(/\bHTTP\s*(\d{3})\b/i.exec(message)?.[1] || 0) || null;
  let operation = null;
  let requestMetadata = { phase:null, apiOperation:null, httpMethod:null, requestAttempt:null, apiElapsedMs:null };
  let providerAttempts = [];
  const safeDiagnosticText = /Safe diagnostic:\s*(\{[^\r\n]{1,2800}\})/i.exec(message)?.[1];
  if (safeDiagnosticText) {
    try {
      const diagnostic = JSON.parse(safeDiagnosticText);
      providerAttempts = sanitizeIntelligenceProviderAttempts(diagnostic?.providerAttempts);
      if (Number.isInteger(diagnostic?.httpStatus) && diagnostic.httpStatus >= 100 && diagnostic.httpStatus <= 599) status = diagnostic.httpStatus;
      const allowedErrorNames = new Set(["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"]);
      const allowedTransportCodes = new Set(["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"]);
      const errorName = allowedErrorNames.has(diagnostic?.errorName) ? diagnostic.errorName : null;
      const transportCode = allowedTransportCodes.has(diagnostic?.transportCode) ? diagnostic.transportCode : null;
      const allowedOperations = new Set(["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"]);
      operation = allowedOperations.has(diagnostic?.operation) ? diagnostic.operation : null;
      const allowedApiOperations = new Set(["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"]);
      const apiOperation = allowedApiOperations.has(diagnostic?.apiOperation) ? diagnostic.apiOperation : null;
      const allowedMethods = new Set(["GET","POST","PUT","PATCH","DELETE","OTHER"]);
      const httpMethod = allowedMethods.has(diagnostic?.httpMethod) ? diagnostic.httpMethod : null;
      const allowedPhases = new Set(["task_claim","load_claimed_task","record_claim_event","execute","checkpoint","verify_report","commit_task_result","record_task_failure","refresh_package_snapshot","finalize_run"]);
      const phase = allowedPhases.has(diagnostic?.phase) ? diagnostic.phase : null;
      const requestAttempt = Number.isInteger(diagnostic?.requestAttempt) && diagnostic.requestAttempt >= 1 && diagnostic.requestAttempt <= 3 ? diagnostic.requestAttempt : null;
      const apiElapsedMs = Number.isInteger(diagnostic?.apiElapsedMs) && diagnostic.apiElapsedMs >= 0 ? Math.min(diagnostic.apiElapsedMs, 600000) : null;
      requestMetadata = { phase, apiOperation, httpMethod, requestAttempt, apiElapsedMs };
      const allowedDiagnosticCodes = new Set([
        "request_contract_invalid","ai_unavailable","budget_guard_unavailable","invalid_base_sha",
        "stale_base_sha","main_commit_lookup_failed","source_fetch_failed","source_size_invalid",
        "model_request_failed","ai_budget_guard_failed","ai_budget_exhausted","model_returned_error",
        "model_output_invalid","model_output_not_json","model_output_schema_invalid",
        "model_diff_encoding_invalid","artifact_creation_failed","generation_failed","input_budget_exceeded",
        "generated_diff_validation_failed","invalid_analysis_structure","invalid_finding_shape",
        "invalid_severity","field_limit_exceeded","invalid_evidence_array","invalid_evidence_shape",
        "unknown_evidence_path","quote_mismatch","invalid_regression_tests"
      ]);
      const code = allowedDiagnosticCodes.has(diagnostic?.diagnosticCode)
        ? diagnostic.diagnosticCode
        : allowedDiagnosticCodes.has(diagnostic?.code) ? diagnostic.code : null;
      const codeFingerprints = {
        request_contract_invalid: {id:"patch_request_contract_rejected",priority:"high",rootCause:"The patch-generation request failed its explicit input contract",recommendation:"Compare the exact request fields, objective length, immutable base SHA, target path, and request ID against the Worker route schema."},
        input_budget_exceeded: {id:"patch_input_budget_exceeded",priority:"high",rootCause:"The patch-generation prompt exceeded the configured character budget before model inference",recommendation:"Reduce the bounded source context or split the proposal into smaller independent targets; preserve the input limit and do not retry the same oversized prompt."},
        ai_budget_exhausted: {id:"workers_ai_quota",priority:"high",rootCause:"Workers AI budget or quota prevented patch generation",recommendation:"Preserve deterministic work and wait for the configured quota reset; do not repeat inference during cooldown."},
        ai_budget_guard_failed: {id:"ai_budget_guard_unavailable",priority:"high",rootCause:"The AI budget guard could not authorize a safe inference attempt",recommendation:"Inspect the budget-guard availability path without changing limits or bypassing quota protection."},
        budget_guard_unavailable: {id:"ai_budget_guard_unavailable",priority:"high",rootCause:"The AI budget guard was unavailable",recommendation:"Inspect the budget-guard service boundary without bypassing quota protection."},
        ai_unavailable: {id:"workers_ai_unavailable",priority:"high",rootCause:"Workers AI inference was unavailable",recommendation:"Verify the non-secret AI service binding and availability; avoid repeated calls while unavailable."},
        model_request_failed: {id:"model_request_failed",priority:"high",rootCause:"The model request failed after reaching the inference boundary",recommendation:"Inspect bounded provider status and timing evidence; do not expose provider response text."},
        model_output_invalid: {id:"model_output_invalid",priority:"high",rootCause:"The model response did not satisfy the required output contract",recommendation:"Compare the bounded response shape with the expected patch schema and add a regression fixture."},
        model_output_not_json: {id:"model_output_invalid",priority:"high",rootCause:"The model response was not valid JSON",recommendation:"Validate the response extraction boundary and add a malformed-output fixture."},
        model_output_schema_invalid: {id:"model_output_invalid",priority:"high",rootCause:"The model response did not match the required schema",recommendation:"Identify the first missing or invalid allowlisted field and add a schema regression fixture."},
        model_diff_encoding_invalid: {id:"model_diff_encoding_invalid",priority:"high",rootCause:"The generated patch diff failed encoding validation",recommendation:"Inspect the bounded diff encoding and newline contract before another generation attempt."},
        generated_diff_validation_failed: {id:"generated_diff_validation_failed",priority:"high",rootCause:"The generated single-file diff failed structural validation",recommendation:"Use the allowlisted diff-shape reason to correct the hunk or path contract; never relax patch limits."},
        source_fetch_failed: {id:"patch_source_fetch_failed",priority:"high",rootCause:"The patch generator could not retrieve the immutable source file",recommendation:"Verify the source path and immutable base revision against the repository read boundary."},
        source_size_invalid: {id:"patch_source_size_invalid",priority:"medium",rootCause:"The source file exceeded or violated the bounded patch-generation size contract",recommendation:"Keep the one-file size limit and choose a smaller eligible source target."},
        invalid_base_sha: {id:"invalid_patch_base_sha",priority:"high",rootCause:"The patch request did not contain a valid immutable base commit",recommendation:"Re-read the exact main commit SHA and verify it before generating a patch."},
        stale_base_sha: {id:"stale_patch_base_sha",priority:"high",rootCause:"The patch request used a stale base commit",recommendation:"Discard stale evidence and re-plan against the current immutable main revision."},
        main_commit_lookup_failed: {id:"main_commit_lookup_failed",priority:"high",rootCause:"The generator could not resolve the current main commit",recommendation:"Inspect the repository metadata lookup boundary and its bounded HTTP status."},
        artifact_creation_failed: {id:"patch_artifact_storage_failed",priority:"high",rootCause:"The generated patch artifact could not be durably stored or finalized",recommendation:"Inspect private artifact storage and metadata finalization as separate bounded stages; do not expose private artifact contents."},
        model_returned_error: {id:"model_returned_error",priority:"high",rootCause:"The model returned an explicit error instead of a patch",recommendation:"Inspect the bounded model result classification and provider availability without logging raw response content."},
        generation_failed: {id:"patch_generation_failed",priority:"high",rootCause:"Patch generation failed without a more specific allowlisted classification",recommendation:"Inspect the generation stage and add a narrower safe diagnostic at the failing boundary."},
        invalid_analysis_structure: {id:"analysis_output_invalid",priority:"high",rootCause:"The repository analysis output did not match its required structure",recommendation:"Compare the analysis response against the bounded schema and add a negative fixture."},
        invalid_finding_shape: {id:"analysis_finding_shape_invalid",priority:"high",rootCause:"A repository-analysis finding did not match the required bounded shape",recommendation:"Validate the finding's allowlisted fields and add a fixture for the rejected shape without retaining raw model output."},
        invalid_severity: {id:"analysis_severity_invalid",priority:"medium",rootCause:"A repository-analysis finding used a severity outside the supported enum",recommendation:"Constrain severity to the documented enum at the analysis boundary and test an unsupported value."},
        field_limit_exceeded: {id:"analysis_field_limit_exceeded",priority:"medium",rootCause:"A repository-analysis field exceeded its configured size limit",recommendation:"Keep the existing size ceiling and bound or truncate the producer field before schema validation."},
        invalid_evidence_array: {id:"analysis_evidence_invalid",priority:"high",rootCause:"Repository-analysis evidence was not supplied as a valid bounded array",recommendation:"Validate evidence as an array with the existing item-count limit and add malformed-array fixtures."},
        invalid_evidence_shape: {id:"analysis_evidence_invalid",priority:"high",rootCause:"A repository-analysis evidence item did not match its required shape",recommendation:"Validate each evidence item's allowlisted fields and types; add a negative fixture for the rejected shape."},
        unknown_evidence_path: {id:"analysis_evidence_path_unknown",priority:"high",rootCause:"Repository-analysis evidence referenced a path outside the known evidence inventory",recommendation:"Resolve evidence only against the existing allowlisted inventory; do not broaden file access automatically."},
        quote_mismatch: {id:"analysis_evidence_quote_mismatch",priority:"high",rootCause:"A quoted evidence excerpt did not match the referenced source",recommendation:"Re-fetch the immutable source excerpt and require an exact bounded quote match before accepting the finding."},
        invalid_regression_tests: {id:"analysis_regression_tests_invalid",priority:"high",rootCause:"The proposed regression-test list failed its required validation contract",recommendation:"Require bounded, syntactically valid regression-test descriptors and add malformed-list fixtures."}
      };
      if (code && codeFingerprints[code]) {
        return {...codeFingerprints[code],errorName,transportCode,httpStatus:status,operation,...requestMetadata,...(providerAttempts.length ? { providerAttempts } : {})};
      }
      if (diagnostic?.failureCode === "unclassified_executor_error") {
        return { id:"unclassified_executor_error", priority:"high",
          rootCause:"The executor failed but emitted only a generic safe failure code; the exact cause remains unproven",
          recommendation:"Use the recorded action, stage, phase, HTTP status, API route, method, attempt count, elapsed time, allowlisted error name, transport code, and diagnostic code to inspect the matching boundary; add only a bounded allowlisted classification, never raw error text.",
          errorName, transportCode, httpStatus:status, operation, ...requestMetadata, ...(providerAttempts.length ? { providerAttempts } : {}) };
      }
    } catch {}
  }
  const structuredCode = /failureCode\s*["']?\s*:\s*["']([a-z0-9_]+)["']/i.exec(message)?.[1];
  if (structuredCode) {
    const exact = FAILURE_FINGERPRINTS.find(item => item.id === structuredCode);
    if (exact) return { ...exact, httpStatus: status, operation, ...requestMetadata, ...(providerAttempts.length ? { providerAttempts } : {}) };
  }
  const match = FAILURE_FINGERPRINTS.find(item => item.pattern.test(message));
  if (match) return { ...match, httpStatus:status, operation, ...requestMetadata, ...(providerAttempts.length ? { providerAttempts } : {}) };
  const ids = {400:"http_400_bad_request",401:"http_401_unauthorized",403:"http_403_forbidden",404:"http_404_route_missing",409:"http_409_conflict",422:"http_422_unprocessable",429:"http_429_rate_limited"};
  if (status && ids[status]) return {id:ids[status],priority:[401,403].includes(status)?"high":"medium",rootCause:"The HTTP request was rejected with a specific client status",recommendation:"Inspect the bounded route, request, or authorization contract without exposing response bodies or credentials.",httpStatus:status,operation,...requestMetadata,...(providerAttempts.length ? { providerAttempts } : {})};
  if (status && status>=500) return {id:"http_5xx_server_error",priority:"high",rootCause:"The HTTP request failed at an upstream or server boundary",recommendation:"Identify the failing upstream boundary from safe status and timing evidence; use bounded retry only when explicitly retryable.",httpStatus:status,operation,...requestMetadata,...(providerAttempts.length ? { providerAttempts } : {})};
  return {id:"unclassified_failure",priority:"high",rootCause:"Insufficient safe evidence to identify the failure mechanism",recommendation:"Capture a bounded allowlisted failure code at the executor boundary; do not infer a cause from unclassified text.",httpStatus:status,operation,...requestMetadata};
}
export function buildIntelligenceFailureFingerprints(rows=[]) {
  const grouped = new Map();
  for (const row of (Array.isArray(rows) ? rows : []).slice(0,250)) {
    const message = String(row?.result_text || "").slice(0,3000);
    const fingerprint = classifyFailureFingerprint(message);
    const actionType = ["repository_quality_check","service_health_report","source_security_audit","inspect_repository","run_repository_tests","propose_code_patch"].includes(row?.action_type) ? row.action_type : "other";
    const parsedFailureStage = classifyFailureStage(message);
    // Older task results may predate structured stage diagnostics. Preserve the
    // known action boundary without guessing a deeper stage or root cause.
    const actionStageFallback = {
      inspect_repository: "repository_inspection",
      run_repository_tests: "repository_tests",
      source_security_audit: "source_security_audit",
      repository_quality_check: "repository_quality_check",
      service_health_report: "service_health_report",
      propose_code_patch: "patch_proposal_execution"
    };
    // Generic Agent API stages are meaningful request-boundary evidence.
    // Fall back only when no safe stage was recorded at all.
    const failureStage = parsedFailureStage === "unknown_stage"
      ? (actionStageFallback[actionType] || parsedFailureStage)
      : parsedFailureStage;
    const operation = fingerprint.operation || null;
    const phase = fingerprint.phase || null;
    const apiOperation = fingerprint.apiOperation || null;
    const httpMethod = fingerprint.httpMethod || null;
    const key = actionType + "|" + fingerprint.id + "|" + failureStage + "|" + (phase || "") + "|" + (operation || "") + "|" + (apiOperation || "") + "|" + (httpMethod || "") + "|" + (fingerprint.requestAttempt || "") + "|" + JSON.stringify(fingerprint.providerAttempts || []);
    const prior = grouped.get(key);
    if (prior) prior.count += 1;
    else grouped.set(key, { actionType, id:fingerprint.id, priority:fingerprint.priority, rootCause:fingerprint.rootCause, recommendation:fingerprint.recommendation, failureStage, phase, operation, apiOperation, httpMethod, requestAttempt:fingerprint.requestAttempt || null, apiElapsedMs:fingerprint.apiElapsedMs ?? null, errorName:fingerprint.errorName || null, transportCode:fingerprint.transportCode || null, httpStatus:fingerprint.httpStatus, ...(fingerprint.providerAttempts?.length ? { providerAttempts:fingerprint.providerAttempts } : {}), count:1, confidence:["unclassified_failure","unclassified_executor_error"].includes(fingerprint.id) ? "insufficient_evidence" : "high" });
  }
  return [...grouped.values()].sort((a,b) => (a.priority === "high" ? 0 : 1) - (b.priority === "high" ? 0 : 1) || b.count-a.count || a.id.localeCompare(b.id)).slice(0,30);
}

export function buildIntelligenceRemediationPlan(input={}){
 const failures=aggregate(input.nonRetryableFailureDiagnostics?.categories,"category",FAILURE_CATEGORIES);
 const blocked=aggregate(input.blockedTaskCauses,"cause",BLOCKED_CAUSES);
 const eligibility=aggregate(input.taskEligibility,"eligibility",ELIGIBILITY);
 const items=[];
 const requestFailureGroups = new Map();
 for (const row of (Array.isArray(input.requestFailures) ? input.requestFailures : []).slice(0,30)) {
  const status = Number.isInteger(row?.httpStatus) && row.httpStatus >= 100 && row.httpStatus <= 599 ? row.httpStatus : null;
  const transportCode = ["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"].includes(row?.transportCode) ? row.transportCode : null;
  if (!(status >= 500 && status <= 599) && !transportCode) continue;
  const apiOperation = ["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"].includes(row?.apiOperation) ? row.apiOperation : "unknown_operation";
  const httpMethod = ["GET","POST","PUT","PATCH","DELETE","OTHER"].includes(row?.httpMethod) ? row.httpMethod : "OTHER";
  const stage = typeof row?.stage === "string" && /^[a-z0-9_]{1,48}$/.test(row.stage) ? row.stage : "unknown_stage";
  const requestAttempt = Number.isInteger(row?.requestAttempt) && row.requestAttempt >= 1 && row.requestAttempt <= 3 ? row.requestAttempt : null;
  const apiElapsedMs = Number.isInteger(row?.apiElapsedMs) && row.apiElapsedMs >= 0 ? Math.min(row.apiElapsedMs,600000) : null;
  const errorName = ["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"].includes(row?.errorName) ? row.errorName : null;
  const key = [status || "network",transportCode || "",apiOperation,httpMethod,stage,requestAttempt || ""].join("|");
  const prior = requestFailureGroups.get(key);
  if (prior) {
   prior.count += 1;
   if (apiElapsedMs !== null) prior.maxElapsedMs = Math.max(prior.maxElapsedMs ?? 0,apiElapsedMs);
  } else {
   requestFailureGroups.set(key,{status,transportCode,apiOperation,httpMethod,stage,requestAttempt,errorName,maxElapsedMs:apiElapsedMs,count:1});
  }
 }
 for (const row of requestFailureGroups.values()) {
  const statusLabel = row.status ? "http_" + row.status : "network_" + row.transportCode.toLowerCase();
  items.push({
   id:"request_boundary_" + statusLabel + "_" + row.apiOperation + "_" + row.stage,
   priority:"high",
   source:"request_failure_trace",
   count:Math.min(30,row.count),
   httpStatus:row.status,
   transportCode:row.transportCode,
   apiOperation:row.apiOperation,
   httpMethod:row.httpMethod,
   failureStage:row.stage,
   requestAttempt:row.requestAttempt,
   maxElapsedMs:row.maxElapsedMs,
   errorName:row.errorName,
   rootCause:row.status
    ? "The runner recorded HTTP " + row.status + " at the " + row.apiOperation + " request boundary; the exact upstream component is not proven by this status alone."
    : "The runner recorded a network transport failure (" + row.transportCode + ") at the " + row.apiOperation + " request boundary.",
   plan:"Trace the request using the recorded API operation, HTTP method, executor stage, attempt number, and elapsed time. Inspect the corresponding Worker route and upstream dependency logs; do not infer a provider outage or increase retries without correlated evidence.",
   automaticExecution:false,
   requiresReview:true
  });
 }
 for (const row of (Array.isArray(input.attentionTaskBreakdown) ? input.attentionTaskBreakdown : []).slice(0,20)) {
  const count = Number(row?.count ?? row?.taskCount);
  if (!Number.isSafeInteger(count) || count <= 0) continue;
  const actionType = ["repository_quality_check","service_health_report","source_security_audit","inspect_repository","run_repository_tests","propose_code_patch"].includes(row?.actionType)
    ? row.actionType : "other";
  const diagnosticCode = ["generated_diff_validation_failed","model_output_invalid","model_output_schema_invalid","model_diff_encoding_invalid","patch_request_contract_rejected"].includes(row?.diagnosticCode)
    ? row.diagnosticCode : "";
  const validationReason = ["eligible_for_header_repair","path_mismatch","missing_hunk_or_payload","extra_file_header","contains_non_addition"].includes(row?.validationReason)
    ? row.validationReason : "";
  if (diagnosticCode === "generated_diff_validation_failed" && actionType === "propose_code_patch") {
   const additions = Number.isSafeInteger(row?.additions) && row.additions >= 0 ? Math.min(200,row.additions) : null;
   const deletions = Number.isSafeInteger(row?.deletions) && row.deletions >= 0 ? Math.min(200,row.deletions) : null;
   const contexts = Number.isSafeInteger(row?.contexts) && row.contexts >= 0 ? Math.min(200,row.contexts) : null;
   const contextOnly = validationReason === "contains_non_addition" && additions === 0 && deletions === 0 && contexts > 0;
   items.push({
    id: contextOnly ? "repair_context_only_patch_generation" : "inspect_generated_diff_validation",
    priority:"high",
    source:"attention_task_diagnostic",
    category:diagnosticCode,
    diagnosticCode,
    actionType,
    count:Math.min(250,count),
    validationReason,
    additions,
    deletions,
    contexts,
    rootCause:contextOnly
      ? "The patch model returned only unchanged context lines; the strict validator correctly rejected a no-op diff."
      : "A generated patch failed the strict unified-diff validation contract.",
    plan:contextOnly
      ? "Inspect the bounded patch proposal objective and corrective retry prompt. Add a focused, evidence-backed failure classification for context-only generated diffs in scripts/intelligence-remediation-planner.mjs. Require a real, allowlisted code change with at least one addition or deletion; preserve strict rejection of no-op diffs and add a regression fixture."
      : "Inspect the exact generated-diff validation reason and add a focused remediation classification and regression fixture. Do not weaken the patch validator or accept an empty diff.",
    automaticExecution:false,
    requiresReview:true
   });
  } else if (diagnosticCode) {
   items.push({
    id:"inspect_" + diagnosticCode,
    priority:"medium",
    source:"attention_task_diagnostic",
    category:diagnosticCode,
    diagnosticCode,
    actionType,
    count:Math.min(250,count),
    validationReason,
    rootCause:"A bounded diagnostic code identifies a rejected patch-generation response.",
    plan:"Inspect the exact allowlisted diagnostic and add a focused producer/consumer contract test before proposing a change.",
    automaticExecution:false,
    requiresReview:true
   });
  }
 }
 for (const fingerprint of (Array.isArray(input.failureFingerprints) ? input.failureFingerprints : []).slice(0,30)) {
  if (!fingerprint || typeof fingerprint.id !== "string" || !Number.isFinite(Number(fingerprint.count)) || Number(fingerprint.count) <= 0) continue;
  items.push({id:"root_cause_" + fingerprint.id,priority:fingerprint.priority === "high" ? "high" : "medium",source:"failure_fingerprint",actionType:fingerprint.actionType,count:Math.min(250,Math.floor(Number(fingerprint.count))),rootCause:fingerprint.rootCause,confidence:fingerprint.confidence,plan:fingerprint.recommendation,automaticExecution:false,requiresReview:true});
 }
 for(const [category,count] of failures){
  if(!count)continue;
  const d=definitions[category]||definitions.other_non_retryable;
  items.push({id:d.id,priority:d.priority,source:"non_retryable_failure",category,count,plan:d.plan,automaticExecution:false,requiresReview:true});
 }
 const blockedDefinitions={
  dependency_terminal:["high","inspect_dependency_chain","Trace the terminal dependency and determine whether the dependent task objective is still valid. Never retry the dependent task while its prerequisite is terminal."],
  dependency_missing:["high","repair_dependency_reference","Verify the dependency reference within the same work package; do not invent or cross-link dependencies."],
  dependency_cross_package:["high","isolate_dependency_scope","Keep dependencies within their original work package and correct the package plan before any execution."],
  claim_expired_max_attempts:["medium","inspect_expired_claim","Inspect lease expiry and attempt-limit policy; do not reset attempt counters automatically."],
  execution_blocked:["medium","inspect_execution_precondition","Identify the failed precondition from bounded executor diagnostics before considering another run."],
  attempt_limit_reached:["medium","review_attempt_budget","Review terminal attempt history and decide whether a new owner-authorized work package is warranted."],
  retry_limit_reached:["medium","review_retry_exhaustion","Review retry classification and evidence; do not restart exhausted work automatically."]
 };
 for(const [cause,count] of blocked){
  const d=blockedDefinitions[cause];if(!d||!count)continue;
  items.push({id:d[1],priority:d[0],source:"blocked_task_cause",category:cause,count,plan:d[2],automaticExecution:false,requiresReview:true});
 }
 for (const row of (Array.isArray(input.objectiveVerification) ? input.objectiveVerification : []).slice(0,10)) {
  const reason = typeof row?.reason === "string" && /^[a-z0-9_]{1,64}$/.test(row.reason)
    ? row.reason
    : "unclassified_objective_verification";
  const rawCount = Number(row?.packages ?? row?.count);
  if (!Number.isSafeInteger(rawCount) || rawCount <= 0) continue;
  const count = Math.min(250, rawCount);
  if (count < 1) continue;
  let criteriaPassed = Number.isInteger(row?.criteriaPassed) && row.criteriaPassed >= 0
    ? Math.min(1000000, row.criteriaPassed) : null;
  let criteriaTotal = Number.isInteger(row?.criteriaTotal) && row.criteriaTotal >= 0
    ? Math.min(1000000, row.criteriaTotal) : null;
  if (criteriaPassed !== null && criteriaTotal !== null && criteriaPassed > criteriaTotal) {
    criteriaPassed = null;
    criteriaTotal = null;
  }
  items.push({
   id:"verify_objective_" + reason,
   priority:"high",
   source:"objective_verification",
   category:reason,
   count,
   criteriaPassed,
   criteriaTotal,
   plan:"Inspect the objective-verification evidence for reason " + reason +
    "; compare the immutable task objective with its acceptance criteria and recorded proof. Add a deterministic regression test for the missing or rejected evidence. Do not mark the package complete or bypass its acceptance gate.",
   automaticExecution:false,
   requiresReview:true
  });
 }
 const pending=eligibility.get("dependency_pending")||0;
 if(pending>0)items.push({id:"inspect_pending_dependencies",priority:"medium",source:"task_eligibility",category:"dependency_pending",count:pending,plan:"Wait for the prerequisite task to complete and verify its evidence before claiming dependent work.",automaticExecution:false,requiresReview:true});
 const rank={high:0,medium:1,low:2};
 items.sort((a,b)=>rank[a.priority]-rank[b.priority]||b.count-a.count||a.id.localeCompare(b.id));
 return {version:1,mode:"deterministic_read_only_plan",status:items.length?"actionable_plan_available":"no_actionable_blockers",summary:items.length?"Prioritized remediation steps were derived from bounded aggregate diagnostics. No repair was executed.":"No recognized remediation items were present in the supplied aggregate diagnostics.",items:items.slice(0,20),safety:{readOnly:true,taskMutation:false,automaticRetry:false,sourceWrite:false,aiInference:false,secretAccess:false,userDataAccess:false,walletAccess:false,transactionExecution:false}};
}