const TRANSIENT = /timeout|abort|fetch failed|network|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ABORT_ERR|HTTP (?:408|5[0-9]{2})|temporarily unavailable|rate limit|\b429\b|connection reset|upstream unavailable|runner interruption|already in progress|concurrently reserved|"httpStatus"\s*:\s*(?:408|5[0-9]{2})/i;
const SAFE_TRANSIENT_CODE = /"failureCode"\s*:\s*"(?:rate_limited|http_429_rate_limited|timeout|aborted|upstream_unavailable|http_5xx_server_error|http_conflict_retryable)"/i;
const KNOWN_PERMANENT = /acceptance verification failed|failed independent schema verification|unsupported action type|invalid (?:json|payload|task|report|checkpoint)|does not match the immutable|not authorized|approval required|HTTP (?:400|401|403|404|422)\b/i;
function readSafeGeneratedDiffDiagnostic(message) {
  const match = /Safe diagnostic:\s*(\{[^\r\n]*\})/.exec(message);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

function hasRetryableEmptyGeneratedDiff(message) {
  const diagnostic = readSafeGeneratedDiffDiagnostic(message);
  const shape = diagnostic?.diffShape;
  const correctiveRetryAttempted = diagnostic?.correctiveRetryAttempted === true || shape?.correctiveRetryAttempted === true;
  return diagnostic?.actionType === "propose_code_patch" &&
    diagnostic?.stage === "generated_diff_validation" &&
    diagnostic?.diagnosticCode === "generated_diff_validation_failed" &&
    diagnostic?.validationReason === "contains_non_addition" &&
    correctiveRetryAttempted &&
    shape?.exactPath === true &&
    shape?.thirdLineLooksLikeHunk === true &&
    shape?.additions === 0 &&
    shape?.deletions === 0 &&
    Number.isInteger(shape?.contexts) && shape.contexts > 0;
}

function isGeneratedDiffValidationBlocker(message) {
  const diagnostic = readSafeGeneratedDiffDiagnostic(message);
  return diagnostic?.stage === "generated_diff_validation" &&
    diagnostic?.diagnosticCode === "generated_diff_validation_failed";
}

const SAFE_PERMANENT_CODE = /"failureCode"\s*:\s*"(?:http_400_bad_request|http_401_unauthorized|http_403_forbidden|http_404_route_missing|http_409_conflict|http_422_unprocessable|http_authorization|http_input_rejected|http_route_missing|http_conflict_or_stale_claim|module_resolution|invalid_json|json_parse|schema_mismatch|test_assertion|unsupported_action|invalid_input|immutable_evidence_mismatch|acceptance_or_schema_verification|executor_precondition_failed)"/i;

export function classifyIntelligenceFailure(value) {
  let message = "";
  try { message = typeof value === "string" ? value : String(value ?? ""); } catch {}
  const bounded = message.slice(0, 3000);
  if (hasRetryableEmptyGeneratedDiff(bounded) || TRANSIENT.test(bounded) || SAFE_TRANSIENT_CODE.test(bounded)) return { kind: "transient", quarantine: false, reasonCode: "transient_execution_error" };
  if (isGeneratedDiffValidationBlocker(bounded) || KNOWN_PERMANENT.test(bounded) || SAFE_PERMANENT_CODE.test(bounded)) return { kind: "known_permanent", quarantine: false, reasonCode: "known_execution_blocker" };
  return { kind: "unknown", quarantine: true, reasonCode: "unknown_execution_error" };
}

export function isActiveIntelligenceQuarantine(row) {
  return !!row && row.status === "active" &&
    typeof row.task_id === "string" && row.task_id.length > 0 &&
    typeof row.reason_code === "string" && row.reason_code === "unknown_execution_error";
}

export function shouldRetryIntelligenceTaskResult(status, result) {
  return status === "blocked" && classifyIntelligenceFailure(result).kind === "transient";
}
