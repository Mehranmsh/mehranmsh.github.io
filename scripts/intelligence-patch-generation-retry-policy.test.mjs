import test from "node:test";
import assert from "node:assert/strict";
import { canRetryPatchGenerationFailure, MAX_PATCH_GENERATION_RETRIES } from "./intelligence-patch-generation-retry-policy.mjs";

test("allows only explicitly transient generation failures", () => {
  for (const code of ["model_request_failed", "main_commit_lookup_failed", "source_fetch_network_failed", "source_fetch_upstream_failed", "ai_unavailable", "budget_guard_unavailable", "ai_budget_guard_failed"]) {
    assert.equal(canRetryPatchGenerationFailure(code, 0), true, code);
  }
  for (const code of ["ai_budget_exhausted", "source_fetch_failed", "source_size_invalid", "model_output_invalid", "artifact_creation_failed", "rate_limited", "unknown"]) {
    assert.equal(canRetryPatchGenerationFailure(code, 0), false, code);
  }
});

test("bounds retries and rejects malformed counters", () => {
  assert.equal(MAX_PATCH_GENERATION_RETRIES, 2);
  assert.equal(canRetryPatchGenerationFailure("model_request_failed", 1), true);
  assert.equal(canRetryPatchGenerationFailure("model_request_failed", 2), false);
  assert.equal(canRetryPatchGenerationFailure("model_request_failed", -1), false);
  assert.equal(canRetryPatchGenerationFailure("model_request_failed", 1.5), false);
});
