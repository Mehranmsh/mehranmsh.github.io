import { isAllowedPatchPath, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const MAX_CREATE_FILE_BYTES = 32 * 1024;
const HASH = /^[a-f0-9]{64}$/;

function fail(code) {
  return { ok: false, code };
}

/**
 * Validate a proposed, deterministic text-file creation against the immutable
 * diagnostic reference. CSS is limited to evidence-backed local @import targets;
 * HTML, media, binary assets, tests, and arbitrary files remain excluded.
 * Filesystem absence and symlink checks are enforced by the runner at apply time.
 */
export function validateCreateFileProposal(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid_input");
  const {
    baseSha, expectedBaseSha, targetPath, content,
    ownerPath, ownerSha256, referenceSource, referenceTag,
    referenceAttribute, referenceIndex, referenceKind, inlineStyleIndex
  } = input;

  if (typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha) ||
      typeof expectedBaseSha !== "string" || baseSha !== expectedBaseSha) {
    return fail("stale_base_sha");
  }
  // Classify CSS candidates by target extension too, so malformed CSS metadata
  // reaches reference-identity validation instead of path-extension rejection.
  const cssImport = referenceKind === "import" || (typeof targetPath === "string" && /\.css$/i.test(targetPath));
  if (!isAllowedPatchPath(targetPath) || isTestSourcePath(targetPath) ||
      !(cssImport ? /\.css$/i.test(targetPath) : /\.(?:mjs|js)$/i.test(targetPath))) {
    return fail("create_path_not_allowed");
  }
  if (typeof ownerPath !== "string" || !isAllowedPatchPath(ownerPath) ||
      isTestSourcePath(ownerPath) ||
      !(cssImport ? /\.(?:css|html?)$/i.test(ownerPath) : /\.html?$/i.test(ownerPath))) {
    return fail("reference_owner_path_invalid");
  }
  if (typeof ownerSha256 !== "string" || !HASH.test(ownerSha256)) return fail("reference_owner_hash_invalid");
  if (typeof referenceSource !== "string" || !referenceSource.trim() ||
      referenceSource.length > 240 || /[\u0000-\u0020?#\\\\]/.test(referenceSource) ||
      /^[a-z][a-z0-9+.-]*:/i.test(referenceSource) || referenceSource.startsWith("/")) {
    return fail("reference_source_invalid");
  }
  if (cssImport
      ? (referenceKind !== "import" || referenceTag !== "css" || referenceAttribute !== "import" ||
          !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 || referenceIndex > 10000 ||
          (inlineStyleIndex !== undefined &&
            (!Number.isSafeInteger(inlineStyleIndex) || inlineStyleIndex < 1 || inlineStyleIndex > 10000)) ||
          (/\.html?$/i.test(ownerPath) !== Number.isSafeInteger(inlineStyleIndex)))
      : (referenceTag !== "script" || referenceAttribute !== "src" ||
          !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 || referenceIndex > 10000 ||
          referenceKind !== undefined || inlineStyleIndex !== undefined)) {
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
  if (cssImport && (referenceSource.includes("%") ||
      !/\.css$/i.test(referenceSource) || /[?#]/.test(referenceSource))) {
    return fail("css_import_source_invalid");
  }
  if (typeof content !== "string" || !content.trim() ||
      new TextEncoder().encode(content).byteLength > MAX_CREATE_FILE_BYTES ||
      content.includes("\u0000") || content.includes("\r")) {
    return fail("create_content_invalid");
  }
  if (cssImport) {
    const css = content.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!css || !/[{}]/.test(css) || !/[A-Za-z_-][\w-]*\s*:[^;{}]+/.test(css) ||
        /@import\b|url\s*\(/i.test(css) ||
        /^\s*(?:\/\*[\s\S]*?\*\/\s*)*$/.test(content)) {
      return fail("css_content_not_implementable");
    }
  }
  return {
    ok: true, mode: "create_file_validate_only", baseSha, targetPath, ownerPath,
    ownerSha256, referenceSource, referenceTag, referenceAttribute,
    referenceIndex, ...(cssImport ? { referenceKind, ...(inlineStyleIndex !== undefined ? { inlineStyleIndex } : {}) } : {}),
    content, contentBytes: new TextEncoder().encode(content).byteLength
  };
}
