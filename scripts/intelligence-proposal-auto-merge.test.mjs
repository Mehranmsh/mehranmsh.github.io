import assert from "node:assert/strict";
import test from "node:test";
import { isEligibleForAutomaticProposalMerge } from "./intelligence-proposal-auto-merge.mjs";

const repository = "Mehranmsh/mehranmsh.github.io";
const proposalId = "123e4567-e89b-42d3-a456-426614174000";
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const pullRequest = {
  user: { login: "github-actions[bot]" },
  state: "open",
  draft: false,
  title: "[INTELLIGENCE] Repair bounded runner retry",
  body: [
    "## Automated, bounded proposal",
    "- Source base: `" + baseSha + "`",
    "- Proposal: `" + proposalId + "`",
    "- Validation: isolated, network-disabled Node test container",
    "- Test result: 452 passed, 0 failed"
  ].join("\n"),
  base: { ref: "main", sha: baseSha },
  head: {
    ref: "intelligence/proposal-" + proposalId,
    sha: headSha,
    repo: { full_name: repository }
  }
};
const checkRuns = [
  { status: "completed", conclusion: "success" },
  { status: "completed", conclusion: "success" }
];
const input = { pullRequest, expectedBaseSha: baseSha, repository, checkRuns };

test("allows only a ready Intelligence proposal PR with all checks completed successfully", () => {
  assert.equal(isEligibleForAutomaticProposalMerge(input), true);
});

test("refuses auto-merge while checks are missing, pending, skipped, or failed", () => {
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, checkRuns: [] }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, checkRuns: [{ status: "in_progress", conclusion: null }] }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, checkRuns: [{ status: "completed", conclusion: "failure" }] }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, checkRuns: [{ status: "completed", conclusion: "skipped" }] }), false);
});

test("refuses drafts, stale bases, non-main PRs, foreign repositories, unmarked PRs, and non-bot authors", () => {
  assert.equal(isEligibleForAutomaticProposalMerge({
    ...input,
    pullRequest: { ...pullRequest, user: { login: "untrusted-user" } }
  }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, draft: true } }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, base: { ref: "main", sha: "c".repeat(40) } } }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, base: { ref: "release", sha: baseSha } } }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, head: { ...pullRequest.head, repo: { full_name: "untrusted/fork" } } } }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, body: "unmarked" } }), false);
  assert.equal(isEligibleForAutomaticProposalMerge({ ...input, pullRequest: { ...pullRequest, head: { ...pullRequest.head, ref: "feature/untrusted" } } }), false);
});
