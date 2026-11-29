import { validatePatchProposal } from "./intelligence-patch-policy.mjs";

/**
 * Apply one policy-validated hunk in memory. The caller must provide the exact
 * source from the immutable base commit. This helper never touches a filesystem.
 */
export function applyValidatedPatchInMemory(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, code: "invalid_input" };
  const { baseSha, expectedBaseSha, source, targetPath, summary, diff } = input;
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) ||
      baseSha !== expectedBaseSha) return { ok: false, code: "stale_base_sha" };
  if (typeof source !== "string" || !source.endsWith("\n") ||
      new TextEncoder().encode(source).byteLength > 128 * 1024) return { ok: false, code: "invalid_source" };
  const validated = validatePatchProposal({ baseSha, targetPaths: [targetPath], summary, diff });
  if (!validated.ok) return validated;

  const sourceLines = source.slice(0, -1).split("\n");
  if (sourceLines.length > 20000) return { ok: false, code: "invalid_source" };
  const patchLines = validated.hunkLines;
  let outputLines;

  if (validated.mode === "append_only_test") {
    if (validated.deletions !== 0 || validated.contextLines !== 0 ||
        validated.oldCount !== 0 || validated.oldStart !== sourceLines.length ||
        validated.newStart !== sourceLines.length + 1 ||
        patchLines.some(line => !line.startsWith("+"))) {
      return { ok: false, code: "patch_not_appended_at_eof" };
    }
    outputLines = [...sourceLines, ...patchLines.map(line => line.slice(1))];
  } else {
    if (validated.newStart !== validated.oldStart) return { ok: false, code: "hunk_position_mismatch" };
    if (validated.oldCount !== validated.deletions + validated.contextLines ||
        validated.newCount !== validated.additions + validated.contextLines ||
        validated.oldStart < 1 || validated.oldStart - 1 + validated.oldCount > sourceLines.length) {
      return { ok: false, code: "hunk_range_invalid" };
    }
    const before = sourceLines.slice(0, validated.oldStart - 1);
    const after = sourceLines.slice(validated.oldStart - 1 + validated.oldCount);
    const replacement = [];
    let sourceOffset = validated.oldStart - 1;
    for (const line of patchLines) {
      const marker = line[0];
      const value = line.slice(1);
      if (marker === " ") {
        if (sourceLines[sourceOffset] !== value) return { ok: false, code: "hunk_context_mismatch" };
        replacement.push(value);
        sourceOffset++;
      } else if (marker === "-") {
        if (sourceLines[sourceOffset] !== value) return { ok: false, code: "hunk_source_mismatch" };
        sourceOffset++;
      } else if (marker === "+") {
        replacement.push(value);
      } else {
        return { ok: false, code: "invalid_hunk_line" };
      }
    }
    if (sourceOffset !== validated.oldStart - 1 + validated.oldCount) {
      return { ok: false, code: "hunk_range_invalid" };
    }
    outputLines = [...before, ...replacement, ...after];
  }

  return {
    ok: true,
    content: outputLines.join("\n") + "\n",
    targetPath, baseSha,
    additions: validated.additions,
    deletions: validated.deletions,
    mode: "in_memory_only"
  };
}

export { readBoundedResponse } from "./intelligence-bounded-response.mjs";
