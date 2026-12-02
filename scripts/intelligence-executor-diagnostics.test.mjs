import test from "node:test";
import assert from "node:assert/strict";
import { classifyExecutorFailure, serializeExecutorFailure, extractSafeExecutorStage } from "./intelligence-executor-diagnostics.mjs";

test("executor failures map to safe allowlisted codes without raw error disclosure", () => {
  const result = classifyExecutorFailure({actionType:"propose_code_patch",stage:"patch_generation",message:"HTTP 429: private response body secret-value"});
  assert.deepEqual(result, {failureCode:"http_429_rate_limited",stage:"patch_generation",actionType:"propose_code_patch",diagnostic:"Executor failure classified by an allowlisted signature."});
  assert.equal(JSON.stringify(result).includes("secret-value"), false);
});

test("common deterministic failure classes retain exact stage and action", () => {
  for (const [message, code] of [
    ["ERR_MODULE_NOT_FOUND: x","module_resolution"],
    ["Unexpected token in JSON","json_parse"],
    ["AssertionError: expected 2","test_assertion"],
    ["fetch failed: ECONNRESET","network_transport"],
    ["operation timed out","timeout"],
    ["schema validation missing required field","schema_mismatch"]
  ]) {
    assert.equal(classifyExecutorFailure({actionType:"inspect_repository",stage:"input_validation",message}).failureCode, code);
  }
});

test("unknown failures fail closed and never serialize raw text", () => {
  const output = serializeExecutorFailure({actionType:"other",stage:"secret_stage",message:"customer email and token=do-not-leak"});
  const parsed = JSON.parse(output);
  assert.equal(parsed.failureCode,"executor_unknown_error");
  assert.equal(parsed.stage,"execute_task");
  assert.equal(parsed.actionType,"other");
  assert.equal(output.includes("customer"),false);
  assert.equal(output.includes("do-not-leak"),false);
});

test("repository inspection failures retain bounded, actionable classifications", () => {
  const cases = [
    ["REPOSITORY_INVENTORY_ENUMERATION_FAILED", "repository_inventory_enumeration_failed"],
    ["REPOSITORY_INVENTORY_OUT_OF_BOUNDS", "repository_inventory_out_of_bounds"],
    ["REPOSITORY_COMMIT_IDENTITY_UNAVAILABLE", "immutable_evidence_mismatch"],
    ["REPOSITORY_INSPECTION_SOURCE_UNAVAILABLE", "repository_inspection_source_unavailable"],
    ["REPOSITORY_CONTROL_PLANE_SOURCE_UNAVAILABLE", "repository_control_plane_source_unavailable"],
    ["REPOSITORY_SECURITY_EVIDENCE_MISSING", "repository_security_evidence_missing"]
  ];
  for (const [message, code] of cases) {
    const result = classifyExecutorFailure({actionType:"inspect_repository",stage:"input_validation",message});
    assert.equal(result.failureCode, code);
    assert.equal(result.actionType, "inspect_repository");
  }
});

test("HTTP status-only diagnostics preserve the failing API boundary without response bodies", () => {
  for (const [status, code] of [
    [400, "http_400_bad_request"],
    [401, "http_401_unauthorized"],
    [403, "http_403_forbidden"],
    [404, "http_404_route_missing"],
    [409, "http_409_conflict"],
    [422, "http_422_unprocessable"],
    [429, "http_429_rate_limited"],
    [500, "http_5xx_server_error"],
    [503, "http_5xx_server_error"]
  ]) {
    const result = classifyExecutorFailure({
      actionType: "inspect_repository",
      stage: "agent_api_request",
      message: `HTTP ${status}`
    });
    assert.equal(result.failureCode, code);
    assert.equal(result.stage, "agent_api_request");
    assert.equal(JSON.stringify(result).includes("response body"), false);
  }
});

test("only allowlisted Worker diagnostic stages are retained", () => {
  assert.equal(
    extractSafeExecutorStage('{"diagnostic":{"stage":"load_claimed_task","name":"Error"},"private":"never-copy"}', "task_claim"),
    "load_claimed_task"
  );
  assert.equal(extractSafeExecutorStage('{"diagnostic":{"stage":"wallet_lookup"}}', "task_claim"), "task_claim");
  assert.equal(extractSafeExecutorStage('{"metadata":{"stage":"load_claimed_task"},"diagnostic":{"name":"Error"}}', "task_claim"), "task_claim");
  assert.equal(extractSafeExecutorStage('{"diagnostic":{"stage":"load_claimed_task"}}', "task_claim"), "load_claimed_task");
  assert.equal(extractSafeExecutorStage("not-json", "unknown_stage"), "agent_api_request");
});
