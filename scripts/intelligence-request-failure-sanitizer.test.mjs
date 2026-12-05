import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeIntelligenceRequestFailure, extractIntelligenceRequestFailures } from "./intelligence-request-failure-sanitizer.mjs";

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

test("preserves allowlisted provider failure evidence while redacting secrets", () => {
  const result = sanitizeIntelligenceRequestFailure({
    apiOperation: "agent_api", httpMethod: "POST", httpStatus: 502,
    traceId: "run-44:9", stage: "patch_generation_provider", code: "model_request_failed",
    providerAttempts: [{
      provider: "cloudflare", reason: "provider_error", stage: "inference", status: 503,
      errorName: "AiError", errorCode: "4006", errorMessage: "Bearer supersecret-token",
      causeName: "Error", causeMessage: "upstream timeout"
    }, { provider: "unknown-provider", reason: "bad-reason", errorMessage: "x".repeat(300) }],
    requestBody: "must not pass through"
  });
  assert.equal(result.diagnosticCode, "model_request_failed");
  assert.equal(result.providerAttempts.length, 2);
  assert.equal(result.providerAttempts[0].provider, "cloudflare");
  assert.equal(result.providerAttempts[0].status, 503);
  assert.equal(result.providerAttempts[0].errorCode, "4006");
  assert.equal(result.providerAttempts[0].errorMessage.includes("supersecret-token"), false);
  assert.equal(result.providerAttempts[1].provider, "unknown");
  assert.equal("requestBody" in result, false);
});

test("fails closed for unapproved operations and malformed inputs", () => {
  assert.equal(sanitizeIntelligenceRequestFailure(null), null);
  assert.equal(sanitizeIntelligenceRequestFailure([]), null);
  assert.equal(sanitizeIntelligenceRequestFailure({ apiOperation: "unknown", httpMethod: "POST" }), null);
  assert.equal(sanitizeIntelligenceRequestFailure({ apiOperation: "agent_api", httpMethod: "TRACE" }), null);
});


test("extracts complete request-failure records longer than the old 1,600-character limit", () => {
  const record = {
    apiOperation: "agent_api", httpMethod: "POST", httpStatus: 502,
    traceId: "run-77:18", stage: "agent_api_request",
    providerAttempts: [{
      provider: "cloudflare", reason: "provider_error", stage: "inference",
      status: 503, errorName: "AiError", errorCode: "4006",
      errorMessage: "upstream timeout"
    }],
    harmlessPadding: "x".repeat(2200),
    authorization: "must-not-survive"
  };
  const log = "[request-failure] " + JSON.stringify(record) + "\\n";
  assert.ok(log.length > 1600);
  const failures = extractIntelligenceRequestFailures(log);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].traceId, "run-77:18");
  assert.equal(failures[0].httpStatus, 502);
  assert.equal(failures[0].providerAttempts[0].status, 503);
  assert.equal("harmlessPadding" in failures[0], false);
  assert.equal("authorization" in failures[0], false);
});

test("ignores malformed and over-limit request-failure log lines", () => {
  const log = [
    "[request-failure] {bad json}",
    "[request-failure] " + "x".repeat(32769),
    "[request-failure] " + JSON.stringify({ apiOperation: "agent_api", httpMethod: "POST", httpStatus: 503 })
  ].join("\\n");
  assert.equal(extractIntelligenceRequestFailures(log).length, 1);
});
