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
export function buildIntelligenceRemediationPlan(input={}){
 const failures=aggregate(input.nonRetryableFailureDiagnostics?.categories,"category",FAILURE_CATEGORIES);
 const blocked=aggregate(input.blockedTaskCauses,"cause",BLOCKED_CAUSES);
 const eligibility=aggregate(input.taskEligibility,"eligibility",ELIGIBILITY);
 const items=[];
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
 if(pending>0&&!items.some(x=>x.id==="inspect_dependency_chain"))items.push({id:"inspect_pending_dependencies",priority:"medium",source:"task_eligibility",category:"dependency_pending",count:pending,plan:"Wait for the prerequisite task to complete and verify its evidence before claiming dependent work.",automaticExecution:false,requiresReview:true});
 const rank={high:0,medium:1,low:2};
 items.sort((a,b)=>rank[a.priority]-rank[b.priority]||b.count-a.count||a.id.localeCompare(b.id));
 return {version:1,mode:"deterministic_read_only_plan",status:items.length?"actionable_plan_available":"no_actionable_blockers",summary:items.length?"Prioritized remediation steps were derived from bounded aggregate diagnostics. No repair was executed.":"No recognized remediation items were present in the supplied aggregate diagnostics.",items:items.slice(0,20),safety:{readOnly:true,taskMutation:false,automaticRetry:false,sourceWrite:false,aiInference:false,secretAccess:false,userDataAccess:false,walletAccess:false,transactionExecution:false}};
}
