import assert from "node:assert/strict";
import test from "node:test";
import { isVerifiedExistingProposalReview } from "./intelligence-proposal-pr-integrity.mjs";

const repository = "Mehranmsh/mehranmsh.github.io";
const reviewBranch = "intelligence/proposal-123e4567-e89b-42d3-a456-426614174000";
const baseSha = "a".repeat(40);
const branchSha = "b".repeat(40);
const treeSha = "c".repeat(40);
const pullRequest = {
  state: "open",
  draft: true,
  base: { ref: "main" },
  head: { ref: reviewBranch, sha: branchSha, repo: { full_name: repository } }
};
const branchCommit = { sha: branchSha, tree: { sha: treeSha }, parents: [{ sha: baseSha }] };
const input = { pullRequest, branchCommit, expectedTreeSha: treeSha, expectedBaseSha: baseSha, reviewBranch, repository };

test("accepts an existing draft PR only when its branch commit matches the verified patch tree and base", () => {
  assert.equal(isVerifiedExistingProposalReview(input), true);
});

test("rejects an existing PR whose head commit, tree, parent, branch, or repository differs", () => {
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, head: { ...pullRequest.head, sha: "d".repeat(40) } } }), false);
  assert.equal(isVerifiedExistingProposalReview({ ...input, branchCommit: { ...branchCommit, tree: { sha: "d".repeat(40) } } }), false);
  assert.equal(isVerifiedExistingProposalReview({ ...input, branchCommit: { ...branchCommit, parents: [{ sha: "d".repeat(40) }] } }), false);
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, head: { ...pullRequest.head, ref: "intelligence/other" } } }), false);
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, head: { ...pullRequest.head, repo: { full_name: "someone/else" } } } }), false);
});

test("an open ready-for-review PR or a closed review PR can be finalized after immutable tree verification", () => {
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, draft: false } }), true);
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, state: "closed", draft: false } }), true);
  assert.equal(isVerifiedExistingProposalReview({ ...input, pullRequest: { ...pullRequest, state: "open", draft: true } }), true);
});
