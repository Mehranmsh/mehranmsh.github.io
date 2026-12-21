import test from "node:test";
import assert from "node:assert/strict";
import {
  reserveWorkersAIBudget,
  releaseWorkersAIBudget,
  recordWorkersAIProviderDiagnostics,
  readWorkersAIProviderDiagnostics,
  getLatestWorkersAIDailyQuotaAt,
  archiveLatestWorkersAIProviderDiagnostics
} from "./intelligence-ai-budget-github-store.mjs";

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decode(text) {
  const binary = atob(text);
  return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
}

function createGitHubHarness(options = {}) {
  const files = new Map();
  const calls = [];
  let version = 0;
  let conflictNextPut = options.conflictNextPut === true;
  let transientPutStatus = Number(options.transientPutStatus) || 0;
  let commitThenFailFirstPut = options.commitThenFailFirstPut === true;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const marker = "/contents/";
    const rawPath = new URL(url).pathname.split(marker)[1] || "";
    const path = rawPath.split("/").map(segment => decodeURIComponent(segment)).join("/");
    calls.push({ method, path });
    const existing = files.get(path);
    if (method === "GET") {
      if (!existing) return new Response("", { status: 404 });
      return new Response(JSON.stringify({
        sha: existing.sha,
        encoding: "base64",
        content: encode(existing.text)
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (method !== "PUT") return new Response("", { status: 405 });
    const payload = JSON.parse(init.body || "{}");
    if (conflictNextPut) {
      conflictNextPut = false;
      if (existing) {
        const raced = JSON.parse(existing.text);
        raced.intelligence_reserved = (raced.intelligence_reserved || 0) + 50;
        raced.total_reserved = (raced.total_reserved || 0) + 50;
        files.set(path, { sha: "sha-concurrent", text: JSON.stringify(raced, null, 2) + "\n" });
      }
      return new Response("", { status: 409 });
    }
    if ((existing && payload.sha !== existing.sha) || (!existing && payload.sha)) {
      return new Response("", { status: 409 });
    }
    const text = decode(payload.content);
    files.set(path, { sha: "sha-" + (++version), text });
    if (transientPutStatus) {
      const status = transientPutStatus;
      transientPutStatus = 0;
      if (!commitThenFailFirstPut) {
        if (existing) files.set(path, existing);
        else files.delete(path);
      }
      return new Response("temporary upstream failure", { status });
    }
    if (commitThenFailFirstPut) {
      commitThenFailFirstPut = false;
      return new Response("temporary upstream failure after commit", { status: 500 });
    }
    return new Response(JSON.stringify({ content: { sha: "sha-" + version } }), {
      status: existing ? 200 : 201,
      headers: { "Content-Type": "application/json" }
    });
  };
  return { files, calls };
}

function envWithNoDatabase() {
  return {
    MEHRAN_REPORTS_GITHUB_TOKEN: "x".repeat(60),
    get DB() { throw new Error("D1 must not be accessed by the AI budget store"); }
  };
}

test("transient GitHub ledger 500 retries safely without losing a reservation", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness({ transientPutStatus: 500 });
  const result = await reserveWorkersAIBudget(envWithNoDatabase(), 200, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(result.allowed, true);
  assert.equal(result.reservedCredits, 200);
  assert.equal(result.requestCount, 1);
  const ledger = JSON.parse([...harness.files.values()][0].text);
  assert.equal(ledger.intelligence_reserved, 200);
  assert.equal(ledger.total_reserved, 200);
  assert.equal(ledger.request_count, 1);
  assert.equal(Object.keys(ledger.reservations).length, 1);
  assert.equal(harness.calls.filter(call => call.method === "PUT").length, 2);
});

test("ambiguous GitHub 500 after commit is reconciled without a duplicate reservation", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness({ commitThenFailFirstPut: true });
  const result = await reserveWorkersAIBudget(envWithNoDatabase(), 200, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(result.allowed, true);
  assert.equal(result.requestCount, 1);
  const ledger = JSON.parse([...harness.files.values()][0].text);
  assert.equal(ledger.intelligence_reserved, 200);
  assert.equal(ledger.total_reserved, 200);
  assert.equal(ledger.request_count, 1);
  assert.equal(Object.keys(ledger.reservations).length, 1);
  assert.equal(harness.calls.filter(call => call.method === "PUT").length, 1);
});

test("normal Intelligence reservations use the GitHub ledger and preserve the critical reserve", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const result = await reserveWorkersAIBudget(envWithNoDatabase(), 200, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(result.allowed, true);
  assert.equal(result.reservedCredits, 200);
  assert.equal(result.productReservedCredits, 200);
  assert.equal(result.totalReservedCredits, 200);
  assert.equal(result.requestCount, 1);
  assert.ok([...harness.files.keys()][0].startsWith("intelligence-ai-budget/daily/"));
  const ledger = JSON.parse([...harness.files.values()][0].text);
  assert.equal(ledger.intelligence_reserved, 200);
  assert.equal(ledger.total_reserved, 200);
  assert.equal(harness.calls.some(call => call.path.includes("workers_ai_daily_budget")), false);
});

test("customer music and social reservations share their original 2,000-credit ceiling", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  createGitHubHarness();
  const env = envWithNoDatabase();
  const social = await reserveWorkersAIBudget(env, 1800, "social");
  const music = await reserveWorkersAIBudget(env, 300, "music");
  assert.equal(social.allowed, true);
  assert.equal(music.allowed, false);
});

test("normal Intelligence budget stops at 4,500 while critical work may use the protected reserve", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const env = envWithNoDatabase();
  const normal = await reserveWorkersAIBudget(env, 250, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(normal.allowed, true);
  const path = [...harness.files.keys()][0];
  const file = harness.files.get(path);
  const ledger = JSON.parse(file.text);
  ledger.intelligence_reserved = 4490;
  ledger.total_reserved = 4490;
  harness.files.set(path, { sha: file.sha, text: JSON.stringify(ledger, null, 2) + "\n" });
  const blocked = await reserveWorkersAIBudget(env, 20, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(blocked.allowed, false);
  const critical = await reserveWorkersAIBudget(env, 20, "intelligence", { dailyCreditCap: 7000 });
  assert.equal(critical.allowed, true);
});

test("global Intelligence cap remains bounded at 9,000 credits", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const env = envWithNoDatabase();
  const result = await reserveWorkersAIBudget(env, 250, "intelligence", { dailyCreditCap: 7000 });
  const path = [...harness.files.keys()][0];
  const file = harness.files.get(path);
  const ledger = JSON.parse(file.text);
  ledger.intelligence_reserved = 8990;
  ledger.total_reserved = 8990;
  harness.files.set(path, { sha: file.sha, text: JSON.stringify(ledger, null, 2) + "\n" });
  const blocked = await reserveWorkersAIBudget(env, 20, "intelligence", { dailyCreditCap: 7000 });
  assert.equal(blocked.allowed, false);
  assert.equal(result.allowed, true);
});

test("reservation release subtracts the requested reservation, not the cumulative product total", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const env = envWithNoDatabase();
  await reserveWorkersAIBudget(env, 100, "intelligence", { dailyCreditCap: 4500 });
  const second = await reserveWorkersAIBudget(env, 200, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(second.productReservedCredits, 300);
  assert.equal(second.reservedCredits, 200);
  assert.equal(typeof second.reservationId, "string");
  assert.equal(await releaseWorkersAIBudget(env, second), true);
  assert.equal(await releaseWorkersAIBudget(env, second), false);
  const path = [...harness.files.keys()][0];
  const ledger = JSON.parse(harness.files.get(path).text);
  assert.equal(ledger.intelligence_reserved, 100);
  assert.equal(ledger.total_reserved, 100);
  assert.equal(Object.keys(ledger.reservations).length, 1);
});

test("GitHub SHA conflicts are retried with the latest ledger before reservation", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness({ conflictNextPut: true });
  const dayKey = new Date().toISOString().slice(0, 10);
  const path = "intelligence-ai-budget/daily/" + dayKey + ".json";
  harness.files.set(path, {
    sha: "sha-seed",
    text: JSON.stringify({
      schema_version: 1, day_key: dayKey, music_reserved: 0, social_reserved: 0,
      intelligence_reserved: 0, total_reserved: 0, request_count: 0, diagnostics: []
    }, null, 2) + "\n"
  });
  const result = await reserveWorkersAIBudget(envWithNoDatabase(), 100, "intelligence", { dailyCreditCap: 4500 });
  assert.equal(result.allowed, true);
  const ledger = JSON.parse([...harness.files.values()][0].text);
  assert.equal(ledger.intelligence_reserved, 150);
  assert.ok(harness.calls.filter(call => call.method === "GET").length >= 2);
});

test("provider diagnostics are stored in the GitHub ledger and drive the daily quota circuit", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  createGitHubHarness();
  const env = envWithNoDatabase();
  const attemptedAt = new Date().toISOString();
  assert.equal(await recordWorkersAIProviderDiagnostics(env, "trace-123", [{
    provider: "cloudflare",
    reason: "daily_quota",
    errorName: "AiError",
    errorCode: "4006",
    status: 429,
    errorMessage: "Daily quota exhausted"
  }]), true);
  const diagnostics = await readWorkersAIProviderDiagnostics(env);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].traceId, "trace-123");
  assert.equal(await getLatestWorkersAIDailyQuotaAt(env), diagnostics[0].attemptedAt);
  assert.ok(Date.parse(diagnostics[0].attemptedAt) >= Date.parse(attemptedAt));
});

test("private AI diagnostics archive is idempotent and stays in the private reports repository", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const env = envWithNoDatabase();
  await recordWorkersAIProviderDiagnostics(env, "trace-archive", [{
    provider: "cloudflare", reason: "inference_failed", errorMessage: "bounded diagnostic"
  }]);
  const first = await archiveLatestWorkersAIProviderDiagnostics(env);
  const second = await archiveLatestWorkersAIProviderDiagnostics(env);
  assert.equal(first.stored, true);
  assert.equal(second.alreadyExists, true);
  assert.ok(harness.files.has(first.path));
});

test("missing GitHub token fails closed instead of falling back to D1", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  createGitHubHarness();
  await assert.rejects(
    reserveWorkersAIBudget({ DB: { prepare() { throw new Error("D1 fallback attempted"); } } }, 100, "intelligence"),
    /GitHub-backed AI budget ledger is not configured/
  );
});

test("corrupt GitHub ledger is rejected rather than silently resetting the budget", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const harness = createGitHubHarness();
  const path = "intelligence-ai-budget/daily/" + new Date().toISOString().slice(0, 10) + ".json";
  harness.files.set(path, { sha: "bad-sha", text: "{not-json" });
  await assert.rejects(
    reserveWorkersAIBudget(envWithNoDatabase(), 100, "intelligence"),
    /GitHub AI budget ledger JSON is corrupt/
  );
});
