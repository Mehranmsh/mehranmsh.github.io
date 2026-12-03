import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./intelligence-proposal-pr-runner.mjs", import.meta.url), "utf8");
const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

test("proposal runner requires a unique verified TAP success before creating a review PR", () => {
  assert.match(source, /summarizeIntelligenceTestOutput/);
  assert.match(source, /if \(!testEvidence\.valid \|\| !testEvidence\.passed\)/);
  assert.ok(source.indexOf("if (!testEvidence.valid || !testEvidence.passed)") < source.indexOf('gh("/repos/" + repository + "/pulls", "POST"'));
  assert.match(source, /passedTestCount = testEvidence\.summary\.passed/);
});

test("proposal validation runs in a network-disabled, read-only, resource-bounded container", () => {
  assert.match(source, /"--network", "none"/);
  assert.match(source, /"--read-only"/);
  assert.match(source, /"--cap-drop", "ALL"/);
  assert.match(source, /"--memory", "768m"/);
  assert.match(source, /"--cpus", "1"/);
  assert.match(source, /node --check worker\.js && node --test --test-reporter=tap/);
});


test("draft PR reports the verified TAP count captured by the isolated test summary", () => {
  assert.ok(source.includes("const passedTestCount = testEvidence.summary.passed;"));
  assert.ok(source.includes('"- Test result: " + passedTestCount + " passed, 0 failed"'));
  assert.doesNotMatch(source, /passMatch/);
});

test("a failed isolated run can request only one evidence-based retry and never auto-merge", () => {
  assert.match(source, /planBoundedProposalRetry/);
  assert.match(source, /canRetryProposalRequest\(requestId\)/);
  assert.match(source, /retry\.requestId/);
  assert.match(source, /draft: true/);
  assert.match(source, /never merged or deployed automatically/);
  assert.doesNotMatch(source, /pulls\/[^"]+\/merge/);
});


test("worker reconciles lost claim and completion responses idempotently", () => {
  assert.ok(workerSource.includes("isSameIntelligenceProposalClaim(existingClaim,body.runId)"));
  assert.ok(workerSource.includes("isIntelligenceProposalCompletionAlreadyApplied("));
  assert.ok(workerSource.includes("alreadyClaimed:true"));
  assert.ok(workerSource.includes("alreadyCompleted:true"));
});

test("claim acquisition is one conditional database write and cannot be won by two runner IDs", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/claim" && method === "POST")');
  const end = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/complete" && method === "POST")', start);
  assert.ok(start >= 0 && end > start);
  const route = workerSource.slice(start, end);
  const updateAt = route.indexOf('UPDATE intelligence_patch_proposals SET status=\'claimed\'');
  const fallbackAt = route.indexOf('SELECT status,runner_run_id,attempts,max_attempts');
  assert.ok(updateAt >= 0 && fallbackAt > updateAt, "claim must be acquired atomically before any recovery read");
  assert.match(route, /WHERE proposal_id=\? AND attempts<max_attempts AND \(status='stored'/);
  assert.match(route, /status='claimed' AND claimed_at < datetime\('now','-15 minutes'\)/);
  assert.match(route, /isSameIntelligenceProposalClaim\(existingClaim,body\.runId\)/);
  assert.match(route, /runner_run_id=\?/);
});

test("completion recovery is bound to the exact runner and cannot finalize another runner's claim", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/complete" && method === "POST")');
  const end = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/artifact" && method === "GET")', start);
  assert.ok(start >= 0 && end > start);
  const route = workerSource.slice(start, end);
  assert.match(route, /WHERE proposal_id=\? AND status='claimed' AND runner_run_id=\?/);
  assert.match(route, /isIntelligenceProposalCompletionAlreadyApplied\(/);
  assert.match(route, /existingCompletion,body\.runId,body\.status/);
  assert.match(route, /alreadyCompleted:true/);
  assert.match(route, /attempts<max_attempts/);
});

test("proposal lifecycle keeps owner claims and runner-bound artifact completion isolated", () => {
  assert.ok(workerSource.includes('const configuredToken = ownerOrchestrationRoute'));
  assert.ok(workerSource.includes('(typeof env.MEHRAN_ORCHESTRATOR_TOKEN === "string" ? env.MEHRAN_ORCHESTRATOR_TOKEN : "")'));
  assert.ok(workerSource.includes("attempts=attempts+1,next_attempt_at=NULL WHERE proposal_id=? AND attempts<max_attempts"));
  assert.ok(workerSource.includes("SET status=?,next_attempt_at=CASE WHEN ?='retry_wait' THEN datetime('now','+'||?||' seconds') ELSE NULL END,last_error_code=?"));
  assert.ok(workerSource.includes("stored.status !== \"claimed\" || stored.runner_run_id !== runId"));
  assert.ok(workerSource.includes('!["pull_request_created","failed","retry_wait"].includes(body.status)'));
  assert.ok(workerSource.includes("attempts>=max_attempts"));
  assert.ok(workerSource.includes("datetime(p.next_attempt_at)<=datetime('now')"));
  assert.ok(source.includes("classifyProposalRunnerFailure(error)"));
  assert.ok(source.includes("claimAttempts < maxAttempts"));
  assert.ok(source.includes("retryAfterSeconds: 900"));
  assert.ok(source.includes('status: "retry_wait"'));
});

test("proposal runner can resume after branch creation or a lost draft-PR response", () => {
  const branchLookup = source.indexOf('gh(refPath)');
  const branchValidation = source.indexOf('Existing proposal branch does not match the verified base and patch tree.');
  const prLookup = source.indexOf('const existing = await gh("/repos/" + repository + "/pulls?state=all&head=');
  const prVerification = source.indexOf('isVerifiedExistingProposalReview({');
  const finalizeExisting = source.indexOf('status: "pull_request_created"');
  const createPr = source.indexOf('gh("/repos/" + repository + "/pulls", "POST"');
  assert.ok(prLookup >= 0 && branchLookup > prLookup);
  assert.ok(branchValidation > branchLookup);
  assert.ok(prVerification > branchLookup && finalizeExisting > prVerification);
  assert.ok(createPr > finalizeExisting);
  assert.match(source, /existingOpenPr \|\| existingClosedPr/);
  assert.match(source, /branchCommit\.tree\?\.sha !== tree\.sha/);
  assert.match(source, /branchCommit\.parents\?\.\[0\]\?\.sha !== baseSha/);
  assert.doesNotMatch(source, /git\\s+push\\s+--force|DELETE.*refs\/heads|git.*branch.*-D/i);
});

test("stale runner claims recover after lease expiry and exhausted claims become terminal", () => {
  const pendingStart = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/pending" && method === "GET")');
  const claimStart = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/claim" && method === "POST")', pendingStart);
  assert.ok(pendingStart >= 0 && claimStart > pendingStart);
  const pendingRoute = workerSource.slice(pendingStart, claimStart);
  const terminalizeAt = pendingRoute.indexOf("UPDATE intelligence_patch_proposals SET status='failed'");
  const selectAt = pendingRoute.indexOf("SELECT p.proposal_id");
  assert.ok(terminalizeAt >= 0 && selectAt > terminalizeAt, "exhausted stale claims must be terminalized before the pending queue is returned");
  assert.ok(pendingRoute.includes("SET status='failed',last_error_code='claim_lease_exhausted',next_attempt_at=NULL WHERE status='claimed' AND claimed_at < datetime('now','-15 minutes') AND attempts>=max_attempts"));
  assert.ok(pendingRoute.includes("p.status='claimed' AND p.claimed_at < datetime('now','-15 minutes') AND p.attempts<p.max_attempts"));
  assert.ok(pendingRoute.includes("datetime(p.next_attempt_at)<=datetime('now')"));
  const claimEnd = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/complete" && method === "POST")', claimStart);
  const claimRoute = workerSource.slice(claimStart, claimEnd);
  assert.ok(claimRoute.includes("WHERE proposal_id=? AND attempts<max_attempts AND"));
  assert.ok(claimRoute.includes("status='claimed' AND claimed_at < datetime('now','-15 minutes')"));
});
