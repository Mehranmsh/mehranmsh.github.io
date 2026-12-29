import { createHash } from "node:crypto";
import { verifyPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";
import { getPrivatePatchArtifactPath } from "./intelligence-private-patch-store.mjs";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedUIAIPatchTarget, isAllowedTestAuthoringTarget, isAllowedControlPlaneRecoveryTarget } from "./intelligence-patch-policy.mjs";
import { sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";

const ENDPOINT = "/agent/v1/github-native/patch-proposals/generate";
const MAX_RESPONSE_BYTES = 48 * 1024;
const DEFERRED_HTTP = new Set([401, 403, 408, 425, 429, 500, 502, 503, 504]);
const DEFERRED_PROVIDER_CODES = new Set(["source_fetch_upstream_failed"]);

export function safeWorkerDiagnostic(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const output = {};
  for (const key of ["stage", "code", "reason", "provider", "model", "resultType", "responseType", "outputTextType", "errorName", "responseLength", "responseLimit", "jsonLength", "jsonLimit", "containsUnifiedDiffHeader", "startsWithJson", "startsWithCodeFence", "hasDiffField"]) {
    const item = value[key];
    if (typeof item === "string" && /^[A-Za-z0-9_.-]{1,120}$/.test(item)) output[key] = item;
  }
  if (Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599) {
    output.httpStatus = value.httpStatus;
  }
  if (Array.isArray(value.providerAttempts)) {
    output.providerAttempts = sanitizeIntelligenceProviderAttempts(value.providerAttempts);
  }
  if (Array.isArray(value.resultKeys)) {
    output.resultKeys = value.resultKeys
      .filter(item => typeof item === "string" && /^[A-Za-z0-9_]{1,48}$/.test(item))
      .slice(0, 12);
  }
  for (const key of ["responseLength", "responseLimit", "jsonLength", "jsonLimit", "outputTextLength"]) {
    const item = value[key];
    if (Number.isSafeInteger(item) && item >= 0 && item <= 10000000) output[key] = item;
  }
  for (const key of ["containsUnifiedDiffHeader", "startsWithJson", "startsWithCodeFence", "hasDiffField"]) {
    if (typeof value[key] === "boolean") output[key] = value[key];
  }
  if (value.shape && typeof value.shape === "object" && !Array.isArray(value.shape)) {
    const shape = {};
    if (typeof value.shape.reason === "string" && /^[a-z0-9_]{1,64}$/.test(value.shape.reason)) {
      shape.reason = value.shape.reason;
    }
    for (const key of ["lineCount", "additions", "deletions", "contexts", "blankPayloadLines", "metadataLines", "unprefixedPayloadLines"]) {
      const item = value.shape[key];
      if (Number.isSafeInteger(item) && item >= 0 && item <= 10000) shape[key] = item;
    }
    for (const key of ["exactPath", "thirdLineLooksLikeHunk"]) {
      if (typeof value.shape[key] === "boolean") shape[key] = value.shape[key];
    }
    if (Object.keys(shape).length) output.shape = shape;
  }
  if (typeof value.canonicalizerApplied === "boolean") output.canonicalizerApplied = value.canonicalizerApplied;
  return Object.keys(output).length ? output : null;
}

function fail(code, deferred = false, advanceRequestId = false, diagnostic = null) {
  return {
    ok: false, code, deferred, advanceRequestId,
    ...(diagnostic ? { diagnostic } : {})
  };
}

export function buildGithubNativeAIRequestId({ baseSha, objective, targetPaths, attempt = 0, lane = "repair", createFileEvidence, findingCode } = {}) {
  const safeAttempt = Number.isSafeInteger(attempt) && attempt >= 0 && attempt <= 10000 ? attempt : 0;
  const identityInput = {
    schemaVersion: 1,
    baseSha,
    objective: String(objective || "").trim(),
    targetPaths,
    attempt: safeAttempt,
    ...(lane !== "repair" ? { lane } : {}),
    ...(createFileEvidence ? { createFileEvidence } : {}),
    ...(typeof findingCode === "string" && !createFileEvidence ? { findingCode } : {})
  };
  const identity = JSON.stringify(identityInput);
  return createHash("sha256").update(identity, "utf8").digest("hex");
}

async function readBoundedJson(response) {
  const declared = Number(response.headers?.get?.("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    try { await response.body?.cancel(); } catch {}
    return null;
  }
  if (!response.body?.getReader) {
    try {
      const text = await response.text();
      return Buffer.byteLength(text, "utf8") <= MAX_RESPONSE_BYTES ? JSON.parse(text) : null;
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") throw error;
      return null;
    }
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    try { await reader.cancel(); } catch {}
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw error;
    return null;
  }
}

/**
 * Calls the authenticated Worker proposal endpoint. The Worker owns all AI
 * inference and quota reservation; this GitHub runner never reserves AI budget.
 */
export async function generateGithubNativeAIProposal({
  baseSha,
  objective,
  targetPaths,
  findingCode,
  createFileEvidence,
  attempt = 0,
  lane = "repair",
  env = process.env,
  fetchImpl = fetch,
  // Workers AI inference has no caller-controlled timeout in the Worker.
  // Give the Worker enough time to finish and persist its idempotent request
  // before the GitHub runner abandons the HTTP response.
  timeoutMs = 120000
} = {}) {
  if (lane === "control_plane_recovery" && !isAllowedControlPlaneRecoveryTarget(targetPaths?.[0])) {
    return fail("ai_patch_target_not_allowed");
  }
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || "")) ||
      typeof objective !== "string" || objective.trim().length < 12 || objective.length > 800 ||
      !Array.isArray(targetPaths) || targetPaths.length !== 1 ||
      !["repair", "test_authoring", "control_plane_recovery"].includes(lane) ||
      (lane === "control_plane_recovery" && !isAllowedControlPlaneRecoveryTarget(targetPaths[0])) ||
      (createFileEvidence !== undefined && !["html_script_target_missing", "css_asset_target_missing"].includes(findingCode)) ||
      (createFileEvidence !== undefined && (!createFileEvidence || typeof createFileEvidence !== "object" ||
        Array.isArray(createFileEvidence) ||
        !["ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceSource,referenceTag",
          "inlineStyleIndex,ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag",
          "ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag"].includes(Object.keys(createFileEvidence).sort().join(",")) ||
        typeof createFileEvidence.ownerPath !== "string" ||
        !/^[a-f0-9]{64}$/.test(String(createFileEvidence.ownerSha256 || "")) ||
        typeof createFileEvidence.referenceSource !== "string" ||
        !Number.isSafeInteger(createFileEvidence.referenceIndex) || createFileEvidence.referenceIndex < 1 ||
        (findingCode === "html_script_target_missing"
          ? (createFileEvidence.referenceTag !== "script" || createFileEvidence.referenceAttribute !== "src" ||
             createFileEvidence.referenceKind !== undefined || createFileEvidence.inlineStyleIndex !== undefined)
          : (createFileEvidence.referenceTag !== "css" || createFileEvidence.referenceAttribute !== "import" ||
             createFileEvidence.referenceKind !== "import" || !/\.css$/i.test(createFileEvidence.referenceSource) ||
             !/\.css$/i.test(targetPaths[0]) ||
             (/\.html?$/i.test(createFileEvidence.ownerPath)
               ? !Number.isSafeInteger(createFileEvidence.inlineStyleIndex) || createFileEvidence.inlineStyleIndex < 1
               : !/\.css$/i.test(createFileEvidence.ownerPath) || createFileEvidence.inlineStyleIndex !== undefined)))) ||
      !targetPaths.every(path => lane === "control_plane_recovery"
        ? isAllowedControlPlaneRecoveryTarget(path)
        : lane === "test_authoring"
          ? isAllowedTestAuthoringTarget(path)
          : isAllowedAIPatchTarget(path) ||
          (createFileEvidence?.referenceKind === "import" &&
            findingCode === "css_asset_target_missing" && /\.css$/i.test(path) && isAllowedPatchPath(path)) ||
          (["embedded_html_script_syntax_invalid", "html_control_accessible_name_missing"].includes(findingCode) &&
            /\.html?$/i.test(path) && isAllowedUIAIPatchTarget(path)) ||
          (findingCode === "css_structure_invalid" && /\.css$/i.test(path) &&
            /^(?:assets\/css|public\/css)\//i.test(path) && isAllowedUIAIPatchTarget(path))))) {
    return fail("ai_patch_request_out_of_scope");
  }
  const rawBase = typeof env?.MEHRAN_WORKER_BASE_URL === "string" ? env.MEHRAN_WORKER_BASE_URL.trim() : "";
  const token = typeof env?.MEHRAN_ORCHESTRATOR_TOKEN === "string" ? env.MEHRAN_ORCHESTRATOR_TOKEN.trim() : "";
  if (!rawBase || token.length < 40) return fail("ai_worker_not_configured", true);

  let base;
  try {
    base = new URL(rawBase);
    if (base.protocol !== "https:" || base.username || base.password ||
        base.search || base.hash || base.pathname !== "/") {
      return fail("ai_worker_url_invalid", true);
    }
  } catch {
    return fail("ai_worker_url_invalid", true);
  }

  const requestId = buildGithubNativeAIRequestId({ baseSha, objective, targetPaths, attempt, lane, createFileEvidence, findingCode });
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchImpl(new URL(ENDPOINT, base).toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: "Bearer " + token
      },
      body: JSON.stringify({ baseSha, ...(lane !== "repair" ? { lane } : {}), ...(findingCode ? { findingCode } : {}), requestId, objective: objective.trim(), targetPath: targetPaths[0], ...(createFileEvidence ? { createFileEvidence } : {}) }),
      signal
    });
  } catch (error) {
    const errorName = typeof error?.name === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(error.name)
      ? error.name
      : "UnknownError";
    // A timeout does not prove the Worker stopped processing. Keep the same
    // immutable request identity so a retry cannot launch duplicate inference.
    if (errorName === "TimeoutError" || errorName === "AbortError") {
      return fail("ai_worker_timeout", true, false, { errorName });
    }
    return fail("ai_worker_unreachable", true, false, { errorName });
  }

  let payload;
  try {
    payload = await readBoundedJson(response);
  } catch (error) {
    const errorName = typeof error?.name === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(error.name)
      ? error.name
      : "UnknownError";
    if (errorName === "TimeoutError" || errorName === "AbortError") {
      return fail("ai_worker_timeout", true, false, { errorName });
    }
    return fail("ai_worker_response_invalid");
  }
  if (!response.ok) {
    const providerCode = typeof payload?.error === "string"
      ? payload.error.match(/([a-z0-9_]{3,64})$/i)?.[1]?.toLowerCase()
      : "";
    const diagnostic = safeWorkerDiagnostic(payload?.diagnostic);
    if (DEFERRED_PROVIDER_CODES.has(providerCode)) {
      return fail(providerCode, true, true, diagnostic);
    }
    if (response.status === 409 && providerCode === "patch_request_in_progress") {
      return fail(providerCode, true, false, diagnostic);
    }
    if (response.status === 429 || providerCode === "ai_budget_exhausted") {
      return fail("ai_budget_exhausted", true, true, diagnostic);
    }
    if (DEFERRED_HTTP.has(response.status)) {
      return fail(providerCode || ("ai_worker_http_" + response.status), true, true, diagnostic);
    }
    return fail(providerCode || "ai_worker_request_rejected", false, false, diagnostic);
  }
  if (!payload || payload.success !== true || payload.ok !== true ||
      payload.requestId !== requestId || typeof payload.artifactPath !== "string" ||
      !/^[a-f0-9]{64}$/.test(String(payload.artifactSha256 || "")) ||
      !payload.artifact || typeof payload.artifact !== "object") {
    return fail("ai_worker_response_invalid");
  }

  let expectedArtifactPath;
  try { expectedArtifactPath = getPrivatePatchArtifactPath(payload.artifact); }
  catch { return fail("ai_patch_artifact_verification_failed"); }
  const verified = await verifyPatchArtifactRecord(payload.artifact, payload.artifactSha256);
  const createFileOperation = createFileEvidence !== undefined;
  if (!verified.ok || payload.artifactPath !== expectedArtifactPath ||
      payload.artifact.baseSha !== baseSha ||
      (createFileOperation
        ? (payload.artifact.schemaVersion !== 3 || payload.artifact.operation !== "create_file" ||
          payload.artifact.targetPath !== targetPaths[0] ||
          payload.artifact.createFile?.ownerPath !== createFileEvidence.ownerPath ||
          payload.artifact.createFile?.ownerSha256 !== createFileEvidence.ownerSha256 ||
          payload.artifact.createFile?.referenceSource !== createFileEvidence.referenceSource ||
          payload.artifact.createFile?.referenceTag !== createFileEvidence.referenceTag ||
          payload.artifact.createFile?.referenceAttribute !== createFileEvidence.referenceAttribute ||
          payload.artifact.createFile?.referenceIndex !== createFileEvidence.referenceIndex ||
          payload.artifact.createFile?.referenceKind !== createFileEvidence.referenceKind ||
          payload.artifact.createFile?.inlineStyleIndex !== createFileEvidence.inlineStyleIndex)
        : (lane === "control_plane_recovery"
          ? (payload.artifact.schemaVersion !== 4 || payload.artifact.lane !== "control_plane_recovery" || payload.artifact.targetPath !== targetPaths[0])
          : (payload.artifact.schemaVersion !== 1 || payload.artifact.targetPath !== targetPaths[0]))) ||
      verified.targetPaths.length !== 1 || verified.targetPaths[0] !== targetPaths[0]) {
    return fail("ai_patch_artifact_verification_failed");
  }
  return {
    ok: true,
    artifact: payload.artifact,
    artifactPath: payload.artifactPath,
    artifactSha256: payload.artifactSha256,
    verification: verified,
    requestId,
    mode: "worker_ai_generate_validate_only"
  };
}
