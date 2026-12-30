import { generateCreateFileArtifact, generatePatchArtifact } from "./intelligence-patch-generation-service.mjs";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedUIAIPatchTarget, isAllowedTestAuthoringTarget, isAllowedControlPlaneRecoveryTarget } from "./intelligence-patch-policy.mjs";
import {
  getPrivatePatchArtifactPath,
  getVerifiedPrivatePatchArtifactAtPath,
  storePrivatePatchArtifact
} from "./intelligence-private-patch-store.mjs";
import {
  failGithubNativePatchRequest,
  finalizeGithubNativePatchRequest,
  reserveGithubNativePatchRequest
} from "./intelligence-github-native-patch-request-store.mjs";

const SHA = /^[a-f0-9]{40}$/;
const REQUEST_ID = /^[a-f0-9]{64}$/;

function fail(code, diagnostic = null) {
  return { ok: false, code, ...(diagnostic ? { diagnostic } : {}) };
}
async function digestText(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function validBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const hasFindingCode = Object.hasOwn(body, "findingCode");
  const baseKeys = Object.keys(body).filter(key => key !== "findingCode").sort().join(",");
  const single = baseKeys === "baseSha,objective,requestId,targetPath" || baseKeys === "baseSha,lane,objective,requestId,targetPath";
  const multi = baseKeys === "baseSha,objective,requestId,targetPaths";
  const createFile = baseKeys === "baseSha,createFileEvidence,objective,requestId,targetPath";
  if (!single && !multi && !createFile) return false;
  const paths = single || createFile ? [body.targetPath] : body.targetPaths;
  const laneValid = body.lane === undefined || body.lane === "test_authoring" || body.lane === "control_plane_recovery";
  const findingCodeValid = !hasFindingCode || [
    "embedded_html_script_syntax_invalid",
    "html_control_accessible_name_missing",
    "css_structure_invalid",
    "html_script_target_missing",
    "css_asset_target_missing"
  ].includes(body.findingCode);
  const evidence = body.createFileEvidence;
  const evidenceValid = !createFile || (
    evidence && typeof evidence === "object" && !Array.isArray(evidence) &&
    ["ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceSource,referenceTag",
      "inlineStyleIndex,ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag",
      "ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag"].includes(Object.keys(evidence).sort().join(",")) &&
    typeof evidence.ownerPath === "string" && /^[a-f0-9]{64}$/.test(String(evidence.ownerSha256 || "")) &&
    typeof evidence.referenceSource === "string" && typeof evidence.referenceTag === "string" &&
    typeof evidence.referenceAttribute === "string" && Number.isSafeInteger(evidence.referenceIndex) &&
    (evidence.referenceKind === "import"
      ? evidence.referenceTag === "css" && evidence.referenceAttribute === "import" &&
        /\.css$/i.test(evidence.referenceSource) && /\.css$/i.test(body.targetPath || "") &&
        (/\.html?$/i.test(evidence.ownerPath)
          ? Number.isSafeInteger(evidence.inlineStyleIndex) && evidence.inlineStyleIndex >= 1
          : /\.css$/i.test(evidence.ownerPath) && evidence.inlineStyleIndex === undefined)
      : evidence.referenceTag === "script" && evidence.referenceAttribute === "src" &&
        evidence.referenceKind === undefined && evidence.inlineStyleIndex === undefined)
  );
  return evidenceValid && laneValid && findingCodeValid && SHA.test(String(body.baseSha || "")) &&
    REQUEST_ID.test(String(body.requestId || "")) &&
    typeof body.objective === "string" &&
    body.objective.trim().length >= 12 && body.objective.length <= 800 &&
    Array.isArray(paths) && paths.length >= 1 && paths.length <= 4 &&
    (!multi || paths.length >= 2) &&
    new Set(paths).size === paths.length &&
    paths.every(path => typeof path === "string");
}

/**
 * Generate and privately persist a bounded patch using only GitHub Contents
 * storage and the quota-guarded Workers AI callback supplied by the Worker.
 * This module has no D1 binding or database dependency.
 */
export async function generateGithubNativePatchProposal({
  env,
  body,
  runAI,
  fetchImpl = fetch,
  now = () => new Date().toISOString()
} = {}) {
  if (!validBody(body)) return fail("invalid_patch_request");
  const token = typeof env?.MEHRAN_REPORTS_GITHUB_TOKEN === "string"
    ? env.MEHRAN_REPORTS_GITHUB_TOKEN : "";
  if (token.trim().length < 40) return fail("private_reports_store_unavailable");

  const targetPaths = Array.isArray(body.targetPaths) ? [...body.targetPaths] : [body.targetPath];
  const objective = body.objective.trim();
  const testAuthoring = body.lane === "test_authoring";
  const controlPlaneRecovery = body.lane === "control_plane_recovery";
  const createFileRequest = body.createFileEvidence !== undefined;
  const uiRepair = [
    "embedded_html_script_syntax_invalid",
    "html_control_accessible_name_missing",
    "css_structure_invalid"
  ].includes(body.findingCode);
  const isAllowedUiFindingTarget = path => {
    if (body.findingCode === "css_structure_invalid") {
      return /\.css$/i.test(path) &&
        /^(?:assets\/css|public\/css)\//i.test(path) &&
        isAllowedUIAIPatchTarget(path);
    }
    return /\.html?$/i.test(path) && isAllowedUIAIPatchTarget(path);
  };
  const targetAllowed = createFileRequest
    ? targetPaths.length === 1 && targetPaths.every(path =>
        body.createFileEvidence?.referenceKind === "import"
          ? isAllowedPatchPath(path) && /\.css$/i.test(path)
          : isAllowedAIPatchTarget(path))
    : (controlPlaneRecovery
      ? targetPaths.length === 1 && targetPaths.every(isAllowedControlPlaneRecoveryTarget)
      : testAuthoring
        ? targetPaths.length === 1 && targetPaths.every(isAllowedTestAuthoringTarget)
        : uiRepair
          ? targetPaths.every(isAllowedUiFindingTarget)
          : targetPaths.every(isAllowedAIPatchTarget));
  if (!targetAllowed) return fail(testAuthoring ? "test_authoring_target_not_allowed" : "ai_patch_target_not_allowed");
  const objectiveIdentity = createFileRequest
    ? JSON.stringify({ objective, createFileEvidence: body.createFileEvidence })
    : body.findingCode
      ? JSON.stringify({ objective, findingCode: body.findingCode })
      : objective;
  const objectiveSha256 = await digestText(`${body.lane || "repair"}\n${objectiveIdentity}`);
  const reservation = await reserveGithubNativePatchRequest({
    token, requestId: body.requestId, baseSha: body.baseSha,
    objectiveSha256, targetPaths, lane: body.lane === "control_plane_recovery" ? "control_plane_recovery" : "repair", fetchImpl, now: now()
  });
  if (!reservation.ok) return reservation;
  if (reservation.prepared) {
    const record = reservation.record;
    const retrieved = await getVerifiedPrivatePatchArtifactAtPath({
      token, path: record.artifactPath, artifactSha256: record.artifactSha256, fetchImpl
    });
    if (!retrieved.retrieved) return fail("prepared_artifact_retrieval_failed", { code: retrieved.code });
    return {
      ok: true, replayed: true, requestId: body.requestId,
      artifactPath: record.artifactPath, artifactSha256: record.artifactSha256,
      artifact: retrieved.artifact, mode: "prepared_request_replay"
    };
  }
  if (reservation.inProgress) return fail("patch_request_in_progress");
  if (reservation.failed) return fail(reservation.record.failureCode || "patch_request_failed");

  const allowAiFallback = env?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true" ||
    env?.MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED === "true";
  const guardedRunAI = async input => {
    const stillAllowed = createFileRequest
      ? targetPaths.length === 1 && targetPaths.every(path =>
          body.createFileEvidence?.referenceKind === "import"
            ? isAllowedPatchPath(path) && /\.css$/i.test(path)
            : isAllowedAIPatchTarget(path))
      : (controlPlaneRecovery
        ? targetPaths.length === 1 && targetPaths.every(isAllowedControlPlaneRecoveryTarget)
        : testAuthoring
          ? targetPaths.length === 1 && targetPaths.every(isAllowedTestAuthoringTarget)
          : uiRepair
            ? targetPaths.every(isAllowedUiFindingTarget)
            : targetPaths.every(isAllowedAIPatchTarget));
    if (!stillAllowed) return fail(testAuthoring ? "test_authoring_target_not_allowed" : "ai_patch_target_not_allowed");
    return runAI(input);
  };
  const generated = createFileRequest
    ? await generateCreateFileArtifact({
        env, baseSha: body.baseSha, objective, targetPath: targetPaths[0],
        createFileEvidence: body.createFileEvidence,
        runAI: guardedRunAI, fetchImpl, now
      })
    : await generatePatchArtifact({
        env,
        baseSha: body.baseSha,
        objective,
        targetPath: targetPaths[0],
        ...(Array.isArray(body.targetPaths) ? { targetPaths } : {}),
        allowAiFallback,
        allowTestAuthoring: testAuthoring,
        allowControlPlaneRecovery: controlPlaneRecovery,
        runAI: guardedRunAI,
        fetchImpl,
        now
      });
  if (!generated.ok) {
    await failGithubNativePatchRequest({
      token, requestId: body.requestId,
      failureCode: /^[a-z0-9_]{1,64}$/.test(String(generated.code || ""))
        ? generated.code : "patch_generation_failed",
      fetchImpl, now: now()
    });
    return generated;
  }

  const artifact = generated.artifact;
  let artifactPath;
  try { artifactPath = getPrivatePatchArtifactPath(artifact); }
  catch {
    await failGithubNativePatchRequest({ token, requestId: body.requestId, failureCode: "artifact_identity_invalid", fetchImpl, now: now() });
    return fail("artifact_identity_invalid");
  }
  const stored = await storePrivatePatchArtifact({
    token, artifact, artifactSha256: generated.artifactSha256, fetchImpl
  });
  if (!stored.stored) {
    await failGithubNativePatchRequest({
      token, requestId: body.requestId, failureCode: "private_artifact_store_failed",
      fetchImpl, now: now()
    });
    return fail("private_artifact_store_failed", {
      code: stored.code,
      ...(Number.isInteger(stored.httpStatus) ? { httpStatus: stored.httpStatus } : {})
    });
  }
  const finalized = await finalizeGithubNativePatchRequest({
    token, requestId: body.requestId, artifactPath,
    artifactSha256: generated.artifactSha256,
    proposalId: artifact.proposalId,
    validationMode: generated.validation?.mode || "unknown",
    fetchImpl, now: now()
  });
  if (!finalized.ok) return fail("request_finalization_failed", { code: finalized.code });

  return {
    ok: true, replayed: false, requestId: body.requestId,
    artifactPath, artifactSha256: generated.artifactSha256,
    artifact, validation: generated.validation,
    model: generated.model, provider: generated.provider, mode: generated.mode
  };
}

export const GITHUB_NATIVE_PATCH_GENERATION_POLICY = Object.freeze({
  databaseRequired: false,
  requestStore: "github_contents_api",
  artifactStore: "private_github_reports_repository",
  aiProvider: "cloudflare_workers_ai",
  aiBudgetStore: "private_github_reports_repository",
  aiInference: "complex_patch_requests_only",
  appliesChanges: false,
  createsBranches: false,
  createsPullRequests: false
});
