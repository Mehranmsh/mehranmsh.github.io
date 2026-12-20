import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";

/** Build one all-or-nothing deterministic proposal for 2–240 files sharing one rule. */
export function buildDeterministicRepairBatch({ ruleId, baseSha, files } = {}) {
  if (!Array.isArray(files) || files.length < 2 || files.length > 240) {
    return { ok: false, code: "invalid_batch_file_count" };
  }
  const seen = new Set();
  const proposals = [];
  for (const file of files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        typeof file.targetPath !== "string" || seen.has(file.targetPath)) {
      return { ok: false, code: "invalid_or_duplicate_batch_target" };
    }
    seen.add(file.targetPath);
    const proposal = buildDeterministicRepairPatch({
      ruleId, baseSha, targetPath: file.targetPath, source: file.source
    });
    if (!proposal.ok) return { ok: false, code: proposal.code, targetPath: file.targetPath };
    proposals.push(proposal);
  }
  return {
    ok: true, mode: "deterministic_no_ai_atomic_batch", baseSha, ruleId,
    summary: "Apply the same deterministic repair rule to " + proposals.length + " independently validated source files.",
    files: proposals.map(({ targetPath, diff, summary }) => ({ targetPath, diff, summary }))
  };
}
