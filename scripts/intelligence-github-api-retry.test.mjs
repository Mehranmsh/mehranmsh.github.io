import test from "node:test";
import assert from "node:assert/strict";
import { fetchGitHubReadWithRetry } from "./intelligence-github-api-retry.mjs";

const url = "https://api.github.com/repos/Mehranmsh/mehranmsh.github.io/contents/worker.js";

function response(status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[String(name).toLowerCase()] ?? null },
    body: { cancel: async () => {} }
  };
}

test("retries transient 503 responses with bounded exponential delay", async () => {
  const waits = [];
  let calls = 0;
  const result = await fetchGitHubReadWithRetry({
    url, headers: {}, sleepImpl: async ms => waits.push(ms),
    fetchImpl: async () => (++calls < 3 ? response(503) : response(200))
  });
  assert.equal(result.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [500, 1000]);
});

test("honors Retry-After without exceeding the delay cap", async () => {
  const waits = [];
  let calls = 0;
  await fetchGitHubReadWithRetry({
    url, headers: {}, now: () => 1000, sleepImpl: async ms => waits.push(ms),
    fetchImpl: async () => (++calls === 1 ? response(503, { "retry-after": "2" }) : response(200))
  });
  assert.deepEqual(waits, [2000]);
});

test("does not retry forbidden responses", async () => {
  let calls = 0;
  await assert.rejects(() => fetchGitHubReadWithRetry({
    url, headers: {}, sleepImpl: async () => {},
    fetchImpl: async () => { calls++; return response(403); }
  }), /HTTP 403/);
  assert.equal(calls, 1);
});

test("retries 403 only when GitHub explicitly signals exhausted rate limit", async () => {
  const waits = [];
  let calls = 0;
  const result = await fetchGitHubReadWithRetry({
    url, headers: {}, now: () => 1000, sleepImpl: async ms => waits.push(ms),
    fetchImpl: async () => (++calls === 1
      ? response(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "3" })
      : response(200))
  });
  assert.equal(result.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [2000]);
});


test("allows the exact repository metadata endpoint", async () => {
  const result = await fetchGitHubReadWithRetry({
    url: "https://api.github.com/repos/Mehranmsh/mehranmsh.github.io",
    fetchImpl: async () => response(200)
  });
  assert.equal(result.status, 200);
});

test("rejects hosts and repositories outside the fixed read allowlist", async () => {
  await assert.rejects(() => fetchGitHubReadWithRetry({
    url: "https://api.github.com/repos/another-owner/another-repo/contents/a.js"
  }), /allowlist/);
});

test("caps the number of attempts", async () => {
  await assert.rejects(() => fetchGitHubReadWithRetry({
    url, maxAttempts: 6
  }), /attempt limit/);
});
