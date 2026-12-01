import test from "node:test";
import assert from "node:assert/strict";
import { resolveIntelligenceFailureStage } from "./intelligence-failure-stage.mjs";

test("explicit allowlisted stage takes precedence over action fallback", () => {
  assert.equal(resolveIntelligenceFailureStage({
    detailStage: "agent_api",
    failurePhase: "execute",
    actionType: "inspect_repository"
  }), "agent_api");
});

test("local executor failures retain their action boundary", () => {
  const cases = [
    ["inspect_repository", "repository_inspection"],
    ["run_repository_tests", "repository_tests"],
    ["source_security_audit", "source_security_audit"],
    ["repository_quality_check", "repository_quality_check"],
    ["service_health_report", "service_health_report"],
    ["propose_code_patch", "patch_proposal_execution"]
  ];
  for (const [actionType, expected] of cases) {
    assert.equal(resolveIntelligenceFailureStage({ failurePhase: "execute", actionType }), expected);
  }
});

test("non-execution phases and unknown stages remain bounded", () => {
  assert.equal(resolveIntelligenceFailureStage({
    detailStage: "read_secret_value",
    failurePhase: "checkpoint",
    actionType: "inspect_repository"
  }), "checkpoint");
  assert.equal(resolveIntelligenceFailureStage({
    detailStage: "read_secret_value",
    failurePhase: "execute",
    actionType: "unknown_action"
  }), "execute");
});


test("explicit action sub-stages are retained for precise local failure diagnosis", () => {
  for (const stage of [
    "repository_inspection_source_fetch",
    "repository_inspection_source_decode",
    "repository_tests_container",
    "patch_proposal_generation",
    "source_security_audit_document_fetch"
  ]) {
    assert.equal(resolveIntelligenceFailureStage({ detailStage: stage, failurePhase: "execute" }), stage);
  }
});
