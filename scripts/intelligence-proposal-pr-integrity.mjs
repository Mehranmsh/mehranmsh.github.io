export function isVerifiedExistingProposalReview({
  pullRequest,
  branchCommit,
  expectedTreeSha,
  expectedBaseSha,
  reviewBranch,
  repository
} = {}) {
  if (!pullRequest || typeof pullRequest !== "object" || !branchCommit || typeof branchCommit !== "object") return false;
  if (!/^[a-f0-9]{40}$/.test(String(expectedTreeSha || "")) ||
      !/^[a-f0-9]{40}$/.test(String(expectedBaseSha || "")) ||
      !/^[a-f0-9]{40}$/.test(String(branchCommit.sha || "")) ||
      !/^[A-Za-z0-9._/-]{1,200}$/.test(String(reviewBranch || "")) ||
      typeof repository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return false;

  const stateAllowed = pullRequest.state === "closed" ||
    (pullRequest.state === "open" && pullRequest.draft === true);
  return stateAllowed &&
    pullRequest.base?.ref === "main" &&
    pullRequest.head?.ref === reviewBranch &&
    pullRequest.head?.repo?.full_name === repository &&
    pullRequest.head?.sha === branchCommit.sha &&
    branchCommit.tree?.sha === expectedTreeSha &&
    Array.isArray(branchCommit.parents) &&
    branchCommit.parents[0]?.sha === expectedBaseSha;
}
