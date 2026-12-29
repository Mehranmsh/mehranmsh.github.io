import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";
import { buildGithubNativeAIRequestId, generateGithubNativeAIProposal, safeWorkerDiagnostic } from "./intelligence-github-native-ai-transport.mjs";

const TOKEN = "t".repeat(48);
const BASE = "a".repeat(40);
const TARGET = "scripts/example.mjs";
const TEST_TARGET = "scripts/example.test.mjs";
const OBJECTIVE = "Repair the confirmed syntax issue in the target source file.";

async function validPayload({ lane = "repair", targetPath = TARGET, objective = OBJECTIVE, findingCode } = {}) {
  const artifact = await createPatchArtifactRecord({
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-12T00:00:00.000Z",
    baseSha: BASE,
    targetPaths: [targetPath],
    ...(lane === "control_plane_recovery" ? { lane } : {}),
    summary: "Correct the confirmed source syntax issue",
    diff: [
      "--- a/" + targetPath,
      "+++ b/" + targetPath,
      "@@ -1,1 +1,1 @@",
      "-export const value = 1;",
      "+export const value = 2;",
      ""
    ].join("\n")
  });
  assert.equal(artifact.ok, true);
  return {
    success: true, ok: true,
    requestId: buildGithubNativeAIRequestId({ baseSha: BASE, objective, targetPaths: [targetPath], lane, findingCode }),
    artifactPath: "patch-proposals/2026/12/123e4567-e89b-42d3-a456-426614174000.json",
    artifactSha256: artifact.artifactSha256,
    artifact: artifact.artifact
  };
}

test("only the scoped GitHub-native AI repair gate is enabled", () => {
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(config, /"MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED"\s*:\s*"true"/);
  assert.match(config, /"MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED"\s*:\s*"true"/);
});

test("request identity is stable for the same immutable repair mission", () => {
  const input = { baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET] };
  assert.equal(buildGithubNativeAIRequestId(input), buildGithubNativeAIRequestId(input));
  assert.notEqual(buildGithubNativeAIRequestId(input), buildGithubNativeAIRequestId({ ...input, attempt: 1 }));
  assert.notEqual(buildGithubNativeAIRequestId(input), buildGithubNativeAIRequestId({ ...input, lane: "test_authoring" }));
  assert.match(buildGithubNativeAIRequestId(input), /^[a-f0-9]{64}$/);
});

test("missing Worker configuration defers without making a network request", async () => {
  let calls = 0;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: {}, fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(result.ok, false);
  assert.equal(result.deferred, true);
  assert.equal(result.code, "ai_worker_not_configured");
  assert.equal(calls, 0);
});

test("rejects non-HTTPS Worker endpoints before sending credentials", async () => {
  let calls = 0;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "http://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(result.code, "ai_worker_url_invalid");
  assert.equal(result.deferred, true);
  assert.equal(calls, 0);
});

test("classifies request timeout separately and preserves idempotent request identity", async () => {
  for (const name of ["TimeoutError", "AbortError"]) {
    const result = await generateGithubNativeAIProposal({
      baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
      env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
      fetchImpl: async () => { const error = new Error("request timed out"); error.name = name; throw error; }
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "ai_worker_timeout");
    assert.equal(result.deferred, true);
    assert.equal(result.advanceRequestId, false);
    assert.deepEqual(result.diagnostic, { errorName: name });
  }
});

test("classifies a timeout while reading the Worker response body as a timeout", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(new ReadableStream({
      pull() {
        const error = new Error("response body timed out");
        error.name = "AbortError";
        throw error;
      }
    }), { status: 200, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_worker_timeout");
  assert.equal(result.deferred, true);
  assert.equal(result.advanceRequestId, false);
  assert.deepEqual(result.diagnostic, { errorName: "AbortError" });
});

test("classifies a network failure separately from request timeout", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { const error = new TypeError("fetch failed"); throw error; }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_worker_unreachable");
  assert.equal(result.deferred, true);
  assert.equal(result.advanceRequestId, false);
  assert.deepEqual(result.diagnostic, { errorName: "TypeError" });
});

test("posts only the bounded request and verifies the returned immutable artifact", async () => {
  const payload = await validPayload();
  let request;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example/", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.baseSha, BASE);
  assert.equal(result.artifact.targetPath, TARGET);
  assert.equal(request.url, "https://worker.example/agent/v1/github-native/patch-proposals/generate");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer " + TOKEN);
  const body = JSON.parse(request.options.body);
  assert.equal(body.baseSha, BASE);
  assert.equal(body.targetPath, TARGET);
  assert.equal(body.requestId, result.requestId);
});

test("preserves bounded Worker response-shape diagnostics without raw model output", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TEST_TARGET], lane: "test_authoring",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify({
      success: false,
      error: "GitHub-native patch generation rejected: model_output_invalid",
      diagnostic: {
        stage: "worker_response_extraction",
        provider: "cloudflare",
        model: "bounded-model",
        resultType: "object",
        resultKeys: ["response"],
        responseType: "undefined",
        responseLength: null,
        outputTextType: "undefined",
        outputTextLength: null,
        providerAttempts: [{
          provider: "cloudflare", reason: "quota_or_rate_limit", stage: "provider_request",
          status: 429, errorName: "RateLimitError", errorCode: "rate_limit_exceeded",
          errorMessage: "Bearer secret-token-must-never-appear"
        }],
        raw: "must not pass through",
        prompt: "must not pass through"
      }
    }), { status: 422, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "model_output_invalid");
  assert.deepEqual(result.diagnostic, {
    stage: "worker_response_extraction",
    provider: "cloudflare",
    model: "bounded-model",
    resultType: "object",
    resultKeys: ["response"],
    responseType: "undefined",
    outputTextType: "undefined",
    providerAttempts: [{
      provider: "cloudflare", reason: "quota_or_rate_limit", stage: "provider_request",
      status: 429, errorName: "RateLimitError", errorCode: "rate_limit_exceeded",
      errorMessage: "Bearer [redacted]", causeName: "", causeMessage: ""
    }]
  });
  assert.equal(Object.hasOwn(result.diagnostic, "raw"), false);
  assert.equal(Object.hasOwn(result.diagnostic, "prompt"), false);
});

test("preserves safe provider failure class when Worker has no provider-attempt details", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify({
      success: false,
      error: "GitHub-native patch generation rejected: model_request_failed",
      diagnostic: { stage: "patch_generation_provider", errorName: "TypeError" }
    }), { status: 502, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "model_request_failed");
  assert.equal(result.deferred, true);
  assert.equal(result.advanceRequestId, true);
  assert.deepEqual(result.diagnostic, {
    stage: "patch_generation_provider",
    errorName: "TypeError"
  });
  assert.equal(JSON.stringify(result.diagnostic).includes(TOKEN), false);
});

test("quota exhaustion is deferred and the caller can retain the mission", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify({
      success: false, error: "GitHub-native patch generation rejected: ai_budget_exhausted"
    }), { status: 429, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.deferred, true);
  assert.equal(result.advanceRequestId, true);
  assert.equal(result.code, "ai_budget_exhausted");
});

test("fails closed on an empty or malformed successful Worker response", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response("", { status: 200 })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_worker_response_invalid");
});

test("rejects an artifact whose digest or target does not match the request", async () => {
  const payload = await validPayload();
  payload.artifactSha256 = "f".repeat(64);
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TARGET],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200 })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_patch_artifact_verification_failed");
});

test("CSS create-file transport accepts exact inline HTML style-block evidence", async () => {
  const targetPath = "pages/theme.css";
  const createFileEvidence = {
    ownerPath: "pages/home.html", ownerSha256: "b".repeat(64),
    referenceSource: "./theme.css", referenceTag: "css",
    referenceAttribute: "import", referenceIndex: 1,
    referenceKind: "import", inlineStyleIndex: 2
  };
  const artifact = await createPatchArtifactRecord({
    operation: "create_file",
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-12T00:00:00.000Z",
    baseSha: BASE, targetPath,
    summary: "Create the exact missing inline stylesheet target",
    ...createFileEvidence,
    content: ".theme { color: blue; }"
  });
  assert.equal(artifact.ok, true);
  const payload = {
    success: true, ok: true,
    requestId: buildGithubNativeAIRequestId({
      baseSha: BASE, objective: OBJECTIVE, targetPaths: [targetPath],
      createFileEvidence
    }),
    artifactPath: "patch-proposals/2026/12/123e4567-e89b-42d3-a456-426614174000.json",
    artifactSha256: artifact.artifactSha256, artifact: artifact.artifact
  };
  let requestBody;
  const accepted = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [targetPath],
    findingCode: "css_asset_target_missing", createFileEvidence,
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify(payload), { status: 200 });
    }
  });
  assert.equal(accepted.ok, true);
  assert.equal(requestBody.createFileEvidence.inlineStyleIndex, 2);
  assert.equal(accepted.artifact.createFile.inlineStyleIndex, 2);

  const invalidEvidence = { ...createFileEvidence, inlineStyleIndex: 0 };
  let calls = 0;
  const denied = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [targetPath],
    findingCode: "css_asset_target_missing", createFileEvidence: invalidEvidence,
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(denied.code, "ai_patch_request_out_of_scope");
  assert.equal(calls, 0);
});

test("HTML repair transport requires the exact diagnosed embedded-script finding", async () => {
  let calls = 0;
  const env = { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN };
  const denied = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: ["pages/index.html"],
    env, fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(denied.code, "ai_patch_request_out_of_scope");
  assert.equal(calls, 0);

  const targetPath = "pages/index.html";
  const payload = await validPayload({ targetPath, findingCode: "embedded_html_script_syntax_invalid" });
  const accepted = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [targetPath],
    findingCode: "embedded_html_script_syntax_invalid",
    env, fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200 })
  });
  assert.equal(accepted.ok, true);
});

test("rejects protected control-plane targets before network access", async () => {
  let calls = 0;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: ["scripts/intelligence-github-native-repair-runner.mjs"],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(result.code, "ai_patch_request_out_of_scope");
  assert.equal(calls, 0);
});

test("allows an explicitly allowlisted JSON application target through the AI transport", async () => {
  const targetPath = "scripts/settings.json";
  const payload = await validPayload({ targetPath, objective: "Repair the confirmed invalid JSON syntax in the application settings file." });
  let request;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: "Repair the confirmed invalid JSON syntax in the application settings file.",
    targetPaths: [targetPath],
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.targetPath, targetPath);
  assert.equal(JSON.parse(request.options.body).targetPath, targetPath);
});

test("allows an explicitly allowlisted HTML page through the quota-gated repair transport", async () => {
  const targetPath = "pages/home.html";
  const payload = await validPayload({ targetPath, objective: "Repair the confirmed embedded JavaScript syntax error in this HTML page.", findingCode: "embedded_html_script_syntax_invalid" });
  let request;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE,
    objective: "Repair the confirmed embedded JavaScript syntax error in this HTML page.",
    targetPaths: [targetPath],
    findingCode: "embedded_html_script_syntax_invalid",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example/", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.targetPath, targetPath);
  assert.equal(JSON.parse(request.options.body).targetPath, targetPath);
});

test("test-authoring transport sends the explicit lane and verifies only its test target", async () => {
  const objective = "Add deterministic regression tests for the observed module contracts.";
  const payload = await validPayload({ lane: "test_authoring", targetPath: TEST_TARGET, objective });
  let request;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective, targetPaths: [TEST_TARGET], lane: "test_authoring",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example/", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.targetPath, TEST_TARGET);
  const body = JSON.parse(request.options.body);
  assert.equal(body.lane, "test_authoring");
  assert.equal(body.targetPath, TEST_TARGET);
  assert.equal(body.requestId, result.requestId);
});

test("test-authoring lane rejects production targets and ordinary repair rejects test files", async () => {
  for (const input of [
    { lane: "test_authoring", targetPath: "worker.js" },
    { lane: "repair", targetPath: TEST_TARGET }
  ]) {
    let calls = 0;
    const result = await generateGithubNativeAIProposal({
      baseSha: BASE, objective: OBJECTIVE, targetPaths: [input.targetPath], lane: input.lane,
      env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
      fetchImpl: async () => { calls++; throw new Error("must not call"); }
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "ai_patch_request_out_of_scope");
    assert.equal(calls, 0);
  }
});


test("safe Worker diagnostics retain diff structure without leaking generated content", () => {
  const diagnostic = safeWorkerDiagnostic({
    stage: "generated_test_contract",
    reason: "static_source_read_contract_required",
    responseLength: 2048,
    containsUnifiedDiffHeader: true,
    startsWithJson: false,
    startsWithCodeFence: true,
    hasDiffField: false,
    canonicalizerApplied: false,
    shape: {
      reason: "path_mismatch", lineCount: 9, exactPath: false,
      thirdLineLooksLikeHunk: true, additions: 5, deletions: 0,
      contexts: 0, blankPayloadLines: 1, metadataLines: 0, unprefixedPayloadLines: 1,
      rawDiff: "PRIVATE_CONTENT_MUST_NOT_ESCAPE"
    },
    rawResponse: "SECRET_RESPONSE_MUST_NOT_ESCAPE"
  });
  assert.deepEqual(diagnostic.shape, {
    reason: "path_mismatch", lineCount: 9, exactPath: false,
    thirdLineLooksLikeHunk: true, additions: 5, deletions: 0,
    contexts: 0, blankPayloadLines: 1, metadataLines: 0, unprefixedPayloadLines: 1
  });
  assert.equal(diagnostic.reason, "static_source_read_contract_required");
  assert.equal(diagnostic.responseLength, 2048);
  assert.equal(diagnostic.containsUnifiedDiffHeader, true);
  assert.equal(diagnostic.startsWithJson, false);
  assert.equal(diagnostic.startsWithCodeFence, true);
  assert.equal(diagnostic.hasDiffField, false);
  assert.equal(diagnostic.canonicalizerApplied, false);
  assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_CONTENT_MUST_NOT_ESCAPE|SECRET_RESPONSE_MUST_NOT_ESCAPE|rawDiff/);
});

test("preserves safe request-ledger finalization codes without exposing raw diagnostics", () => {
  const diagnostic = safeWorkerDiagnostic({
    stage: "patch_request_finalization",
    code: "request_ledger_conflict",
    raw: "PRIVATE_CONTENT_MUST_NOT_ESCAPE",
    detail: "Bearer secret-token-must-not-escape"
  });
  assert.deepEqual(diagnostic, {
    stage: "patch_request_finalization",
    code: "request_ledger_conflict"
  });
  const unsafe = safeWorkerDiagnostic({
    stage: "patch_request_finalization",
    code: "request_ledger_conflict\\nBearer secret"
  });
  assert.deepEqual(unsafe, { stage: "patch_request_finalization" });
  assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_CONTENT_MUST_NOT_ESCAPE|secret-token/);
});


test("retains only a bounded numeric private artifact HTTP status", () => {
  assert.deepEqual(safeWorkerDiagnostic({
    code: "artifact_write_failed",
    httpStatus: 403,
    responseBody: "secret provider payload"
  }), {
    code: "artifact_write_failed",
    httpStatus: 403
  });
  assert.deepEqual(safeWorkerDiagnostic({
    code: "artifact_write_failed",
    httpStatus: 999
  }), {
    code: "artifact_write_failed"
  });
});

test("accepts a verified schema-four artifact only for the explicit control-plane recovery lane", async () => {
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const payload = await validPayload({ lane: "control_plane_recovery", targetPath });
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [targetPath], lane: "control_plane_recovery",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => Response.json(payload)
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.schemaVersion, 4);
  assert.equal(result.artifact.lane, "control_plane_recovery");
  assert.equal(result.verification.lane, "control_plane_recovery");
});

test("recovery transport rejects a valid artifact bound to a different target path", async () => {
  const artifactTarget = "scripts/intelligence-github-native-queue.mjs";
  const requestedTarget = "scripts/intelligence-github-native-ai-transport.mjs";
  const payload = await validPayload({ lane: "control_plane_recovery", targetPath: artifactTarget });
  payload.requestId = buildGithubNativeAIRequestId({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [requestedTarget], lane: "control_plane_recovery"
  });
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [requestedTarget], lane: "control_plane_recovery",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => Response.json(payload)
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_patch_artifact_verification_failed");
});

test("recovery lane is part of request identity and only an allowlisted single target is sent", async () => {
  const recoveryTarget = "scripts/intelligence-github-native-queue.mjs";
  const recoveryId = buildGithubNativeAIRequestId({ baseSha: BASE, objective: OBJECTIVE, targetPaths: [recoveryTarget], lane: "control_plane_recovery" });
  assert.notEqual(recoveryId, buildGithubNativeAIRequestId({ baseSha: BASE, objective: OBJECTIVE, targetPaths: [recoveryTarget], lane: "repair" }));
  let sent;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [recoveryTarget], lane: "control_plane_recovery",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (_url, options) => { sent = JSON.parse(options.body); return Response.json({ ok: false, error: "test_stop" }, { status: 422 }); }
  });
  assert.equal(result.ok, false);
  assert.equal(sent.lane, "control_plane_recovery");
  assert.equal(sent.requestId, recoveryId);
  let calls = 0;
  const rejected = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: ["scripts/worker-auth.mjs"], lane: "control_plane_recovery",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(rejected.code, "ai_patch_target_not_allowed");
  assert.equal(calls, 0);
});


test("defers upstream source-fetch failures and advances the idempotent request attempt", async () => {
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: [TEST_TARGET], lane: "test_authoring",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify({
      success: false,
      error: "GitHub-native patch generation rejected: source_fetch_upstream_failed",
      diagnostic: { stage: "source_fetch", code: "source_fetch_upstream_failed" }
    }), { status: 422, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "source_fetch_upstream_failed");
  assert.equal(result.deferred, true);
  assert.equal(result.advanceRequestId, true);
  assert.deepEqual(result.diagnostic, { stage: "source_fetch", code: "source_fetch_upstream_failed" });
});


test("CSS structure repair transport forwards the exact finding identity to the Worker", async () => {
  const targetPath = "assets/css/theme.css";
  const objective = "Repair the verified malformed CSS declaration in this stylesheet.";
  const payload = await validPayload({ targetPath, objective, findingCode: "css_structure_invalid" });
  let sent;
  const result = await generateGithubNativeAIProposal({
    baseSha: BASE, objective, targetPaths: [targetPath], findingCode: "css_structure_invalid",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example/", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return new Response(JSON.stringify(payload), { status: 200 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(sent.findingCode, "css_structure_invalid");
  assert.equal(sent.requestId, result.requestId);
  assert.notEqual(
    buildGithubNativeAIRequestId({ baseSha: BASE, objective, targetPaths: [targetPath], findingCode: "css_structure_invalid" }),
    buildGithubNativeAIRequestId({ baseSha: BASE, objective, targetPaths: [targetPath], findingCode: "embedded_html_script_syntax_invalid" })
  );
});

test("CSS structure repair requires the diagnosed CSS source root", async () => {
  let calls = 0;
  const denied = await generateGithubNativeAIProposal({
    baseSha: BASE, objective: OBJECTIVE, targetPaths: ["pages/theme.css"],
    findingCode: "css_structure_invalid",
    env: { MEHRAN_WORKER_BASE_URL: "https://worker.example/", MEHRAN_ORCHESTRATOR_TOKEN: TOKEN },
    fetchImpl: async () => { calls++; throw new Error("must not call"); }
  });
  assert.equal(denied.code, "ai_patch_request_out_of_scope");
  assert.equal(calls, 0);
});
