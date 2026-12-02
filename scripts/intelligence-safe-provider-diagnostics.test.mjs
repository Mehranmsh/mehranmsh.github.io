import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";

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

test("redacts credentials and bounds diagnostic messages", () => {
  const [result] = sanitizeIntelligenceProviderAttempts([{
    provider: "gemini", reason: "provider_error", stage: "provider_request",
    errorMessage: "Bearer abc123 AIza123456789012345678901234 sk-123456789012345678901234 " + "x".repeat(60)
  }]);
  assert.doesNotMatch(result.errorMessage, /abc123|AIza|sk-|x{48}/);
  assert.ok(result.errorMessage.length <= 180);
});

test("caps provider attempts at four and rejects non-arrays", () => {
  assert.equal(sanitizeIntelligenceProviderAttempts([{}, {}, {}, {}, {}]).length, 4);
  assert.deepEqual(sanitizeIntelligenceProviderAttempts({ provider: "cloudflare" }), []);
});
