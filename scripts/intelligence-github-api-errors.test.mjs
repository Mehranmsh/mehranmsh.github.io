import test from "node:test";
import assert from "node:assert/strict";
import { classifyGitHubApiFailure } from "./intelligence-github-api-errors.mjs";

function headers(values = {}) {
  return { get(name) { return values[name.toLowerCase()] ?? null; } };
}

test("primary GitHub rate limit uses the reset timestamp", () => {
  const result = classifyGitHubApiFailure({
    status: 403,
    headers: headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1060" }),
    now: 1_000_000
  });
  assert.equal(result.retryable, true);
  assert.equal(result.errorCode, "github_rate_limited");
  assert.equal(result.retryAfterSeconds, 60);
  assert.match(result.message, /primary/);
});

test("secondary GitHub rate limit is detected from response body", () => {
  const result = classifyGitHubApiFailure({
    status: 403,
    headers: headers({ "x-ratelimit-remaining": "12" }),
    body: '{"message":"You have exceeded a secondary rate limit."}',
    now: 1_000
  });
  assert.equal(result.retryable, true);
  assert.equal(result.retryAfterSeconds, 60);
  assert.match(result.message, /secondary/);
});

test("Retry-After header is honored and bounded", () => {
  const result = classifyGitHubApiFailure({
    status: 429,
    headers: headers({ "retry-after": "125" }),
    now: 1_000
  });
  assert.equal(result.retryable, true);
  assert.equal(result.retryAfterSeconds, 125);
});

test("date-form Retry-After is parsed", () => {
  const result = classifyGitHubApiFailure({
    status: 403,
    headers: headers({ "retry-after": new Date(91_000).toUTCString() }),
    body: '{"message":"secondary rate limit"}',
    now: 1_000
  });
  assert.equal(result.retryAfterSeconds, 90);
});

test("ordinary permission 403 is permanent even when quota remains", () => {
  const result = classifyGitHubApiFailure({
    status: 403,
    headers: headers({ "x-ratelimit-remaining": "42" }),
    body: '{"message":"Resource not accessible by integration"}'
  });
  assert.equal(result.retryable, false);
  assert.equal(result.errorCode, "github_forbidden");
  assert.equal(result.retryAfterSeconds, 0);
});

test("unmarked 403 does not become a rate-limit retry", () => {
  const result = classifyGitHubApiFailure({
    status: 403,
    headers: headers(),
    body: '{"message":"Forbidden"}'
  });
  assert.equal(result.retryable, false);
});

test("429 without retry headers receives a safe default delay", () => {
  const result = classifyGitHubApiFailure({ status: 429, headers: headers() });
  assert.equal(result.retryable, true);
  assert.equal(result.retryAfterSeconds, 60);
});
