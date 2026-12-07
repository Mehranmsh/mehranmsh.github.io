/**
 * Bind repository-test and patch tasks to the immutable SHA supplied by the
 * trusted runner/server. Model-generated SHAs are untrusted and may be stale.
 */
export function bindTrustedIntelligenceMissionBaseSha(task, trustedBaseSha) {
  const normalized = task && typeof task === "object" && !Array.isArray(task)
    ? { ...task }
    : {};
  if (!["run_repository_tests", "propose_code_patch"].includes(normalized.actionType)) {
    delete normalized.baseSha;
    return normalized;
  }
  if (typeof trustedBaseSha === "string" && /^[a-f0-9]{40}$/i.test(trustedBaseSha)) {
    normalized.baseSha = trustedBaseSha.toLowerCase();
  } else {
    delete normalized.baseSha;
  }
  return normalized;
}
