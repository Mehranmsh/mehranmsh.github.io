const STALE_SOURCE_AUDIT_CHECKS = Object.freeze([
  "report_identity",
  "source_security_audit_schema",
  "source_audit_summary_invalid",
  "source_audit_checks_invalid"
]);

export function shouldRetryStaleSourceAuditCheckpoint({
  actionType,
  acceptanceChecks,
  checkpoint,
  result
} = {}) {
  if (actionType !== "source_security_audit" ||
      !Array.isArray(acceptanceChecks) ||
      !checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint) ||
      checkpoint.phase !== "result_ready" ||
      checkpoint.actionType !== "source_security_audit" ||
      checkpoint.status !== "completed" ||
      typeof checkpoint.result !== "string" ||
      checkpoint.result !== result ||
      typeof checkpoint.resultSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(checkpoint.resultSha256)) return false;

  return STALE_SOURCE_AUDIT_CHECKS.every(code => acceptanceChecks.includes(code));
}
