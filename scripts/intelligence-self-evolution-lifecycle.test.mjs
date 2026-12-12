import test from "node:test";
import assert from "node:assert/strict";
import { admitSelfEvolutionMission, transitionSelfEvolutionMission } from "./intelligence-self-evolution-lifecycle.mjs";

const base = {
  executable: true, executionApproved: true, allowlisted: true,
  baseSha: "a".repeat(40), targetPaths: ["scripts/example.test.mjs"]
};

test("current planner missions remain blocked because they are non-executable", () => {
  assert.deepEqual(admitSelfEvolutionMission({ ...base, executable: false }), {
    admitted: false, status: "manual_review", reason: "mission_not_execution_eligible"
  });
});

test("deterministic allowlisted mission is admitted without AI quota", () => {
  const result = admitSelfEvolutionMission({ ...base, deterministic: true, requiresAI: false });
  assert.equal(result.admitted, true);
  assert.equal(result.status, "ready");
  assert.equal(result.quotaReserved, false);
});

test("AI mission waits when quota has not been reserved", () => {
  const result = admitSelfEvolutionMission({ ...base, requiresAI: true });
  assert.equal(result.admitted, false);
  assert.equal(result.status, "awaiting_ai_quota");
  assert.equal(result.reason, "ai_quota_not_reserved");
});

test("AI mission is admitted only with a successful positive reservation", () => {
  const result = admitSelfEvolutionMission(
    { ...base, requiresAI: true },
    { quotaReservation: { allowed: true, reservedCredits: 100 } }
  );
  assert.equal(result.admitted, true);
  assert.equal(result.lane, "ai_assisted");
  assert.equal(result.quotaReservedCredits, 100);
});

test("approval, immutable base and allowlisted target are mandatory", () => {
  assert.equal(admitSelfEvolutionMission({ ...base, executionApproved: false, deterministic: true }).reason,
    "explicit_execution_approval_required");
  assert.equal(admitSelfEvolutionMission({ ...base, baseSha: "bad", deterministic: true }).reason,
    "immutable_base_sha_required");
  assert.equal(admitSelfEvolutionMission({ ...base, targetPaths: [".github/workflows/deploy.yml"], deterministic: true }).reason,
    "target_paths_not_allowlisted");
});

test("lifecycle permits bounded ready-running-success path", () => {
  const ready = { id: "m1", status: "ready", attempts: 0 };
  const running = transitionSelfEvolutionMission(ready, "running");
  assert.equal(running.attempts, 1);
  assert.equal(transitionSelfEvolutionMission(running, "succeeded", { evidence: "tests passed" }).status, "succeeded");
});

test("terminal states and invalid transitions cannot be reopened", () => {
  assert.throws(() => transitionSelfEvolutionMission({ status: "succeeded" }, "ready"), /not_allowed/);
  assert.throws(() => transitionSelfEvolutionMission({ status: "ready" }, "succeeded"), /not_allowed/);
});

test("failed missions have a bounded retry count", () => {
  assert.throws(() => transitionSelfEvolutionMission({ status: "failed", attempts: 2 }, "ready"), /retry_limit/);
});
