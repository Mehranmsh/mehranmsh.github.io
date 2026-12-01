/**
 * Resolve a bounded failure stage for private runner diagnostics.
 * Prefer an explicit allowlisted boundary. If a local executor throws without
 * structured metadata, retain its action boundary instead of collapsing every
 * failure into the generic "execute" stage.
 */
const ALLOWED_STAGES = new Set([
  "task_claim", "load_claimed_task", "record_claim_event", "execute_task",
  "execute", "checkpoint", "verify_report", "commit_task_result",
  "record_task_failure", "refresh_package_snapshot", "finalize_run",
  "safe_report_execution", "agent_api", "agent_api_request",
  "patch_generation", "patch_validation", "patch_request_validation",
  "generated_diff_validation", "workers_ai_inference",
  "model_response_extraction", "budget_reservation", "analysis_validation",
  "input_validation", "repository_inspection", "repository_tests",
  "source_security_audit", "repository_quality_check",
  "service_health_report", "patch_proposal_execution",
  "repository_tests_input", "repository_tests_ancestry", "repository_tests_worktree",
  "repository_tests_container", "repository_tests_result_parse",
  "patch_proposal_input", "patch_proposal_base_lookup", "patch_proposal_generation",
  "patch_proposal_result_validation", "service_health_validation",
  "repository_quality_metadata_fetch", "repository_quality_commit_fetch",
  "repository_inspection_input", "repository_inspection_commit_lookup",
  "repository_inspection_source_fetch", "repository_inspection_source_decode",
  "repository_inspection_output_validation", "source_security_audit_source_fetch",
  "source_security_audit_document_fetch", "source_security_audit_analysis"
]);

const ACTION_STAGE = Object.freeze({
  inspect_repository: "repository_inspection",
  run_repository_tests: "repository_tests",
  source_security_audit: "source_security_audit",
  repository_quality_check: "repository_quality_check",
  service_health_report: "service_health_report",
  propose_code_patch: "patch_proposal_execution"
});

export function resolveIntelligenceFailureStage({ detailStage, failurePhase, actionType } = {}) {
  if (typeof detailStage === "string" && ALLOWED_STAGES.has(detailStage)) return detailStage;
  if (failurePhase !== "execute" && typeof failurePhase === "string" && ALLOWED_STAGES.has(failurePhase)) {
    return failurePhase;
  }
  if (failurePhase === "execute" && typeof actionType === "string" && ACTION_STAGE[actionType]) {
    return ACTION_STAGE[actionType];
  }
  return "execute";
}
