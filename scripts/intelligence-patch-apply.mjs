import { validatePatchProposal } from "./intelligence-patch-policy.mjs";
import { validateCreateFileProposal } from "./intelligence-create-file-contract.mjs";
/** Apply a validated one-file unified diff to an in-memory source snapshot only. */
export function applyValidatedPatchInMemory(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_input" };
  }
  const { baseSha, expectedBaseSha, source, targetPath, summary, diff, lane = "repair" } = input;
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) ||
      baseSha !== expectedBaseSha) {
    return { ok: false, code: "stale_base_sha" };
  }
  if (typeof source !== "string" || !source.trim() ||
      new TextEncoder().encode(source).byteLength > 128 * 1024) {
    return { ok: false, code: "invalid_source" };
  }
  const hasFinalNewline = source.endsWith("\n");
  const sourceLines = source.split("\n");
  const sourceLineCount = sourceLines.length - (hasFinalNewline ? 1 : 0);
  if (sourceLineCount > 20000) return { ok: false, code: "invalid_source" };

  const checked = validatePatchProposal({ baseSha, targetPaths: [targetPath], summary, diff }, { lane });
  if (!checked.ok) return checked;
  const patch = diff.slice(0, -1).split("\n");
  const src = hasFinalNewline ? sourceLines.slice(0, -1) : sourceLines;
  const newLines = [];
  let patchCursor = 2;
  let sourceCursor = 0;
  while (patchCursor < patch.length) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(patch[patchCursor++]);
    if (!h) return { ok: false, code: "invalid_hunk_header" };
    const oldCount = Number(h[2] ?? 1);
    const newCount = Number(h[4] ?? 1);
    const oldIndex = oldCount === 0 ? Number(h[1]) : Number(h[1]) - 1;
    if (oldIndex < sourceCursor || oldIndex > src.length) {
      return { ok: false, code: "hunk_position_out_of_range" };
    }
    newLines.push(...src.slice(sourceCursor, oldIndex));
    sourceCursor = oldIndex;
    let oldRemaining = oldCount;
    let newRemaining = newCount;
    while (oldRemaining > 0 || newRemaining > 0) {
      if (patchCursor >= patch.length) return { ok: false, code: "truncated_hunk" };
      const line = patch[patchCursor++];
      if (line.startsWith(" ")) {
        const value = line.slice(1);
        if (oldRemaining <= 0 || newRemaining <= 0 || src[sourceCursor] !== value) {
          return { ok: false, code: "context_mismatch" };
        }
        newLines.push(value);
        sourceCursor++;
        oldRemaining--;
        newRemaining--;
      } else if (line.startsWith("-")) {
        if (oldRemaining <= 0 || src[sourceCursor] !== line.slice(1)) {
          return { ok: false, code: "deletion_mismatch" };
        }
        sourceCursor++;
        oldRemaining--;
      } else if (line.startsWith("+")) {
        if (newRemaining <= 0) return { ok: false, code: "hunk_count_mismatch" };
        newLines.push(line.slice(1));
        newRemaining--;
      } else {
        return { ok: false, code: "invalid_hunk_line" };
      }
    }
  }
  newLines.push(...src.slice(sourceCursor));
  return {
    ok: true,
    content: newLines.join("\n") + (hasFinalNewline ? "\n" : ""),
    targetPath,
    baseSha,
    additions: checked.additions,
    deletions: checked.deletions,
    mode: "in_memory_only"
  };
}
export { readBoundedResponse } from "./intelligence-bounded-response.mjs";


/**
 * Apply a bounded multi-file proposal atomically in memory. No result is
 * returned as successful unless every target validates against the same base.
 */
export function applyValidatedPatchesInMemory(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_input" };
  }
  const { baseSha, expectedBaseSha, files, summary, lane = "repair" } = input;
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) ||
      baseSha !== expectedBaseSha) return { ok: false, code: "stale_base_sha" };
  if (lane !== "repair") return { ok: false, code: "invalid_patch_lane" };
  if (!Array.isArray(files) || files.length < 2 || files.length > 240) {
    return { ok: false, code: "invalid_file_count" };
  }
  const seen = new Set();
  const applied = [];
  let totalBytes = 0;
  let totalChanges = 0;
  for (const file of files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        typeof file.targetPath !== "string" || seen.has(file.targetPath)) {
      return { ok: false, code: "invalid_or_duplicate_path" };
    }
    seen.add(file.targetPath);
    const result = applyValidatedPatchInMemory({
      baseSha, expectedBaseSha, source: file.source,
      targetPath: file.targetPath, summary, diff: file.diff
    });
    if (!result.ok) return { ...result, targetPath: file.targetPath };
    totalBytes += new TextEncoder().encode(file.diff).byteLength;
    totalChanges += result.additions + result.deletions;
    if (totalBytes > 32 * 1024) return { ok: false, code: "total_patch_size_invalid" };
    if (totalChanges > 240) return { ok: false, code: "total_change_limit_exceeded" };
    applied.push({ targetPath: file.targetPath, content: result.content,
      additions: result.additions, deletions: result.deletions });
  }
  return { ok: true, files: applied, baseSha, mode: "in_memory_atomic" };
}


/**
 * Validate a create-only file operation against an immutable repository base.
 * This is intentionally in-memory: the runner must still enforce filesystem
 * absence, canonical paths, symlink rejection, and exclusive creation.
 */
export function applyValidatedCreateFileInMemory(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_input" };
  }
  const { baseSha, expectedBaseSha, proposal, existingPaths = [] } = input;
  if (typeof expectedBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(expectedBaseSha) ||
      baseSha !== expectedBaseSha) return { ok: false, code: "stale_base_sha" };
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
    return { ok: false, code: "invalid_create_file_proposal" };
  }
  if (!Array.isArray(existingPaths) || existingPaths.some(path => typeof path !== "string")) {
    return { ok: false, code: "existing_path_inventory_invalid" };
  }
  const targetPath = proposal.targetPath;
  if (existingPaths.includes(targetPath)) return { ok: false, code: "create_target_already_exists" };
  const validated = validateCreateFileProposal({
    ...proposal,
    baseSha,
    expectedBaseSha
  });
  if (!validated.ok) return validated;
  return {
    ok: true,
    operation: "create_file",
    targetPath: validated.targetPath,
    content: validated.content,
    baseSha,
    mode: "in_memory_create_only"
  };
}
