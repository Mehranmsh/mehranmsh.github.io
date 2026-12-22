import { isAllowedPatchPath, isAllowedControlPlaneRecoveryTarget } from "./intelligence-patch-policy.mjs";

const REPORTS_REPOSITORY = "Mehranmsh/mehran-intelligence-reports";
const API_ROOT = "https://api.github.com";
const REQUEST_ROOT = "github-native-patch-requests";
const REQUEST_ID = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function fail(code) { return { ok: false, code }; }
function encodeBase64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
function decodeBase64(value) {
  const binary = atob(String(value || "").replace(/\s/g, ""));
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(binary, character => character.charCodeAt(0))
  );
}
function requestPath(requestId) {
  return REQUEST_ROOT + "/" + requestId.slice(0, 2) + "/" + requestId + ".json";
}
function validInput(input) {
  const lane = input?.lane || "repair";
  const targetAllowed = lane === "repair"
    ? Array.isArray(input?.targetPaths) && input.targetPaths.every(isAllowedPatchPath)
    : lane === "control_plane_recovery" && Array.isArray(input?.targetPaths) &&
      input.targetPaths.length === 1 && input.targetPaths.every(isAllowedControlPlaneRecoveryTarget);
  return typeof input?.token === "string" && input.token.trim().length >= 40 &&
    typeof input.requestId === "string" && REQUEST_ID.test(input.requestId) &&
    typeof input.baseSha === "string" && SHA.test(input.baseSha) &&
    typeof input.objectiveSha256 === "string" && DIGEST.test(input.objectiveSha256) &&
    ["repair", "control_plane_recovery"].includes(lane) &&
    Array.isArray(input.targetPaths) && input.targetPaths.length >= 1 && input.targetPaths.length <= 4 &&
    new Set(input.targetPaths).size === input.targetPaths.length && targetAllowed;
}
function headers(token, json = false) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "MEHRAN-INTELLIGENCE-GitHub-native-patch-requests",
    ...(json ? { "Content-Type": "application/json" } : {})
  };
}
function validateRecord(record, requestId) {
  const lane = record?.schemaVersion === 2 ? record?.lane : "repair";
  const schemaValid = (record?.schemaVersion === 1 && record?.lane === undefined) ||
    (record?.schemaVersion === 2 && record?.lane === "control_plane_recovery");
  const targetAllowed = lane === "repair"
    ? Array.isArray(record?.targetPaths) && record.targetPaths.every(isAllowedPatchPath)
    : lane === "control_plane_recovery" && Array.isArray(record?.targetPaths) &&
      record.targetPaths.length === 1 && record.targetPaths.every(isAllowedControlPlaneRecoveryTarget);
  return Boolean(record && typeof record === "object" && !Array.isArray(record) &&
    schemaValid && targetAllowed && record.requestId === requestId &&
    SHA.test(record.baseSha || "") && DIGEST.test(record.objectiveSha256 || "") &&
    Array.isArray(record.targetPaths) && record.targetPaths.length >= 1 && record.targetPaths.length <= 4 &&
    new Set(record.targetPaths).size === record.targetPaths.length &&
    ["processing", "prepared", "failed"].includes(record.status) &&
    typeof record.createdAt === "string" && Number.isFinite(Date.parse(record.createdAt)) &&
    typeof record.updatedAt === "string" && Number.isFinite(Date.parse(record.updatedAt)) &&
    (record.artifactPath === null || /^patch-proposals\/\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f-]{36}\.json$/.test(record.artifactPath)) &&
    (record.artifactSha256 === null || DIGEST.test(record.artifactSha256)) &&
    (record.proposalId === null || /^[0-9a-f-]{36}$/.test(record.proposalId)) &&
    (record.validationMode === null || typeof record.validationMode === "string") &&
    (record.failureCode === null || /^[a-z0-9_]{1,64}$/.test(record.failureCode)));
}
async function readRecord({ token, requestId, fetchImpl }) {
  const path = requestPath(requestId);
  let response;
  try {
    response = await fetchImpl(API_ROOT + "/repos/" + REPORTS_REPOSITORY + "/contents/" + path, {
      method: "GET", headers: headers(token)
    });
  } catch { return fail("request_ledger_read_failed"); }
  if (response.status === 404) return { ok: true, exists: false, path };
  if (!response.ok) return fail("request_ledger_read_failed");
  let payload;
  try { payload = await response.json(); } catch { return fail("request_ledger_invalid_json"); }
  if (payload?.path !== path || payload?.encoding !== "base64" ||
      typeof payload.content !== "string" || typeof payload.sha !== "string") {
    return fail("request_ledger_invalid_envelope");
  }
  let record;
  try { record = JSON.parse(decodeBase64(payload.content)); }
  catch { return fail("request_ledger_invalid_json"); }
  if (!validateRecord(record, requestId)) return fail("request_ledger_invalid_record");
  return { ok: true, exists: true, path, sha: payload.sha, record };
}
async function writeRecord({ token, path, record, sha = null, fetchImpl, message }) {
  const serialized = JSON.stringify(record, null, 2) + "\n";
  if (new TextEncoder().encode(serialized).byteLength > 12000) return fail("request_ledger_size_exceeded");
  let response;
  try {
    response = await fetchImpl(API_ROOT + "/repos/" + REPORTS_REPOSITORY + "/contents/" + path, {
      method: "PUT",
      headers: headers(token, true),
      body: JSON.stringify({
        message,
        content: encodeBase64(serialized),
        ...(sha ? { sha } : {})
      })
    });
  } catch {
    return { ...fail("request_ledger_transport_error"), retryable: true };
  }
  if (!response.ok) {
    if (response.status === 409 || response.status === 422) return fail("request_ledger_conflict");
    if (response.status === 401) return fail("request_ledger_unauthorized");
    if (response.status === 403) return fail("request_ledger_forbidden_or_rate_limited");
    if (response.status === 404) return fail("request_ledger_repository_or_path_not_found");
    if (response.status === 429) return { ...fail("request_ledger_rate_limited"), retryable: true };
    if (response.status >= 500) return { ...fail("request_ledger_github_unavailable"), retryable: true };
    return fail("request_ledger_http_error");
  }
  return { ok: true };
}

export async function reserveGithubNativePatchRequest(input = {}) {
  const fetchImpl = input.fetchImpl || fetch;
  if (!validInput(input)) return fail("invalid_request_identity");
  const token = input.token.trim();
  const current = await readRecord({ token, requestId: input.requestId, fetchImpl });
  if (!current.ok) return current;
  if (current.exists) {
    const record = current.record;
    if (record.baseSha !== input.baseSha ||
        (record.lane || "repair") !== (input.lane || "repair") ||
        record.objectiveSha256 !== input.objectiveSha256 ||
        JSON.stringify(record.targetPaths) !== JSON.stringify(input.targetPaths)) {
      return fail("request_id_conflict");
    }
    if (record.status === "prepared") return { ok: true, reserved: false, prepared: true, record };
    if (record.status === "processing") return { ok: true, reserved: false, inProgress: true, record };
    return { ok: true, reserved: false, failed: true, record };
  }
  const timestamp = (input.now instanceof Date ? input.now : new Date(input.now || Date.now())).toISOString();
  const lane = input.lane || "repair";
  const record = {
    schemaVersion: lane === "control_plane_recovery" ? 2 : 1,
    ...(lane === "control_plane_recovery" ? { lane } : {}),
    requestId: input.requestId,
    baseSha: input.baseSha,
    objectiveSha256: input.objectiveSha256,
    targetPaths: [...input.targetPaths],
    status: "processing",
    createdAt: timestamp,
    updatedAt: timestamp,
    artifactPath: null,
    artifactSha256: null,
    proposalId: null,
    validationMode: null,
    failureCode: null
  };
  const written = await writeRecord({
    token, path: current.path, record, fetchImpl,
    message: "Reserve GitHub-native AI patch request " + input.requestId.slice(0, 12)
  });
  const matchingReservation = raced => Boolean(raced?.ok && raced.exists &&
    raced.record.baseSha === input.baseSha &&
    (raced.record.lane || "repair") === (input.lane || "repair") &&
    raced.record.objectiveSha256 === input.objectiveSha256 &&
    JSON.stringify(raced.record.targetPaths) === JSON.stringify(input.targetPaths));
  const classifyReservation = raced => raced.record.status === "prepared"
    ? { ok: true, reserved: false, prepared: true, record: raced.record }
    : raced.record.status === "processing"
      ? { ok: true, reserved: false, inProgress: true, record: raced.record }
      : { ok: true, reserved: false, failed: true, record: raced.record };

  if (!written.ok) {
    // A timed-out PUT may have reached GitHub. Always reconcile before retrying
    // so a successful create is never mistaken for a failed reservation.
    let raced = await readRecord({ token, requestId: input.requestId, fetchImpl });
    if (matchingReservation(raced)) return classifyReservation(raced);
    if (!raced.ok) return raced;
    if (written.code === "request_ledger_conflict") return written;

    if (written.retryable) {
      const retried = await writeRecord({
        token, path: current.path, record, fetchImpl,
        message: "Retry reservation for GitHub-native AI patch request " + input.requestId.slice(0, 12)
      });
      if (retried.ok) return { ok: true, reserved: true, record, recoveredAfterRetry: true };
      raced = await readRecord({ token, requestId: input.requestId, fetchImpl });
      if (matchingReservation(raced)) return classifyReservation(raced);
      if (!raced.ok) return raced;
      return retried;
    }
    return written;
  }
  return { ok: true, reserved: true, record };
}

export async function finalizeGithubNativePatchRequest(input = {}) {
  const fetchImpl = input.fetchImpl || fetch;
  if (typeof input.token !== "string" || input.token.trim().length < 40 ||
      typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId) ||
      typeof input.artifactPath !== "string" ||
      !/^patch-proposals\/\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f-]{36}\.json$/.test(input.artifactPath) ||
      typeof input.artifactSha256 !== "string" || !DIGEST.test(input.artifactSha256) ||
      typeof input.proposalId !== "string" || !/^[0-9a-f-]{36}$/.test(input.proposalId) ||
      typeof input.validationMode !== "string" || input.validationMode.length > 64) {
    return fail("invalid_request_finalization");
  }
  const token = input.token.trim();
  let current = await readRecord({ token, requestId: input.requestId, fetchImpl });
  if (!current.ok || !current.exists) return current.ok ? fail("request_ledger_not_found") : current;
  const timestamp = (input.now instanceof Date ? input.now : new Date(input.now || Date.now())).toISOString();

  // Artifact storage writes another commit to the same reports-repository branch
  // between reservation and finalization. A concurrent Contents API update can
  // therefore return 409 even though this request record is still processing.
  // Re-read and retry a small fixed number of times; never overwrite a changed
  // request identity or a terminal record.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (current.record.status === "prepared") {
      return current.record.artifactSha256 === input.artifactSha256 &&
        current.record.artifactPath === input.artifactPath
        ? { ok: true, alreadyFinalized: true, record: current.record }
        : fail("request_ledger_conflict");
    }
    if (current.record.status !== "processing") return fail("request_not_processing");
    const record = {
      ...current.record,
      status: "prepared",
      updatedAt: timestamp,
      artifactPath: input.artifactPath,
      artifactSha256: input.artifactSha256,
      proposalId: input.proposalId,
      validationMode: input.validationMode,
      failureCode: null
    };
    const written = await writeRecord({
      token, path: current.path, record, sha: current.sha, fetchImpl,
      message: "Finalize GitHub-native AI patch request " + input.requestId.slice(0, 12)
    });
    if (written.ok) return { ok: true, alreadyFinalized: false, record };
    if (written.code !== "request_ledger_conflict") return written;
    current = await readRecord({ token, requestId: input.requestId, fetchImpl });
    if (!current.ok || !current.exists) return current.ok ? fail("request_ledger_not_found") : current;
  }
  return fail("request_ledger_conflict");
}

export async function failGithubNativePatchRequest(input = {}) {
  const fetchImpl = input.fetchImpl || fetch;
  if (typeof input.token !== "string" || input.token.trim().length < 40 ||
      typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId)) {
    return fail("invalid_request_identity");
  }
  const token = input.token.trim();
  const current = await readRecord({ token, requestId: input.requestId, fetchImpl });
  if (!current.ok || !current.exists) return current.ok ? fail("request_ledger_not_found") : current;
  if (current.record.status === "failed") return { ok: true, alreadyFailed: true, record: current.record };
  if (current.record.status !== "processing") return fail("request_not_processing");
  const code = /^[a-z0-9_]{1,64}$/.test(String(input.failureCode || "")) ? input.failureCode : "generation_failed";
  const timestamp = (input.now instanceof Date ? input.now : new Date(input.now || Date.now())).toISOString();
  const record = { ...current.record, status: "failed", updatedAt: timestamp, failureCode: code };
  const written = await writeRecord({
    token, path: current.path, record, sha: current.sha, fetchImpl,
    message: "Fail GitHub-native AI patch request " + input.requestId.slice(0, 12)
  });
  return written.ok ? { ok: true, alreadyFailed: false, record } : written;
}

export async function getGithubNativePatchRequest({ token, requestId, fetchImpl = fetch } = {}) {
  if (typeof token !== "string" || token.trim().length < 40 ||
      typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return fail("invalid_request_identity");
  const current = await readRecord({ token: token.trim(), requestId, fetchImpl });
  if (!current.ok) return current;
  return current.exists ? { ok: true, record: current.record } : fail("request_ledger_not_found");
}

export const GITHUB_NATIVE_PATCH_REQUEST_STORE_POLICY = Object.freeze({
  repository: REPORTS_REPOSITORY,
  pathPrefix: REQUEST_ROOT + "/",
  idempotent: true,
  createOnlyReservation: true,
  retryProcessingRequests: false,
  databaseRequired: false
});
