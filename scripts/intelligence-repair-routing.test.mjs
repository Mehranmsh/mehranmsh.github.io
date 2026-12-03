import assert from "node:assert/strict";
import test from "node:test";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";

const baseSha = "a".repeat(40);
const targetPath = "scripts/example.js";

test("routes an explicit debugger-removal objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Remove the standalone debugger statement",
    source: "const ready = true;\ndebugger;\nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-debugger-v1");
});

test("does not remove debugger when the objective says preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Do not remove debugger; preserve it",
    source: "debugger;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("routes an explicit trailing-whitespace cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove trailing whitespace from the affected source line",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "trim-single-line-trailing-whitespace-v1");
});

test("routes a Persian trailing-whitespace cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "فاصله‌های اضافی انتهای خط را حذف کن",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "trim-single-line-trailing-whitespace-v1");
});

test("does not trim trailing whitespace when the objective forbids it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Do not remove trailing whitespace; preserve it",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not choose one deterministic repair when the objective requests two different repairs", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove the debugger statement and trim trailing whitespace",
    source: "debugger;\nconst ready = true;   \n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "objective_not_matched");
});
