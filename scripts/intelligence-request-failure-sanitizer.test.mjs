import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeIntelligenceRequestFailure } from "./intelligence-request-failure-sanitizer.mjs";

test("preserves valid opaque trace IDs and bounded 502/503 request metadata", () => {
  for (const status of [502, 503]) {
    const result = sanitizeIntelligenceRequestFailure({
      apiOperation: "agent_api", httpMethod: "POST", httpStatus: status,
      traceId: "run-123:45", requestAttempt: 2, apiElapsedMs: 1200,
      errorName: "Error", transportCode: null, stage: "agent_api_request",
      url: "https://private.example/path", headers: { Authorization: "secret" }, body: "private payload"
    });
    assert.equal(result.traceId, "run-123:45");
    assert.equal(result.httpStatus, status);
    assert.equal(result.requestAttempt, 2);
    assert.equal("url" in result, false);
    assert.equal("headers" in result, false);
    assert.equal("body" in result, false);
  }
});

test("rejects malformed or oversized trace IDs without dropping safe failure evidence", () => {
  const base = { apiOperation: "agent_api", httpMethod: "POST", httpStatus: 503, stage: "agent_api_request" };
  assert.equal(sanitizeIntelligenceRequestFailure({ ...base, traceId: "bad id" }).traceId, null);
  assert.equal(sanitizeIntelligenceRequestFailure({ ...base, traceId: "x".repeat(101) }).traceId, null);
  assert.equal(sanitizeIntelligenceRequestFailure({ ...base, traceId: "valid-id" }).traceId, "valid-id");
});

test("fails closed for unapproved operations and malformed inputs", () => {
  assert.equal(sanitizeIntelligenceRequestFailure(null), null);
  assert.equal(sanitizeIntelligenceRequestFailure([]), null);
  assert.equal(sanitizeIntelligenceRequestFailure({ apiOperation: "unknown", httpMethod: "POST" }), null);
  assert.equal(sanitizeIntelligenceRequestFailure({ apiOperation: "agent_api", httpMethod: "TRACE" }), null);
});
