import test from "node:test";
import assert from "node:assert/strict";
import {
  failGithubNativePatchRequest,
  finalizeGithubNativePatchRequest,
  getGithubNativePatchRequest,
  reserveGithubNativePatchRequest
} from "./intelligence-github-native-patch-request-store.mjs";

const TOKEN = "t".repeat(48);
const REQUEST_ID = "a".repeat(64);
const BASE_SHA = "b".repeat(40);
const OBJECTIVE_SHA = "c".repeat(64);
const TARGETS = ["scripts/example.mjs"];
const ARTIFACT_PATH = "patch-proposals/2026/12/123e4567-e89b-42d3-a456-426614174000.json";
const ARTIFACT_SHA = "d".repeat(64);
const PROPOSAL_ID = "123e4567-e89b-42d3-a456-426614174000";

function makeMemoryGitHub() {
  const files = new Map();
  let writes = 0;
  let conflictNextUpdate = false;
  const fetchImpl = async (url, options = {}) => {
    const path = decodeURIComponent(new URL(url).pathname.split("/contents/")[1] || "");
    if (options.method === "GET") {
      const current = files.get(path);
      if (!current) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({
        path, sha: current.sha, encoding: "base64",
        content: Buffer.from(JSON.stringify(current.record, null, 2) + "\n", "utf8").toString("base64")
      }), { status: 200 });
    }
    if (options.method === "PUT") {
      const body = JSON.parse(options.body);
      const current = files.get(path);
      if (current && conflictNextUpdate) { conflictNextUpdate = false; return new Response("{}", { status: 409 }); }
      if (current && body.sha !== current.sha) return new Response("{}", { status: 409 });
      if (!current && body.sha) return new Response("{}", { status: 409 });
      const sha = "blob-" + String(++writes);
      files.set(path, { sha, record: JSON.parse(Buffer.from(body.content, "base64").toString("utf8")) });
      return new Response(JSON.stringify({ content: { path, sha } }), { status: current ? 200 : 201 });
    }
    return new Response("{}", { status: 405 });
  };
  return { fetchImpl, files, conflictNextUpdate() { conflictNextUpdate = true; }, get writes() { return writes; } };
}

function request(overrides = {}) {
  return {
    token: TOKEN, requestId: REQUEST_ID, baseSha: BASE_SHA,
    objectiveSha256: OBJECTIVE_SHA, targetPaths: TARGETS,
    now: new Date("2026-12-09T00:00:00.000Z"), ...overrides
  };
}

test("patch request reservation is create-once and duplicate requests never re-run inference", async () => {
  const memory = makeMemoryGitHub();
  const first = await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  const second = await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  assert.equal(first.ok, true);
  assert.equal(first.reserved, true);
  assert.equal(second.ok, true);
  assert.equal(second.inProgress, true);
  assert.equal(memory.writes, 1);
});

test("request identity cannot be reused for a different objective or target set", async () => {
  const memory = makeMemoryGitHub();
  await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  const conflict = await reserveGithubNativePatchRequest({
    ...request({ objectiveSha256: "e".repeat(64) }), fetchImpl: memory.fetchImpl
  });
  assert.deepEqual(conflict, { ok: false, code: "request_id_conflict" });
});

test("prepared patch requests are replayable without another reservation", async () => {
  const memory = makeMemoryGitHub();
  await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  const finalized = await finalizeGithubNativePatchRequest({
    token: TOKEN, requestId: REQUEST_ID, artifactPath: ARTIFACT_PATH,
    artifactSha256: ARTIFACT_SHA, proposalId: PROPOSAL_ID,
    validationMode: "bounded_hunk_validate_only", fetchImpl: memory.fetchImpl
  });
  const repeated = await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  const loaded = await getGithubNativePatchRequest({ token: TOKEN, requestId: REQUEST_ID, fetchImpl: memory.fetchImpl });
  const repeatedFinalize = await finalizeGithubNativePatchRequest({
    token: TOKEN, requestId: REQUEST_ID, artifactPath: ARTIFACT_PATH,
    artifactSha256: ARTIFACT_SHA, proposalId: PROPOSAL_ID,
    validationMode: "bounded_hunk_validate_only", fetchImpl: memory.fetchImpl
  });
  assert.equal(finalized.ok, true);
  assert.equal(repeated.prepared, true);
  assert.equal(loaded.record.artifactSha256, ARTIFACT_SHA);
  assert.equal(repeatedFinalize.alreadyFinalized, true);
  assert.equal(memory.writes, 2);
});

test("finalization retries one transient GitHub Contents conflict after re-reading the request ledger", async () => {
  const memory = makeMemoryGitHub();
  await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  // Simulate another Contents API commit racing the finalization PUT.
  memory.conflictNextUpdate();
  const finalized = await finalizeGithubNativePatchRequest({
    token: TOKEN, requestId: REQUEST_ID, artifactPath: ARTIFACT_PATH,
    artifactSha256: ARTIFACT_SHA, proposalId: PROPOSAL_ID,
    validationMode: "bounded_hunk_validate_only", fetchImpl: memory.fetchImpl
  });
  const loaded = await getGithubNativePatchRequest({
    token: TOKEN, requestId: REQUEST_ID, fetchImpl: memory.fetchImpl
  });
  assert.equal(finalized.ok, true);
  assert.equal(finalized.alreadyFinalized, false);
  assert.equal(loaded.record.status, "prepared");
  assert.equal(loaded.record.artifactSha256, ARTIFACT_SHA);
  assert.equal(memory.writes, 2);
});

test("reservation exposes actionable GitHub permission and configuration failures", async () => {
  for (const [status, code] of [
    [401, "request_ledger_unauthorized"],
    [403, "request_ledger_forbidden_or_rate_limited"],
    [404, "request_ledger_repository_or_path_not_found"]
  ]) {
    const fetchImpl = async (_url, options = {}) => options.method === "GET"
      ? new Response("{}", { status: 404 })
      : new Response("{}", { status });
    const result = await reserveGithubNativePatchRequest({ ...request(), fetchImpl });
    assert.deepEqual(result, { ok: false, code });
  }
});

test("reservation retries a transient GitHub 5xx after confirming no record was created", async () => {
  let puts = 0;
  const memory = makeMemoryGitHub();
  const fetchImpl = async (url, options = {}) => {
    if (options.method === "PUT" && ++puts === 1) return new Response("{}", { status: 503 });
    return memory.fetchImpl(url, options);
  };
  const result = await reserveGithubNativePatchRequest({ ...request(), fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.reserved, true);
  assert.equal(result.recoveredAfterRetry, true);
  assert.equal(puts, 2);
});

test("reservation reconciles an ambiguous network failure when GitHub created the record", async () => {
  const memory = makeMemoryGitHub();
  let firstPut = true;
  const fetchImpl = async (url, options = {}) => {
    const result = await memory.fetchImpl(url, options);
    if (options.method === "PUT" && firstPut) {
      firstPut = false;
      throw new Error("connection closed after remote commit");
    }
    return result;
  };
  const result = await reserveGithubNativePatchRequest({ ...request(), fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.inProgress, true);
  assert.equal(memory.writes, 1);
});

test("failed requests remain terminal and cannot be silently retried", async () => {
  const memory = makeMemoryGitHub();
  await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  const failed = await failGithubNativePatchRequest({
    token: TOKEN, requestId: REQUEST_ID, failureCode: "ai_budget_exhausted",
    fetchImpl: memory.fetchImpl
  });
  const repeated = await reserveGithubNativePatchRequest({ ...request(), fetchImpl: memory.fetchImpl });
  assert.equal(failed.ok, true);
  assert.equal(repeated.failed, true);
  assert.equal(repeated.record.failureCode, "ai_budget_exhausted");
});


test("control-plane recovery request reservations persist schema-v2 lane metadata for one exact target", async () => {
  const memory = makeMemoryGitHub();
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const recoveryRequest = request({
    requestId: "e".repeat(64),
    lane: "control_plane_recovery",
    targetPaths: [targetPath]
  });
  const first = await reserveGithubNativePatchRequest({ ...recoveryRequest, fetchImpl: memory.fetchImpl });
  const second = await reserveGithubNativePatchRequest({ ...recoveryRequest, fetchImpl: memory.fetchImpl });
  const loaded = await getGithubNativePatchRequest({
    token: TOKEN, requestId: recoveryRequest.requestId, fetchImpl: memory.fetchImpl
  });
  assert.equal(first.ok, true);
  assert.equal(first.reserved, true);
  assert.equal(second.ok, true);
  assert.equal(second.inProgress, true);
  assert.equal(loaded.record.schemaVersion, 2);
  assert.equal(loaded.record.lane, "control_plane_recovery");
  assert.deepEqual(loaded.record.targetPaths, [targetPath]);
  assert.equal(memory.writes, 1);
  const multi = await reserveGithubNativePatchRequest({
    ...request({
      requestId: "f".repeat(64),
      lane: "control_plane_recovery",
      targetPaths: [targetPath, "scripts/intelligence-github-native-repair-runner.mjs"]
    }),
    fetchImpl: memory.fetchImpl
  });
  assert.equal(multi.ok, false);
  assert.equal(multi.code, "invalid_request_identity");
});
