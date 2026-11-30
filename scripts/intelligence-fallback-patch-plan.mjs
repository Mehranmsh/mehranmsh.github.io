const SELF_REPAIR_MISSION = /self[- ]repair(?: cycle)?/i;
const SHA = /^[a-f0-9]{40}$/;

export function buildFallbackPatchProposalTask({ mission, baseSha, automatic = false } = {}) {
  if (automatic !== true || typeof mission !== "string" || !SELF_REPAIR_MISSION.test(mission) ||
      typeof baseSha !== "string" || !SHA.test(baseSha)) return null;

  return {
    taskId: "fallback-patch-proposal",
    title: "Propose one evidence-based self-repair patch",
    description: "Use the sanitized failure evidence in the owner mission to propose one bounded change to the deterministic remediation classifier. If the evidence does not establish a specific defect, do not invent a fix; return insufficient evidence.",
    actionType: "propose_code_patch",
    objective: "Inspect the sanitized self-repair failure evidence in this mission and propose at most one focused, evidence-supported improvement to scripts/intelligence-remediation-planner.mjs. Add or refine only a safe failure fingerprint/root-cause classification and a regression test when the observed evidence supports it. Preserve insufficient_evidence for unknown failures. Do not change permissions, secrets, authentication, security policy, workflows, deployment, wallet, transactions, or user data.",
    baseSha,
    targetPath: "scripts/intelligence-remediation-planner.mjs",
    dependsOn: []
  };
}
