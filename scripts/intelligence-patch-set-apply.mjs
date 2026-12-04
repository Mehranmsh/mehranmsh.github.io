import { applyValidatedPatchInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

const MAX_FILES = 4;
const MAX_TOTAL_PATCH_BYTES = 32 * 1024;
const MAX_TOTAL_CHANGED_LINES = 240;

/**
 * Validate and apply a bounded multi-file proposal in memory.
 * No filesystem writes occur here. Callers must publish the complete returned
 * change set atomically only after every file validates and repository tests pass.
 */
export function applyValidatedPatchSetInMemory(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_input" };
  }
  const { baseSha, expectedBaseSha, summary, files } = input;
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) ||
      baseSha !== expectedBaseSha) return { ok: false, code: "stale_base_sha" };
  if (typeof summary !== "string" || summary.trim().length < 12 || summary.length > 500) {
    return { ok: false, code: "invalid_summary" };
  }
  if (!Array.isArray(files) || files.length < 2 || files.length > MAX_FILES) {
    return { ok: false, code: "invalid_file_count" };
  }

  const seen = new Set();
  const changes = [];
  let totalPatchBytes = 0;
  let totalChangedLines = 0;

  for (const file of files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        !isAllowedPatchPath(file.targetPath) || seen.has(file.targetPath)) {
      return { ok: false, code: "invalid_or_duplicate_path" };
    }
    seen.add(file.targetPath);
    if (typeof file.diff !== "string") return { ok: false, code: "invalid_patch" };
    totalPatchBytes += new TextEncoder().encode(file.diff).byteLength;
    if (totalPatchBytes > MAX_TOTAL_PATCH_BYTES) return { ok: false, code: "total_patch_size_invalid" };

    const applied = applyValidatedPatchInMemory({
      baseSha,
      expectedBaseSha,
      source: file.source,
      targetPath: file.targetPath,
      summary,
      diff: file.diff
    });
    if (!applied.ok) return { ok: false, code: "file_patch_rejected", targetPath: file.targetPath, reason: applied.code };
    totalChangedLines += applied.additions + applied.deletions;
    if (totalChangedLines > MAX_TOTAL_CHANGED_LINES) return { ok: false, code: "total_change_limit_exceeded" };
    changes.push({
      targetPath: file.targetPath,
      content: applied.content,
      additions: applied.additions,
      deletions: applied.deletions
    });
  }

  return {
    ok: true,
    baseSha,
    changes,
    fileCount: changes.length,
    additions: changes.reduce((sum, item) => sum + item.additions, 0),
    deletions: changes.reduce((sum, item) => sum + item.deletions, 0),
    totalPatchBytes,
    mode: "in_memory_atomic_change_set"
  };
}

export const INTELLIGENCE_MULTI_FILE_PATCH_LIMITS = Object.freeze({
  maxFiles: MAX_FILES,
  maxTotalPatchBytes: MAX_TOTAL_PATCH_BYTES,
  maxTotalChangedLines: MAX_TOTAL_CHANGED_LINES
});
