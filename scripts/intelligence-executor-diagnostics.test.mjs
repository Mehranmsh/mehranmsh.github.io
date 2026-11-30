import test from "node:test";
import assert from "node:assert/strict";
import { classifyExecutorFailure, serializeExecutorFailure } from "./intelligence-executor-diagnostics.mjs";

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
