const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isEligibleForAutomaticProposalMerge({
  pullRequest,
  expectedBaseSha,
  repository,
  checkRuns
} = {}) {
  if (!pullRequest || typeof pullRequest !== "object" ||
      !/^[a-f0-9]{40}$/.test(String(expectedBaseSha || "")) ||
      typeof repository !== "string" ||
      pullRequest.user?.login !== "github-actions[bot]" ||
      pullRequest.state !== "open" || pullRequest.draft === true ||
      pullRequest.base?.ref !== "main" || pullRequest.base?.sha !== expectedBaseSha ||
      pullRequest.head?.repo?.full_name !== repository ||
      !/^[a-f0-9]{40}$/.test(String(pullRequest.head?.sha || ""))) return false;

  const branchMatch = /^intelligence\/proposal-([0-9a-f-]{36})$/.exec(String(pullRequest.head?.ref || ""));
  if (!branchMatch || !UUID.test(branchMatch[1]) ||
      !String(pullRequest.title || "").startsWith("[INTELLIGENCE] ")) return false;

  const body = String(pullRequest.body || "");
  if (!body.includes("## Automated, bounded proposal") ||
      !body.includes("- Proposal: `" + branchMatch[1] + "`") ||
      !body.includes("- Source base: `" + expectedBaseSha + "`") ||
      !body.includes("- Validation: isolated, network-disabled Node test container") ||
      !/- Test result: [1-9][0-9]* passed, 0 failed/.test(body)) return false;

  if (!Array.isArray(checkRuns) || checkRuns.length === 0) return false;
  return checkRuns.every(run =>
    run && run.status === "completed" && run.conclusion === "success"
  );
}
