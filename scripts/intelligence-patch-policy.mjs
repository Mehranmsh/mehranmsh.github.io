const MAX_PATCH_BYTES = 8192;
const ALLOWED_PATCH_PATHS = Object.freeze([
  "scripts/intelligence-capabilities.test.mjs",
  "scripts/intelligence-bounded-response.mjs"
]);

function fail(code) {
  return { ok: false, code };
}

function parseCount(value) {
  if (value === undefined) return 1;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_PATCH_BYTES
    ? parsed
    : null;
}

function validLineNumber(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 1_000_000;
}

/**
 * Validate one bounded unified-diff hunk for one explicitly allowlisted file.
 * Production source edits are limited to the bounded-response utility; no
 * arbitrary paths, multi-file diffs, metadata operations, or binary patches.
 */
export function validatePatchProposal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid_input");
  const { baseSha, targetPaths, diff, summary } = input;
  if (typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) return fail("invalid_base_sha");
  if (typeof summary !== "string" || summary.trim().length < 12 || summary.length > 500) return fail("invalid_summary");
  if (!Array.isArray(targetPaths) || targetPaths.length !== 1) return fail("invalid_target_count");
  const targetPath = targetPaths[0];
  if (typeof targetPath !== "string" || !ALLOWED_PATCH_PATHS.includes(targetPath)) return fail("path_not_allowed");
  if (typeof diff !== "string" || diff.length < 20 || new TextEncoder().encode(diff).byteLength > MAX_PATCH_BYTES) return fail("patch_size_invalid");
  if (diff.includes("\u0000") || diff.includes("\r") || !diff.endsWith("\n")) return fail("patch_encoding_invalid");

  const lines = diff.slice(0, -1).split("\n");
  if (lines.length < 4) return fail("patch_structure_invalid");
  if (lines[0] !== `--- a/${targetPath}` || lines[1] !== `+++ b/${targetPath}`) return fail("patch_path_mismatch");
  if (lines.some((line) => /^(?:diff --git |GIT binary patch|Binary files |rename (?:from|to) |copy (?:from|to) |(?:old|new) mode |deleted file mode |new file mode |similarity index |dissimilarity index )/.test(line))) {
    return fail("unsupported_patch_feature");
  }

  let index = 2;
  let hunkCount = 0;
  let additions = 0;
  let deletions = 0;
  let contextLines = 0;
  let oldStart = null;
  let newStart = null;
  let oldCount = null;
  let newCount = null;
  const hunkLines = [];
  while (index < lines.length) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[index]);
    if (!match) return fail("invalid_hunk_header");
    hunkCount++;
    if (hunkCount > 1) return fail("multiple_hunks_not_allowed");
    if (!validLineNumber(match[1]) || !validLineNumber(match[3])) return fail("invalid_hunk_position");
    oldCount = parseCount(match[2]);
    newCount = parseCount(match[4]);
    oldStart = Number(match[1]);
    newStart = Number(match[3]);
    if (oldCount === null || newCount === null || (oldCount === 0 && newCount === 0)) return fail("invalid_hunk_counts");
    index++;
    let oldRemaining = oldCount;
    let newRemaining = newCount;
    while (oldRemaining > 0 || newRemaining > 0) {
      if (index >= lines.length) return fail("truncated_hunk");
      const line = lines[index++];
      if (line.startsWith(" ")) {
        oldRemaining--;
        newRemaining--;
        contextLines++;
      } else if (line.startsWith("-")) {
        oldRemaining--;
        deletions++;
      } else if (line.startsWith("+")) {
        newRemaining--;
        additions++;
      } else {
        return fail("invalid_hunk_line");
      }
      if (oldRemaining < 0 || newRemaining < 0) return fail("hunk_count_mismatch");
      hunkLines.push(line);
    }
  }

  if (hunkCount === 0 || (additions === 0 && deletions === 0)) return fail("empty_patch");
  if (targetPath === "scripts/intelligence-capabilities.test.mjs" && (deletions !== 0 || contextLines !== 0)) {
    return fail("test_patch_not_append_only");
  }
  return {
    ok: true, baseSha, targetPath,
    bytes: new TextEncoder().encode(diff).byteLength,
    additions, deletions, contextLines, hunkCount,
    oldStart, newStart, oldCount, newCount, hunkLines,
    mode: targetPath === "scripts/intelligence-capabilities.test.mjs" ? "append_only_test" : "single_hunk_source"
  };
}

export const PATCH_PROPOSAL_POLICY = Object.freeze({
  maxPatchBytes: MAX_PATCH_BYTES,
  allowedPaths: ALLOWED_PATCH_PATHS,
  sourcePatchPaths: Object.freeze(["scripts/intelligence-bounded-response.mjs"]),
  maxHunks: 1,
  appliesChanges: false,
  createsBranches: false,
  createsPullRequests: false
});
