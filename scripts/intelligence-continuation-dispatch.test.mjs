import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, readFileSync as readText, existsSync, rmSync } from "node:fs";
import { countEligibleIntelligenceTasks, shouldContinueIntelligenceMission } from "./intelligence-continuation-candidate.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = readFileSync(new URL("../.github/workflows/mehran-intelligence-runner.yml", import.meta.url), "utf8");
const sectionStart = workflow.indexOf("  continue-mission:\n");
assert.notEqual(sectionStart, -1, "continuation job must exist");
const runStart = workflow.indexOf("        run: |\n", sectionStart);
assert.notEqual(runStart, -1, "continuation job must contain an executable step");
const bodyStart = workflow.indexOf("\n", runStart) + 1;
const bodyEnd = workflow.indexOf("\n          NODE", bodyStart);
assert.ok(bodyEnd > bodyStart, "continuation script must have a closing heredoc marker");
const commandEnd = workflow.indexOf("\n", bodyStart) + 1;
const script = workflow.slice(commandEnd, bodyEnd).split("\n").map(line => line.startsWith("          ") ? line.slice(10) : line).join("\n");
assert.match(workflow.slice(sectionStart), /const maxDepth = 5;/);
assert.match(workflow.slice(sectionStart), /snapshot\?\.readOnly !== true/);
assert.match(workflow.slice(sectionStart), /eligibleCount === 0/);
assert.match(workflow.slice(sectionStart), /continuation_depth: String\(depth \+ 1\)/);

class ExitSignal extends Error {
  constructor(code) { super("process.exit(" + code + ")"); this.code = code; }
}

async function runContinuation({ depth = "0", snapshot, repository = "Mehranmsh/mehranmsh.github.io", branch = "refs/heads/main" }) {
  const directory = mkdtempSync(join(tmpdir(), "intelligence-continuation-"));
  const summaryPath = join(directory, "summary.md");
  const calls = [];
  const fakeProcess = {
    env: {
      GITHUB_REPOSITORY: repository,
      GITHUB_REF: branch,
      MEHRAN_ORCHESTRATOR_TOKEN: "x".repeat(48),
      GH_TOKEN: "y".repeat(32),
      MEHRAN_AGENT_URL: "https://worker.example",
      CONTINUATION_DEPTH: depth,
      GITHUB_STEP_SUMMARY: summaryPath
    },
    exit(code) { throw new ExitSignal(code); }
  };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/work-packages/scope-diagnostics")) {
      return new Response(JSON.stringify(snapshot), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 204 });
  };
  try {
    const execute = new Function("process", "fetch", "return (async () => {\n" + script + "\n})()");
    let error = null;
    try { await execute(fakeProcess, fakeFetch); } catch (caught) { error = caught; }
    return {
      calls,
      error,
      summary: existsSync(summaryPath) ? readText(summaryPath, "utf8") : ""
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("post-finalization eligibility catches a retry that becomes due after the claim loop", () => {
  const snapshot = {
    readOnly: true,
    taskEligibility: [
      { eligibility: "eligible", taskCount: 1 },
      { eligibility: "retry_wait", taskCount: 2 },
      { eligibility: "blocked", taskCount: 4 }
    ]
  };
  const eligible = countEligibleIntelligenceTasks(snapshot);
  assert.equal(eligible, 1);
  assert.equal(shouldContinueIntelligenceMission({
    executionBudgetCandidate: false,
    claimedTaskCount: 1,
    postFinalizationEligibleTaskCount: eligible
  }), true);
});

test("post-finalization continuation remains fail-closed for invalid or not-yet-due snapshots", () => {
  assert.equal(countEligibleIntelligenceTasks({ readOnly: false, taskEligibility: [{ eligibility: "eligible", taskCount: 1 }] }), 0);
  assert.equal(countEligibleIntelligenceTasks({ readOnly: true, taskEligibility: [{ eligibility: "retry_wait", taskCount: 1 }] }), 0);
  assert.equal(shouldContinueIntelligenceMission({ executionBudgetCandidate: false, postFinalizationEligibleTaskCount: 0 }), false);
  assert.equal(shouldContinueIntelligenceMission({
    executionBudgetCandidate: false,
    claimedTaskCount: 0,
    postFinalizationEligibleTaskCount: 17
  }), false, "stale aggregate eligibility must not trigger an empty continuation tick");
  assert.equal(shouldContinueIntelligenceMission({ executionBudgetCandidate: true, postFinalizationEligibleTaskCount: 0 }), true);
});

test("runner writes continuation output only after package finalization and a fresh eligibility read", () => {
  const finalization = workflow.indexOf("// Finalize every package touched by this tick");
  const recheck = workflow.indexOf("Post-finalization eligibility recheck");
  const output = workflow.indexOf('"continuation_candidate="');
  assert.ok(finalization >= 0 && recheck > finalization && output > recheck);
  assert.match(workflow, /countEligibleIntelligenceTasks\(finalSnapshot\)/);
  assert.match(workflow, /shouldContinueIntelligenceMission\(/);
});

test("continuation dispatches exactly one bounded next tick when eligible work remains", async () => {
  const result = await runContinuation({
    snapshot: { readOnly: true, taskEligibility: [{ eligibility: "eligible", taskCount: 3 }] }
  });
  assert.equal(result.error, null);
  assert.equal(result.calls.length, 2);
  assert.equal(result.calls[0].url, "https://worker.example/agent/v1/work-packages/scope-diagnostics");
  assert.equal(result.calls[1].options.method, "POST");
  assert.equal(result.calls[1].url, "https://api.github.com/repos/Mehranmsh/mehranmsh.github.io/actions/workflows/mehran-intelligence-runner.yml/dispatches");
  assert.deepEqual(JSON.parse(result.calls[1].options.body), {
    ref: "main",
    inputs: { continuation_depth: "1" }
  });
  assert.match(result.summary, /Eligible tasks observed: 3/);
});

test("continuation does not dispatch when the read-only snapshot has no eligible tasks", async () => {
  const result = await runContinuation({
    snapshot: { readOnly: true, taskEligibility: [{ eligibility: "blocked", taskCount: 8 }] }
  });
  assert.equal(result.error?.code, 0);
  assert.equal(result.calls.length, 1, "only the read-only snapshot request is allowed");
  assert.match(result.summary, /No immediately eligible tasks remain/);
});

test("continuation stops at the five-hop safety limit without contacting the Worker or GitHub", async () => {
  const result = await runContinuation({ depth: "5", snapshot: { readOnly: true, taskEligibility: [] } });
  assert.equal(result.error?.code, 0);
  assert.equal(result.calls.length, 0);
  assert.match(result.summary, /Continuation safety limit reached/);
});

test("continuation refuses an invalid snapshot and never dispatches from unverified eligibility", async () => {
  const result = await runContinuation({
    snapshot: { readOnly: false, taskEligibility: [{ eligibility: "eligible", taskCount: 2 }] }
  });
  assert.match(String(result.error), /read-only response contract/);
  assert.equal(result.calls.length, 1);
});

test("continuation refuses to dispatch outside the owner repository main branch", async () => {
  const result = await runContinuation({
    repository: "someone-else/repository",
    snapshot: { readOnly: true, taskEligibility: [{ eligibility: "eligible", taskCount: 2 }] }
  });
  assert.match(String(result.error), /Continuation refused outside/);
  assert.equal(result.calls.length, 0);
});
