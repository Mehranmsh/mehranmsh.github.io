import { isAllowedPatchPath, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const MAX_CREATE_FILE_BYTES = 32 * 1024;
const HASH = /^[a-f0-9]{64}$/;

function fail(code) {
  return { ok: false, code };
}

/**
 * Validate a proposed, deterministic text-file creation against the immutable
 * diagnostic reference. This contract deliberately excludes CSS, HTML, media,
 * binary assets, tests, and arbitrary files until dedicated validators exist.
 * Filesystem absence and symlink checks are enforced by the runner at apply time.
 */
export function validateCreateFileProposal(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid_input");
  const {
    baseSha, expectedBaseSha, targetPath, content,
    ownerPath, ownerSha256, referenceSource, referenceTag,
    referenceAttribute, referenceIndex
  } = input;

  if (typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha) ||
      typeof expectedBaseSha !== "string" || baseSha !== expectedBaseSha) {
    return fail("stale_base_sha");
  }
  if (!isAllowedPatchPath(targetPath) || isTestSourcePath(targetPath) ||
      !/\.(?:mjs|js)$/i.test(targetPath)) return fail("create_path_not_allowed");
  if (typeof ownerPath !== "string" || !isAllowedPatchPath(ownerPath) ||
      isTestSourcePath(ownerPath) || !/\.html?$/i.test(ownerPath)) {
    return fail("reference_owner_path_invalid");
  }
  if (typeof ownerSha256 !== "string" || !HASH.test(ownerSha256)) return fail("reference_owner_hash_invalid");
  if (typeof referenceSource !== "string" || !referenceSource.trim() ||
      referenceSource.length > 240 || /[\u0000-\u0020?#\\\\]/.test(referenceSource) ||
      /^[a-z][a-z0-9+.-]*:/i.test(referenceSource) || referenceSource.startsWith("/")) {
    return fail("reference_source_invalid");
  }
  if (referenceTag !== "script" || referenceAttribute !== "src" ||
      !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 || referenceIndex > 10000) {
    return fail("reference_identity_invalid");
  }
  const resolvedSegments = ownerPath.split("/").slice(0, -1);
  for (const segment of referenceSource.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!resolvedSegments.length) return fail("reference_path_escapes_repository");
      resolvedSegments.pop();
    } else {
      if (!/^[A-Za-z0-9_.-]+$/.test(segment)) return fail("reference_source_invalid");
      resolvedSegments.push(segment);
    }
  }
  if (resolvedSegments.join("/") !== targetPath) return fail("reference_target_mismatch");
  if (typeof content !== "string" || !content.trim() ||
      new TextEncoder().encode(content).byteLength > MAX_CREATE_FILE_BYTES ||
      content.includes("\u0000") || content.includes("\r")) {
    return fail("create_content_invalid");
  }
  return {
    ok: true, mode: "create_file_validate_only", baseSha, targetPath, ownerPath,
    ownerSha256, referenceSource, referenceTag, referenceAttribute,
    referenceIndex, content, contentBytes: new TextEncoder().encode(content).byteLength
  };
}
