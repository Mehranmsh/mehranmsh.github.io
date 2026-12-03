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


test("proposal lifecycle keeps owner claims and runner-bound artifact completion isolated", () => {
  assert.ok(workerSource.includes('const configuredToken = ownerOrchestrationRoute'));
  assert.ok(workerSource.includes('(typeof env.MEHRAN_ORCHESTRATOR_TOKEN === "string" ? env.MEHRAN_ORCHESTRATOR_TOKEN : "")'));
  assert.ok(workerSource.includes("UPDATE intelligence_patch_proposals SET status='claimed',runner_run_id=?,claimed_at=CURRENT_TIMESTAMP WHERE proposal_id=? AND (status='stored' OR (status='claimed' AND claimed_at < datetime('now','-15 minutes')))"));
  assert.ok(workerSource.includes("UPDATE intelligence_patch_proposals SET status=? WHERE proposal_id=? AND status='claimed' AND runner_run_id=?"));
  assert.ok(workerSource.includes("stored.status !== \"claimed\" || stored.runner_run_id !== runId"));
  assert.ok(workerSource.includes('!["pull_request_created","failed"].includes(body.status)'));
});
