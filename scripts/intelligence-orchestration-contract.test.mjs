import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const runner = readFileSync(".github/workflows/mehran-intelligence-runner.yml", "utf8");
const proposalRunner = readFileSync(".github/workflows/intelligence-proposal-pr-runner.yml", "utf8");
const proposalScript = readFileSync("scripts/intelligence-proposal-pr-runner.mjs", "utf8");
const retryPolicy = readFileSync("scripts/intelligence-proposal-retry.mjs", "utf8");
const selfRepair = readFileSync("scripts/intelligence-self-improvement.mjs", "utf8");

test("manual owner runner drains a bounded multi-task batch and leaves overflow for the next tick", () => {
  assert.match(runner, /workflow_dispatch:/, "legacy runner remains available for explicit recovery");
  assert.match(runner, /const taskExecutionDeadline = tickStartedAt \+ 7 \* 60 \* 1000/);
  assert.match(runner, /for \(let count = 0; count < 5 && Date\.now\(\) < taskExecutionDeadline; count\+\+\)/,
    "one tick must process multiple tasks, but never exceed its five-task bound");
  assert.match(runner, /remaining eligible tasks stay queued for the next scheduled tick/,
    "work beyond the bounded tick must remain recoverable, not be silently discarded");
});

test("task selection prioritizes deterministic work and gates optional AI proposals", () => {
  assert.match(runner, /const deterministicTaskClaimPath = "\/agent\/v1\/tasks\/next\?mode=deterministic"/);
  assert.match(runner, /const deterministicProposalClaimPath = "\/agent\/v1\/tasks\/next\?mode=deterministic-repair-proposals"/);
  assert.match(runner, /const optionalAiTaskClaimPath = "\/agent\/v1\/tasks\/next\?mode=patch-proposals-only"/);
  assert.match(runner, /const allowAiTasks = areAutomaticIntelligenceAIPatchTasksEnabled\(process\.env\)/);
  assert.match(runner, /if \(!claim\.task && allowAiTasks && !aiProposalClaimed\)/);
  assert.match(runner, /const reservedAiProposalSlot = allowAiTasks && !aiProposalClaimed && count === 4/,
    "an enabled AI proposal may use only the reserved final slot");
});

test("task execution is checkpointed and package finalization is rediscovered after interruption", () => {
  assert.match(runner, /verifyIntelligenceResultCheckpoint\(savedCheckpoint/);
  assert.match(runner, /phase: "result_ready"/);
  assert.match(runner, /resultSha256: createHash\("sha256"\)\.update\(result\)\.digest\("hex"\)/);
  assert.match(runner, /Durable result checkpoint saved for task/);
  assert.match(runner, /\/agent\/v1\/work-packages\/pending-finalization/);
  assert.match(runner, /for \(const workPackageId of packageIds\)/);
  assert.match(runner, /\/agent\/v1\/work-packages\/\$\{encodeURIComponent\(workPackageId\)\}/);
});

test("self-repair planner owns recurring mission creation and avoids duplicate active packages", () => {
  assert.match(runner, /github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(selfRepair, /active_work_package_exists/);
  assert.match(selfRepair, /no_actionable_failures/);
});

test("proposal validation uses isolated tests and permits at most one evidence-based retry", () => {
  assert.doesNotMatch(proposalRunner, /^\\s{2}schedule:/m, "verified proposal polling must not run on a timer");
  assert.match(proposalScript, /for \(const proposal of proposals\)/);
  assert.match(proposalScript, /--network", "none"/);
  assert.match(proposalScript, /--read-only/);
  assert.match(proposalScript, /--cap-drop", "ALL"/);
  assert.match(proposalScript, /isolatedFailureEvidence/);
  assert.match(retryPolicy, /const requestId = String\(proposalId\)\.toLowerCase\(\) \+ "\.retry1"/);
  assert.match(retryPolicy, /!\/\\\.retry\[0-9\]\+\$\/i\.test\(requestId\)/);
});

test("eligible queued work immediately chains another bounded runner without unbounded recursion", () => {
  assert.match(runner, /workflow_dispatch:\s*\n\s*inputs:\s*\n\s*continuation_depth:/);
  assert.match(runner, /let claimedTaskCount = 0/);
  assert.match(runner, /let taskQueueDrained = false/);
  assert.match(runner, /const executionBudgetContinuationCandidate = !taskQueueDrained &&\s*\(claimedTaskCount >= 5 \|\| Date\.now\(\) >= taskExecutionDeadline\)/,
    "continuation must still run when setup consumes the deadline before the first task is claimed");
  assert.match(runner, /Post-finalization eligibility recheck/);
  assert.match(runner, /countEligibleIntelligenceTasks\(finalSnapshot\)/);
  assert.match(runner, /shouldContinueIntelligenceMission\(/);
  assert.doesNotMatch(runner, /continuationCandidate = !taskQueueDrained && claimedTaskCount > 0/);
  assert.match(runner, /continuation_candidate=.*continuationCandidate/);
  assert.match(runner, /outputs:\s*\n\s*continuation_candidate: \$\{\{ steps\.execute_runner\.outputs\.continuation_candidate \}\}/);
  assert.match(runner, /continue-mission:\s*\n\s*needs: execute-safe-reports/);
  assert.match(runner, /permissions:\s*\n\s*actions: write\s*\n\s*contents: read/);
  assert.match(runner, /scope-diagnostics/);
  assert.match(runner, /snapshot\?\.readOnly !== true/);
  assert.match(runner, /eligibleCount/);
  assert.ok(runner.includes("Number.isSafeInteger(row?.taskCount) ? row.taskCount : row?.count"),
    "continuation must recognize both taskCount and count fields from diagnostics");
  assert.ok(runner.includes("sum <= Number.MAX_SAFE_INTEGER - count"),
    "eligibility aggregation must not overflow");
  assert.match(runner, /const maxDepth = 5/);
  assert.match(runner, /depth >= maxDepth/);
  assert.match(runner, /continuation_depth: String\(depth \+ 1\)/);
  assert.match(runner, /runner_outcome == 'success'/);
  assert.match(runner, /remaining eligible tasks stay queued for the next scheduled owner tick/i);
});
