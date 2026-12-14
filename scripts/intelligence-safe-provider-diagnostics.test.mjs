import test from "node:test";
import assert from "node:assert/strict";
import { buildIntelligenceProviderFailureAttempt, sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";

test("keeps only bounded allowlisted provider diagnostics", () => {
  const result = sanitizeIntelligenceProviderAttempts([
    {
      provider: "cloudflare", reason: "daily_quota", stage: "inference", status: 429,
      errorName: "Error", errorCode: "QUOTA", errorMessage: "quota reached",
      causeName: "TypeError", causeMessage: "upstream unavailable"
    },
    { provider: "attacker", reason: "secret", stage: "raw", status: 700, errorCode: "bad code" }
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], {
    provider: "cloudflare", reason: "daily_quota", stage: "inference", status: 429,
    errorName: "Error", errorCode: "QUOTA", errorMessage: "quota reached",
    causeName: "TypeError", causeMessage: "upstream unavailable"
  });
  assert.deepEqual(result[1], {
    provider: "unknown", reason: "unknown", stage: "unknown", status: null,
    errorName: "", errorCode: "", errorMessage: "", causeName: "", causeMessage: ""
  });
});

test("builds a sanitized Cloudflare provider failure attempt from an inference error", () => {
  const attempt = buildIntelligenceProviderFailureAttempt("cloudflare", {
    name: "TypeError",
    code: "ETIMEDOUT",
    status: 503,
    message: "Bearer " + "secret-token" + " request timed out",
    causeName: "AbortError",
    causeMessage: "upstream timeout"
  });
  assert.deepEqual(sanitizeIntelligenceProviderAttempts([attempt]), [{
    provider: "cloudflare",
    reason: "provider_error",
    stage: "inference",
    status: 503,
    errorName: "TypeError",
    errorCode: "ETIMEDOUT",
    errorMessage: "Bearer [redacted] request timed out",
    causeName: "AbortError",
    causeMessage: "upstream timeout"
  }]);
});

test("redacts credentials and bounds diagnostic messages", () => {
  const [result] = sanitizeIntelligenceProviderAttempts([{
    provider: "gemini", reason: "provider_error", stage: "provider_request",
    errorMessage: "Bearer abc123 AIza123456789012345678901234 sk-123456789012345678901234 " + "x".repeat(60)
  }]);
  assert.doesNotMatch(result.errorMessage, /abc123|AIza|sk-|x{32}/);
  assert.ok(result.errorMessage.length <= 120);
});

test("rejects token-like names and unrecognized error codes", () => {
  const [result] = sanitizeIntelligenceProviderAttempts([{
    provider: "cloudflare", reason: "provider_error", stage: "provider_request",
    errorName: "ghp_" + "a".repeat(36),
    errorCode: "github_pat_" + "b".repeat(36),
    causeName: "randomcredentialvalue123456789012",
    errorMessage: "GitHub token ghp_" + "c".repeat(36) + " and opaque " + "d".repeat(40)
  }]);
  assert.equal(result.errorName, "");
  assert.equal(result.errorCode, "");
  assert.equal(result.causeName, "");
  assert.doesNotMatch(result.errorMessage, /ghp_|github_pat_|c{20}|d{32}/);
});

test("caps provider attempts at four and rejects non-arrays", () => {
  assert.equal(sanitizeIntelligenceProviderAttempts([{}, {}, {}, {}, {}]).length, 4);
  assert.deepEqual(sanitizeIntelligenceProviderAttempts({ provider: "cloudflare" }), []);
});

test("preserves allowlisted policy and Cloudflare quota diagnostics", () => {
  const result = sanitizeIntelligenceProviderAttempts([
    { provider: "policy", reason: "automatic_ai_disabled", operation: "private_task" },
    { provider: "policy", reason: "non_complex_operation_blocked", operation: "patch_proposal" },
    { provider: "policy", reason: "input_budget_exceeded", inputChars: 9000 },
    { provider: "cloudflare", reason: "daily_quota_circuit_open", stage: "inference", status: 0,
      errorName: "AiError", errorCode: "4006", errorMessage: "daily allocation exhausted" }
  ]);
  assert.equal(result[0].reason, "automatic_ai_disabled");
  assert.equal(result[1].reason, "non_complex_operation_blocked");
  assert.equal(result[2].reason, "input_budget_exceeded");
  assert.equal(result[3].errorName, "AiError");
  assert.equal(result[3].errorCode, "4006");
});
