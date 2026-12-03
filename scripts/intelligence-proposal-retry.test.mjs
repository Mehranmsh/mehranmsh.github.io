import test from "node:test";
import assert from "node:assert/strict";
import { planBoundedProposalRetry } from "./intelligence-proposal-retry.mjs";

const proposalId = "123e4567-e89b-42d3-a456-426614174000";
const base = "a".repeat(40);
const path = "scripts/example.mjs";
const failedTap = "# tests 13\n# pass 12\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 12.5";

test("plans one deterministic-id retry from confirmed isolated assertion failure", () => {
  const result = planBoundedProposalRetry({
    proposalId, baseSha: base, targetPath: path, exitCode: 1,
    stdout: "AssertionError: expected true\n" + failedTap
  });
  assert.equal(result.retry, true);
  assert.equal(result.reason, "test_assertion_failure");
  assert.equal(result.requestId, proposalId + ".retry1");
  assert.equal(result.maxRetries, 1);
  assert.match(result.objective, /passed=12; failed=1/);
  assert.doesNotMatch(result.objective, /AssertionError/);
});

test("blocks auth, quota, secret, and infrastructure failures", () => {
  for (const evidence of ["HTTP 401 unauthorized", "Workers AI quota exceeded", "secret token leaked", "Docker unavailable"]) {
    const result = planBoundedProposalRetry({
      proposalId, baseSha: base, targetPath: path, exitCode: 1,
      stdout: evidence + "\n" + failedTap
    });
    assert.equal(result.retry, false, evidence);
  }
});

test("blocks missing test evidence and malformed proposal identity", () => {
  assert.equal(planBoundedProposalRetry({
    proposalId, baseSha: base, targetPath: path, exitCode: 1, stdout: "unknown error"
  }).retry, false);
  assert.equal(planBoundedProposalRetry({
    proposalId: "bad", baseSha: base, targetPath: path, exitCode: 1, stdout: "# fail 1"
  }).retry, false);
});

test("requires a unique ordered TAP summary at the end of stdout", () => {
  const valid = "AssertionError\n" + failedTap;
  assert.equal(planBoundedProposalRetry({
    proposalId, baseSha: base, targetPath: path, exitCode: 1, stdout: valid
  }).retry, true);
  for (const stdout of [
    "fixture printed # fail 1",
    "# tests 3\n# pass 3\n# fail 1\n# cancelled 0",
    "# tests 3\n# pass 2\n# fail 1\nAssertionError\n# cancelled 0",
    "# tests 3\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\nlate fake output",
    "fake summary\n" + failedTap + "\n" + failedTap
  ]) {
    assert.equal(planBoundedProposalRetry({
      proposalId, baseSha: base, targetPath: path, exitCode: 1, stdout
    }).retry, false, stdout);
  }
});
