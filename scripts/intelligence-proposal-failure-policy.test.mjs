import test from "node:test";
import assert from "node:assert/strict";
import { classifyProposalRunnerFailure } from "./intelligence-proposal-failure-policy.mjs";

test("retries bounded transient HTTP failures only", () => {
  for (const status of [408, 425, 429, 500, 502, 503, 599]) {
    assert.deepEqual(classifyProposalRunnerFailure({ status }), {
      retryable: true,
      code: status >= 500 ? "http_5xx" : "http_" + status
    });
  }
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assert.equal(classifyProposalRunnerFailure({ status }).retryable, false);
  }
});

test("retries transport failures but not arbitrary local validation errors", () => {
  for (const name of ["TypeError", "AbortError", "TimeoutError"]) {
    assert.deepEqual(classifyProposalRunnerFailure({ name }), {
      retryable: true,
      code: "network_error"
    });
  }
  assert.deepEqual(classifyProposalRunnerFailure(new Error("invalid patch")), {
    retryable: false,
    code: "non_retryable_error"
  });
});
