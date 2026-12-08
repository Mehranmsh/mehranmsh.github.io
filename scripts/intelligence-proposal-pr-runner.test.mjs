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


test("ready PR reports the verified TAP count captured by the isolated test summary", () => {
  assert.ok(source.includes("const passedTestCount = testEvidence.summary.passed;"));
  assert.ok(source.includes('"- Test result: " + passedTestCount + " passed, 0 failed"'));
  assert.doesNotMatch(source, /passMatch/);
});

test("a failed isolated run can request one evidence-based retry and successful proposals create ready PRs", () => {
  assert.match(source, /planBoundedProposalRetry/);
  assert.match(source, /canRetryProposalRequest\(requestId\)/);
  assert.match(source, /retry\.requestId/);
  assert.match(source, /draft: false/);
  assert.match(source, /item\?\.state === "open" &&/);
  assert.doesNotMatch(source, /item\?\.state === "open" && item\?\.draft === true/);
  assert.match(source, /squash-merged automatically only when the verified bot-origin proposal/);
  assert.match(source, /Cloudflare Worker deployment is triggered only for configured main-branch runtime paths/);
  assert.doesNotMatch(source, /pulls\/[^"]+\/merge/);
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

test("runner applies verified version-two patch sets and publishes every changed file atomically", () => {
  assert.match(source, /applyValidatedPatchSetInMemory/);
  assert.match(source, /const multiFileArtifact = artifact\.schemaVersion === 2/);
  assert.match(source, /const appliedSet = applyValidatedPatchSetInMemory/);
  assert.match(source, /for \(const change of appliedChanges\)/);
  assert.match(source, /treeEntries\.push\(\{ path: change\.targetPath/);
  assert.match(source, /Changed paths:/);
  assert.match(workerSource, /artifact\.schemaVersion === 2/);
  assert.match(workerSource, /targetPaths:artifact\.targetPaths, files:artifact\.files/);
});


test("verified proposal PRs are auto-merged only after successful checks and immutable-base validation", () => {
  assert.match(source, /isEligibleForAutomaticProposalMerge/);
  assert.match(source, /check-runs\?filter=latest/);
  assert.match(source, /changedFiles\.length > 4/);
  assert.match(source, /changedFiles\.some\(file => !isAllowedPatchPath/);
  assert.match(source, /declaredPaths/);
  assert.match(source, /JSON\.stringify\(declaredPaths\) !== JSON\.stringify\(actualPaths\)/);
  assert.match(source, /parents\[0\]\?\.sha !== currentMainSha/);
  assert.match(source, /pulls\/" \+ pullRequest\.number \+ "\/merge/);
  assert.match(source, /merge_method: "squash"/);
  assert.match(source, /for \(let page = 1; page <= 67; page \+= 1\)/);
  assert.match(source, /pulls\?state=open&base=main&per_page=3&page=/);
  assert.match(source, /if \(pageItems\.length < 3\) break/);
  assert.doesNotMatch(source, /pulls\?state=open&base=main&per_page=100/);
});

test("proposal runner retries transient GET queue reads but never replays claim or completion writes", () => {
  assert.match(source, /const method = String\(options\.method \|\| "GET"\)\.toUpperCase\(\)/);
  assert.match(source, /const maxAttempts = method === "GET" \? 3 : 1/);
  assert.match(source, /method !== "GET" \|\| response\.status < 500 \|\| attempt === maxAttempts/);
  assert.match(source, /method === "GET" &&/);
  assert.match(source, /Worker proposal API retry limit reached/);
});

test("proposal runner surfaces only allowlisted Worker queue failure diagnostics", () => {
  assert.match(source, /payload\?\.diagnostic\?\.stage/);
  assert.match(source, /payload\?\.diagnostic\?\.code/);
  assert.match(source, /diagnosticSuffix/);
  assert.match(source, /stage=\" \+ diagnosticStage \+ \" code=\" \+ diagnosticCode/);
});


test("auto-merge fetches completed check runs before evaluating eligibility", () => {
  const autoMergeSection = source.slice(source.indexOf("// A separate scheduled pass merges"));
  const checksIndex = autoMergeSection.indexOf('const checks = await gh("/repos/" + repository + "/commits/" + pullRequest.head.sha + "/check-runs?filter=latest")');
  const eligibilityIndex = autoMergeSection.indexOf("if (!isEligibleForAutomaticProposalMerge({");
  assert.ok(checksIndex >= 0, "check runs must be fetched");
  assert.ok(eligibilityIndex > checksIndex, "eligibility must be evaluated only after check runs are available");
  assert.doesNotMatch(autoMergeSection, /const eligible = isEligibleForAutomaticProposalMerge/);
});

test("proposal runner pins proposal and auto-merge checks to the actual checked-out main commit", () => {
  assert.match(source, /currentMainSha = run\("git", \["rev-parse", "HEAD"\]\)\.toLowerCase\(\)/);
  assert.doesNotMatch(source, /const currentMainSha = String\(process\.env\.GITHUB_SHA/);
  assert.match(source, /ref: main/);
});

 
test("proposal runner validates checked-out SHA only after resolving it from git", () => {
  const assignment = source.indexOf('currentMainSha = run("git", ["rev-parse", "HEAD"]).toLowerCase()');
  const validation = source.indexOf('if (!/^[a-f0-9]{40}$/.test(currentMainSha))');
  assert.ok(assignment >= 0 && validation > assignment);
  assert.doesNotMatch(source.slice(0, assignment), /currentMainSha\)\s*\)\s*\{/);
});
