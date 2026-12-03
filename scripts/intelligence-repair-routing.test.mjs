import test from "node:test";
import assert from "node:assert/strict";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";

const baseSha = "a".repeat(40);
const targetPath = "scripts/intelligence-routine-planner.mjs";
const matchingObjective = "Remove the confirmed standalone debugger statement";

test("routes a unique safe deterministic match only when the objective explicitly requests it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: matchingObjective,
    source: "const ready = true;\ndebugger;\n"
  });
  assert.deepEqual(route, {
    ok: true,
    mode: "deterministic_no_ai",
    repairRuleId: "remove-standalone-debugger-v1",
    reason: "unique_objective_matched_deterministic_rule"
  });
});

test("routes a Persian objective that explicitly requests debugger removal without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "دستور debugger را حذف کن",
    source: "const ready = true;\ndebugger;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-debugger-v1");
});

test("does not remove debugger when the Persian objective forbids removal", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "debugger را حذف نکن و حفظش کن",
    source: "const ready = true;\ndebugger;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not apply a matching source rule when the objective explicitly forbids debugger removal", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Do not remove the debugger statement; preserve it",
    source: "const ready = true;\ndebugger;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not treat contracted English negation as a removal request", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Don't remove the debugger statement",
    source: "const ready = true;\\ndebugger;\\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not apply a matching source rule when the objective says it must not be removed", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "You must not remove the debugger statement",
    source: "const ready = true;\ndebugger;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not apply a matching source rule to an unrelated objective", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Fix the module import resolution failure",
    source: "const ready = true;\ndebugger;\n"
  });
  assert.equal(route.ok, true);
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "objective_not_matched");
});

test("routes a valid source without a deterministic match to quota-guarded AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: matchingObjective,
    source: "const ready = true;\n"
  });
  assert.equal(route.ok, true);
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "deterministic_pattern_not_found");
});

test("routes ambiguous deterministic matches to bounded AI review", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: matchingObjective,
    source: "debugger;\ndebugger;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "deterministic_pattern_ambiguous");
});

test("blocks unsafe paths and invalid source instead of falling through to AI", () => {
  const unsafePath = planIntelligenceRepairRoute({
    baseSha, targetPath: "worker.js", objective: matchingObjective,
    source: "const ready = true;\n"
  });
  const invalidSource = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: matchingObjective, source: ""
  });
  assert.equal(unsafePath.ok, false);
  assert.equal(unsafePath.mode, "blocked");
  assert.equal(invalidSource.ok, false);
  assert.equal(invalidSource.mode, "blocked");
});
