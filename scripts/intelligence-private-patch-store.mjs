import { verifyPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";

const REPORTS_REPOSITORY = "Mehranmsh/mehran-intelligence-reports";
const API_ROOT = "https://api.github.com";
const MAX_ARTIFACT_BYTES = 40 * 1024;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fail(code, httpStatus = null) {
  return { stored: false, code, ...(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}) };
}

function encodeBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64Utf8(value) {
  const binary = atob(String(value || "").replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function getPrivatePatchArtifactPath(record) {
  if (!record || typeof record !== "object" || typeof record.createdAt !== "string" ||
      typeof record.proposalId !== "string" || !UUID_V4.test(record.proposalId)) {
    throw new TypeError("Invalid private patch artifact identity.");
  }
  const date = new Date(record.createdAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== record.createdAt) {
    throw new TypeError("Invalid private patch artifact timestamp.");
  }
  const year = date.toISOString().slice(0, 4);
  const month = date.toISOString().slice(5, 7);
  return `patch-proposals/${year}/${month}/${record.proposalId}.json`;
}

function headers(token, json = false) {
  return {
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "MEHRAN-INTELLIGENCE-Patch-Artifact-Store",
    ...(json ? { "Content-Type": "application/json" } : {})
  };
}

async function verifyExisting(response, expectedSha256, expectedPath = null) {
  let payload;
  try { payload = await response.json(); } catch { return fail("existing_artifact_unreadable"); }
  if (payload?.encoding !== "base64" || typeof payload.content !== "string") {
    return fail("existing_artifact_unreadable");
  }
  let existing;
  try {
    existing = JSON.parse(decodeBase64Utf8(payload.content));
  } catch {
    return fail("existing_artifact_invalid_json");
  }
  if (expectedPath) {
    let canonicalPath;
    try { canonicalPath = getPrivatePatchArtifactPath(existing); }
    catch { return fail("existing_artifact_invalid_json"); }
    if (canonicalPath !== expectedPath) return fail("artifact_path_mismatch");
  }
  const verified = await verifyPatchArtifactRecord(existing, expectedSha256);
  if (!verified.ok) return fail("artifact_id_conflict");
  return { stored: true, alreadyExists: true, path: payload.path, artifactSha256: expectedSha256 };
}

/**
 * Create-only storage in the private reports repository.
 * Existing proposal IDs are accepted only when their full digest matches.
 */
export async function storePrivatePatchArtifact({
  token,
  artifact,
  artifactSha256,
  fetchImpl = fetch
} = {}) {
  if (typeof token !== "string" || token.trim().length < 40) return fail("store_not_configured");
  const verified = await verifyPatchArtifactRecord(artifact, artifactSha256);
  if (!verified.ok) return fail("artifact_validation_failed");
  const serialized = JSON.stringify(artifact, null, 2) + "\n";
  if (new TextEncoder().encode(serialized).byteLength > MAX_ARTIFACT_BYTES) return fail("artifact_size_exceeded");

  const path = getPrivatePatchArtifactPath(artifact);
  const url = `${API_ROOT}/repos/${REPORTS_REPOSITORY}/contents/${path}`;
  const requestHeaders = headers(token.trim());
  let existing;
  try { existing = await fetchImpl(url, { method: "GET", headers: requestHeaders }); }
  catch { return fail("artifact_lookup_failed"); }
  if (existing.ok) {
    const verifiedExisting = await verifyExisting(existing, artifactSha256, path);
    return verifiedExisting.stored && verifiedExisting.path === path ? verifiedExisting : fail("artifact_id_conflict");
  }
  if (existing.status !== 404) return fail("artifact_lookup_failed", existing.status);

  const putArtifact = () => fetchImpl(url, {
    method: "PUT",
    headers: headers(token.trim(), true),
    body: JSON.stringify({
      message: `Store INTELLIGENCE patch proposal ${artifact.proposalId}`,
      content: encodeBase64Utf8(serialized)
    })
  });
  let write;
  try { write = await putArtifact(); }
  catch { return fail("artifact_write_failed"); }
  if (write.ok) {
    return { stored: true, alreadyExists: false, path, artifactSha256 };
  }
  // GitHub Contents writes can race with concurrent request-ledger/budget commits
  // on the same private repository. Re-read the exact path before deciding whether
  // the write was lost, already committed, or needs one bounded retry.
  const reconcileAmbiguousWrite = async response => {
    let current;
    try { current = await fetchImpl(url, { method: "GET", headers: requestHeaders }); }
    catch { return { stored: false, code: "artifact_lookup_failed" }; }
    if (current.ok) {
      const verifiedCurrent = await verifyExisting(current, artifactSha256, path);
      return verifiedCurrent.stored && verifiedCurrent.path === path
        ? verifiedCurrent : fail("artifact_id_conflict");
    }
    if (current.status !== 404) return fail("artifact_lookup_failed", current.status);
    return { stored: false, code: "artifact_not_found", httpStatus: 404,
      retryable: response.status === 409 || response.status === 408 ||
        [500, 502, 503, 504].includes(response.status) };
  };
  if (write.status === 409 || write.status === 422 || write.status === 408 ||
      [500, 502, 503, 504].includes(write.status)) {
    const reconciled = await reconcileAmbiguousWrite(write);
    if (reconciled.stored) return reconciled;
    if (reconciled.code !== "artifact_not_found") return reconciled;
    if (reconciled.retryable) {
      let retry;
      try { retry = await putArtifact(); }
      catch { return fail("artifact_write_failed"); }
      if (retry.ok) return { stored: true, alreadyExists: false, path, artifactSha256 };
      const afterRetry = await reconcileAmbiguousWrite(retry);
      if (afterRetry.stored) return afterRetry;
      if (afterRetry.code !== "artifact_not_found") return afterRetry;
      return fail("artifact_write_failed", retry.status);
    }
  }
  return fail("artifact_write_failed", write.status);
}

export async function verifyPrivatePatchArtifactAtPath({
  token,
  path,
  artifactSha256,
  fetchImpl = fetch
} = {}) {
  if (typeof token !== "string" || token.trim().length < 40 ||
      typeof path !== "string" || !/^patch-proposals\/\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/.test(path) ||
      typeof artifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(artifactSha256)) {
    return fail("invalid_artifact_lookup");
  }
  const url = `${API_ROOT}/repos/${REPORTS_REPOSITORY}/contents/${path}`;
  let response;
  try { response = await fetchImpl(url, { method: "GET", headers: headers(token.trim()) }); }
  catch { return fail("artifact_lookup_failed"); }
  if (response.status === 404) return fail("artifact_not_found");
  if (!response.ok) return fail("artifact_lookup_failed");
  const verified = await verifyExisting(response, artifactSha256, path);
  if (!verified.stored || verified.path !== path) return fail("artifact_id_conflict");
  return verified;
}


/**
 * Retrieve the exact private artifact only after path, schema, diff and envelope
 * digests have all been verified. The returned content remains proposal data.
 */
export async function getVerifiedPrivatePatchArtifactAtPath({
  token,
  path,
  artifactSha256,
  fetchImpl = fetch
} = {}) {
  if (typeof token !== "string" || token.trim().length < 40 ||
      typeof path !== "string" || !/^patch-proposals\/\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/.test(path) ||
      typeof artifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(artifactSha256)) {
    return { retrieved: false, code: "invalid_artifact_lookup" };
  }
  const url = `${API_ROOT}/repos/${REPORTS_REPOSITORY}/contents/${path}`;
  let response;
  try { response = await fetchImpl(url, { method: "GET", headers: headers(token.trim()) }); }
  catch { return { retrieved: false, code: "artifact_lookup_failed" }; }
  if (response.status === 404) return { retrieved: false, code: "artifact_not_found" };
  if (!response.ok) return { retrieved: false, code: "artifact_lookup_failed" };
  let payload;
  try { payload = await response.json(); }
  catch { return { retrieved: false, code: "artifact_unreadable" }; }
  if (payload?.encoding !== "base64" || payload.path !== path || typeof payload.content !== "string") {
    return { retrieved: false, code: "artifact_path_mismatch" };
  }
  let serialized;
  try { serialized = decodeBase64Utf8(payload.content); }
  catch { return { retrieved: false, code: "artifact_encoding_invalid" }; }
  if (new TextEncoder().encode(serialized).byteLength > MAX_ARTIFACT_BYTES) {
    return { retrieved: false, code: "artifact_size_exceeded" };
  }
  let artifact;
  try { artifact = JSON.parse(serialized); }
  catch { return { retrieved: false, code: "artifact_invalid_json" }; }
  let canonicalPath;
  try { canonicalPath = getPrivatePatchArtifactPath(artifact); }
  catch { return { retrieved: false, code: "artifact_path_mismatch" }; }
  if (canonicalPath !== path) return { retrieved: false, code: "artifact_path_mismatch" };
  const verified = await verifyPatchArtifactRecord(artifact, artifactSha256);
  if (!verified.ok) return { retrieved: false, code: "artifact_digest_mismatch" };
  return {
    retrieved: true,
    path,
    artifactSha256,
    artifact,
    verification: verified,
    mode: "verified_proposal_data_only"
  };
}

export const PRIVATE_PATCH_ARTIFACT_STORE_POLICY = Object.freeze({
  repository: REPORTS_REPOSITORY,
  pathPrefix: "patch-proposals/",
  createOnly: true,
  overwritesExisting: false,
  maxArtifactBytes: MAX_ARTIFACT_BYTES
});
