/**
 * Deterministic, read-only remediation planner for aggregate INTELLIGENCE diagnostics.
 * Emits safe next-step plans only; it never mutates tasks, retries work, invokes AI,
 * accesses credentials, or reads user/wallet data.
 */
const FAILURE_CATEGORIES = new Set(["acceptance_verification_failed","schema_verification_failed","unsupported_action","invalid_input","immutable_evidence_mismatch","authorization_blocker","http_client_error","other_non_retryable"]);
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
 other_non_retryable:{priority:"high",id:"collect_safe_failure_fingerprints",plan:"Root cause is not yet evidenced. Add a bounded allowlisted failure fingerprint at the executor boundary, then reclassify; do not retry or expose raw result text."}
};
function aggregate(rows,key,allowed){
 const totals=new Map();
 for(const row of (Array.isArray(rows)?rows:[]).slice(0,50)){
  const raw=row&&typeof row==="object"?row[key]:"";
  const value=allowed.has(raw)?raw:"other";
  const n=Number(row?.taskCount??row?.count);
  if(!Number.isFinite(n)||n<=0)continue;
  totals.set(value,(totals.get(value)||0)+Math.min(1000000,Math.floor(n)));
 }
 return totals;
}
const FAILURE_FINGERPRINTS = [
  { id:"http_authorization", pattern:/(?:failureCode\\s*["']?\\s*:\\s*["']http_authorization|HTTP\\s*(?:401|403)\\b)/i, priority:"high", rootCause:"The request was rejected by an authorization boundary", recommendation:"Check the documented service identity and least-privilege permission contract without reading or exposing credential values." },
  { id:"http_input_rejected", pattern:/(?:failureCode\\s*["']?\\s*:\\s*["']http_input_rejected|HTTP\\s*(?:400|422)\\b)/i, priority:"medium", rootCause:"The receiver rejected the request shape or input contract", recommendation:"Compare producer and consumer schemas and add a negative fixture for the rejected shape." },
  { id:"http_route_missing", pattern:/(?:failureCode\\s*["']?\\s*:\\s*["']http_route_missing|HTTP\\s*404\\b)/i, priority:"medium", rootCause:"The requested route or resource was not found", recommendation:"Compare the caller's route and method with the deployed Worker route table and version." },
  { id:"http_conflict", pattern:/failureCode\\s*["']?\\s*:\\s*["']http_conflict_or_stale_claim/i, priority:"medium", rootCause:"The request conflicted with a current claim or resource state", recommendation:"Inspect bounded claim and concurrency preconditions; do not reset attempts or repeat a stale claim." },
  { id:"workers_ai_quota", pattern:/(?:failureCode\\s*["']?\\s*:\\s*["']rate_limited|quota exceeded|daily_ai_budget_unavailable|workers ai.*429|rate limit)/i, priority:"high", rootCause:"Workers AI quota or rate limit blocked inference", recommendation:"Keep deterministic tasks available, respect the quota circuit, and retry AI work only after the configured reset/cooldown." },
  { id:"upstream_unavailable", pattern:/failureCode\\s*["']?\\s*:\\s*["']upstream_unavailable/i, priority:"high", rootCause:"An upstream service was unavailable", recommendation:"Verify service availability and use bounded backoff only for explicitly retryable operations." },
  { id:"timeout", pattern:/failureCode\\s*["']?\\s*:\\s*["']timeout|TimeoutError|timed? out|deadline exceeded|operation timeout/i, priority:"medium", rootCause:"The operation exceeded its allowed execution time", recommendation:"Separate slow external dependencies from local processing and inspect bounded timing metrics before changing limits." },
  { id:"module_resolution", pattern:/failureCode\\s*["']?\\s*:\\s*["']module_resolution|ERR_MODULE_NOT_FOUND|cannot find module|module not found/i, priority:"high", rootCause:"A required module or import could not be resolved", recommendation:"Verify the exact import path, filename casing, and package/module availability in the tested revision." },
  { id:"json_parse", pattern:/failureCode\\s*["']?\\s*:\\s*["']invalid_json|unexpected token|json parse|invalid json|unexpected end of json/i, priority:"medium", rootCause:"A JSON document or serialized payload could not be parsed", recommendation:"Identify the producer boundary and validate the serialized shape before parsing; add a malformed-input test." },
  { id:"executor_precondition", pattern:/failureCode\\s*["']?\\s*:\\s*["']executor_precondition_failed/i, priority:"high", rootCause:"A bounded executor precondition was not satisfied", recommendation:"Compare task assignment, approval state, immutable objective, and action-specific input contract; do not bypass the precondition." },
  { id:"workers_ai_quota", pattern:/(?:quota exceeded|daily_ai_budget_unavailable|workers ai.*429|rate limit)/i, priority:"high", rootCause:"Workers AI quota or rate limit blocked inference", recommendation:"Keep deterministic tasks available, respect the quota circuit, and retry AI work only after the configured reset/cooldown." },
  { id:"workers_ai_unavailable", pattern:/(?:ai_binding_unavailable|workers.?ai.*(?:unavailable|not configured)|inference.*503)/i, priority:"high", rootCause:"Workers AI binding or inference service was unavailable", recommendation:"Verify the non-secret AI binding configuration and service availability; do not repeatedly retry a persistent 503." },
  { id:"http_authorization", pattern:/HTTP\s*(?:401|403)\b|(?:not authorized|forbidden|unauthorized)/i, priority:"high", rootCause:"The request was rejected by an authorization boundary", recommendation:"Check the documented service identity and least-privilege permission contract without reading or exposing credential values." },
  { id:"http_route_missing", pattern:/HTTP\s*404\b|(?:route|endpoint|resource) not found/i, priority:"medium", rootCause:"The requested route or resource was not found", recommendation:"Compare the caller's route and method with the deployed Worker route table and version." },
  { id:"http_input_rejected", pattern:/HTTP\s*(?:400|422)\b|(?:invalid|malformed) (?:json|payload|request)/i, priority:"medium", rootCause:"The receiver rejected the request shape or input contract", recommendation:"Compare producer and consumer schemas and add a negative fixture for the rejected shape." },
  { id:"module_resolution", pattern:/(?:ERR_MODULE_NOT_FOUND|cannot find module|module not found)/i, priority:"high", rootCause:"A required module or import could not be resolved", recommendation:"Verify the exact import path, filename casing, and package/module availability in the tested revision." },
  { id:"json_parse", pattern:/(?:unexpected token|json parse|invalid json|unexpected end of json)/i, priority:"medium", rootCause:"A JSON document or serialized payload could not be parsed", recommendation:"Identify the producer boundary and validate the serialized shape before parsing; add a malformed-input test." },
  { id:"test_assertion", pattern:/(?:AssertionError|assertion failed|test failed|tests?\s+failed)/i, priority:"high", rootCause:"A deterministic test or acceptance assertion failed", recommendation:"Locate the first failing assertion and compare expected behavior with the acceptance contract before changing implementation." },
  { id:"timeout", pattern:/(?:TimeoutError|timed? out|deadline exceeded|operation timeout)/i, priority:"medium", rootCause:"The operation exceeded its allowed execution time", recommendation:"Separate slow external dependencies from local processing and inspect bounded timing metrics before changing limits." },
  { id:"network_transport", pattern:/(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network error|socket hang up)/i, priority:"medium", rootCause:"A network or transport failure interrupted the operation", recommendation:"Check the target service availability and transport status; use bounded backoff only for explicitly retryable operations." },
  { id:"schema_mismatch", pattern:/(?:schema mismatch|schema validation|missing required field|unknown field)/i, priority:"high", rootCause:"The produced data did not satisfy the expected schema", recommendation:"Compare the producer and consumer schema versions and add a fixture for the exact rejected field shape." }
];

export function buildIntelligenceFailureFingerprints(rows=[]) {
  const grouped = new Map();
  for (const row of (Array.isArray(rows) ? rows : []).slice(0,250)) {
    const message = String(row?.result_text || "").slice(0,3000);
    const match = FAILURE_FINGERPRINTS.find(item => item.pattern.test(message));
    const fingerprint = match || {
      id:"unclassified_failure",
      priority:"high",
      rootCause:"Insufficient safe evidence to identify the failure mechanism",
      recommendation:"Capture a bounded allowlisted failure code at the executor boundary; do not infer a cause from unclassified text."
    };
    const actionType = ["repository_quality_check","service_health_report","source_security_audit","inspect_repository","run_repository_tests","propose_code_patch"].includes(row?.action_type) ? row.action_type : "other";
    const key = actionType + "|" + fingerprint.id;
    const prior = grouped.get(key);
    if (prior) prior.count += 1;
    else grouped.set(key, { actionType, id:fingerprint.id, priority:fingerprint.priority, rootCause:fingerprint.rootCause, recommendation:fingerprint.recommendation, count:1, confidence:match ? "high" : "insufficient_evidence" });
  }
  return [...grouped.values()].sort((a,b) => (a.priority === "high" ? 0 : 1) - (b.priority === "high" ? 0 : 1) || b.count-a.count || a.id.localeCompare(b.id)).slice(0,30);
}

export function buildIntelligenceRemediationPlan(input={}){
 const failures=aggregate(input.nonRetryableFailureDiagnostics?.categories,"category",FAILURE_CATEGORIES);
 const blocked=aggregate(input.blockedTaskCauses,"cause",BLOCKED_CAUSES);
 const eligibility=aggregate(input.taskEligibility,"eligibility",ELIGIBILITY);
 const items=[];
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
 const pending=eligibility.get("dependency_pending")||0;
 if(pending>0)items.push({id:"inspect_pending_dependencies",priority:"medium",source:"task_eligibility",category:"dependency_pending",count:pending,plan:"Wait for the prerequisite task to complete and verify its evidence before claiming dependent work.",automaticExecution:false,requiresReview:true});
 const rank={high:0,medium:1,low:2};
 items.sort((a,b)=>rank[a.priority]-rank[b.priority]||b.count-a.count||a.id.localeCompare(b.id));
 return {version:1,mode:"deterministic_read_only_plan",status:items.length?"actionable_plan_available":"no_actionable_blockers",summary:items.length?"Prioritized remediation steps were derived from bounded aggregate diagnostics. No repair was executed.":"No recognized remediation items were present in the supplied aggregate diagnostics.",items:items.slice(0,20),safety:{readOnly:true,taskMutation:false,automaticRetry:false,sourceWrite:false,aiInference:false,secretAccess:false,userDataAccess:false,walletAccess:false,transactionExecution:false}};
}
