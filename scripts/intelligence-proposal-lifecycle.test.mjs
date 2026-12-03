import test from "node:test";
import assert from "node:assert/strict";
import {
  isSameIntelligenceProposalClaim,
  isIntelligenceProposalCompletionAlreadyApplied
} from "./intelligence-proposal-lifecycle.mjs";

test("a repeated claim from the same runner is idempotently recognized", () => {
  const claim = {status:"claimed",runner_run_id:"12345",attempts:1,max_attempts:3};
  assert.equal(isSameIntelligenceProposalClaim(claim,"12345"),true);
  assert.equal(isSameIntelligenceProposalClaim(claim,"67890"),false);
  assert.equal(isSameIntelligenceProposalClaim({...claim,status:"stored"},"12345"),false);
});

test("a repeated terminal completion from the same runner is idempotently recognized", () => {
  const completion = {status:"pull_request_created",runner_run_id:"12345"};
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied(completion,"12345","pull_request_created"),true);
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied(completion,"67890","pull_request_created"),false);
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied(completion,"12345","failed"),false);
});

test("a repeated retry completion requires matching runner, error and scheduled retry", () => {
  const completion = {
    status:"retry_wait",runner_run_id:"12345",last_error_code:"github_rate_limited",
    next_attempt_at:"2026-12-03 08:00:00"
  };
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied(completion,"12345","retry_wait","github_rate_limited"),true);
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied(completion,"12345","retry_wait","network_error"),false);
  assert.equal(isIntelligenceProposalCompletionAlreadyApplied({...completion,next_attempt_at:null},"12345","retry_wait","github_rate_limited"),false);
});
