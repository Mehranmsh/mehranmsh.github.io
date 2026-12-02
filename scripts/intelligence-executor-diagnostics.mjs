const STAGES = new Set(["task_claim","validate_claim_mode","recover_expired_max_attempts","recover_expired_retryable_claims","repair_stale_approval_labels","select_candidate","generate_claim_token","claim_candidate","load_claimed_task","record_claim_event","execute_task","verify_report","commit_task_result","record_task_failure","refresh_package_snapshot","finalize_run","safe_report_execution","agent_api_request","patch_request_validation","patch_generation","worker_response_extraction","patch_validation","analysis_validation","input_validation"]);
const ACTIONS = new Set(["repository_quality_check","service_health_report","source_security_audit","inspect_repository","run_repository_tests","propose_code_patch"]);
const RULES = [
  ["repository_inventory_enumeration_failed", /REPOSITORY_INVENTORY_ENUMERATION_FAILED/],
  ["repository_inventory_out_of_bounds", /REPOSITORY_INVENTORY_OUT_OF_BOUNDS|REPOSITORY_MODULE_SUMMARY_OUT_OF_BOUNDS/],
  ["immutable_evidence_mismatch", /REPOSITORY_COMMIT_IDENTITY_UNAVAILABLE/],
  ["repository_inspection_source_unavailable", /REPOSITORY_INSPECTION_SOURCE_UNAVAILABLE/],
  ["repository_control_plane_source_unavailable", /REPOSITORY_CONTROL_PLANE_SOURCE_UNAVAILABLE/],
  ["repository_security_evidence_missing", /REPOSITORY_SECURITY_EVIDENCE_MISSING/],
  ["http_429_rate_limited", /HTTP\s*429\b|rate.?limit|quota exceeded/i],
  ["http_401_unauthorized", /HTTP\s*401\b|unauthorized/i],
  ["http_403_forbidden", /HTTP\s*403\b|forbidden|not authorized/i],
  ["http_404_route_missing", /HTTP\s*404\b|route not found|endpoint not found/i],
  ["http_409_conflict", /HTTP\s*409\b|conflict|already in progress/i],
  ["http_422_unprocessable", /HTTP\s*422\b|schema verification|unprocessable/i],
  ["http_400_bad_request", /HTTP\s*400\b|bad request/i],
  ["http_5xx_server_error", /HTTP\s*5\d\d\b|upstream unavailable|HTTP 503/i],
  ["timeout", /TimeoutError|timed? out|deadline exceeded|operation timeout/i],
  ["network_transport", /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|network error|socket hang up/i],
  ["module_resolution", /ERR_MODULE_NOT_FOUND|cannot find module|module not found/i],
  ["json_parse", /Unexpected token|invalid JSON|JSON parse|unexpected end of JSON/i],
  ["test_assertion", /AssertionError|assertion failed|test failed|tests?\s+failed/i],
  ["schema_mismatch", /schema mismatch|schema validation|missing required field|unknown field/i],
  ["executor_precondition_failed", /precondition|immutable.*(?:mismatch|does not match)|approval required|claim.*expired/i],
  ["unsupported_action", /unsupported action/i],
  ["invalid_input", /invalid (?:json|payload|task|report|checkpoint)|malformed (?:json|payload|request)/i]
];
export function classifyExecutorFailure({ actionType, stage, message } = {}) {
  const source = typeof message === "string" ? message.slice(0, 3000) : "";
  const match = RULES.find(([, pattern]) => pattern.test(source));
  const failureCode = match?.[0] || "executor_unknown_error";
  const safeStage = STAGES.has(stage) ? stage : "execute_task";
  const safeAction = ACTIONS.has(actionType) ? actionType : "other";
  return {
    failureCode,
    stage: safeStage,
    actionType: safeAction,
    diagnostic: failureCode === "executor_unknown_error"
      ? "Executor failure requires additional bounded evidence."
      : "Executor failure classified by an allowlisted signature."
  };
}
export function serializeExecutorFailure(input) {
  return JSON.stringify(classifyExecutorFailure(input));
}

export function extractSafeExecutorStage(responseText, fallbackStage = "agent_api_request") {
  const safeFallback = STAGES.has(fallbackStage) ? fallbackStage : "agent_api_request";
  const boundedText = typeof responseText === "string" ? responseText.slice(0, 65536) : "";
  let payload;
  try {
    payload = JSON.parse(boundedText);
  } catch {
    return safeFallback;
  }
  const candidate = payload && typeof payload === "object"
    && payload.diagnostic && typeof payload.diagnostic === "object"
    ? payload.diagnostic.stage
    : undefined;
  return typeof candidate === "string" && STAGES.has(candidate)
    ? candidate
    : safeFallback;
}
