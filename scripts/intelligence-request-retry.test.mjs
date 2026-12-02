import test from "node:test";
import assert from "node:assert/strict";
import { shouldRetryIntelligenceHttpResponse, intelligenceHttpRetryDelayMs } from "./intelligence-request-retry.mjs";

test("retries bounded transient GET responses", () => {
  for (const status of [502, 503, 504]) {
    assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/agent/v1/work-packages/pending-finalization", status, attempt: 1 }), true);
  }
});


test("never retries task claims because GET /tasks/next mutates the claim lease", () => {
  for (const status of [502, 503, 504]) {
    assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/agent/v1/tasks/next", status, attempt: 1 }), false);
    assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/agent/v1/tasks/next?mode=deterministic", status, attempt: 1 }), false);
    assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/agent/v1/notifications/next", status, attempt: 1 }), false);
  }
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/agent/v1/work-packages/pending-finalization", status: 503, attempt: 1 }), true);
});

test("retries every transient status for the idempotent checkpoint endpoint only", () => {
  for (const status of [502, 503, 504]) {
    assert.equal(shouldRetryIntelligenceHttpResponse({ method: "POST", path: "/agent/v1/tasks/task-1/checkpoint", status, attempt: 1 }), true);
  }
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "POST", path: "/agent/v1/tasks/task-1/result", status: 503, attempt: 1 }), false);
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "POST", path: "/agent/v1/tasks/task-1/checkpoint/extra", status: 503, attempt: 1 }), false);
});

test("never retries client errors, unsupported methods, or after the bounded attempt count", () => {
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/health", status: 429, attempt: 1 }), false);
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "DELETE", path: "/resource", status: 503, attempt: 1 }), false);
  assert.equal(shouldRetryIntelligenceHttpResponse({ method: "GET", path: "/health", status: 503, attempt: 3 }), false);
});

test("uses a short capped backoff", () => {
  assert.equal(intelligenceHttpRetryDelayMs(1), 500);
  assert.equal(intelligenceHttpRetryDelayMs(2), 1000);
  assert.equal(intelligenceHttpRetryDelayMs(8), 1500);
});
