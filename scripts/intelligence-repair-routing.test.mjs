import test from "node:test";
import assert from "node:assert/strict";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";

const baseSha = "a".repeat(40);
const targetPath = "scripts/intelligence-routine-planner.mjs";

test("routes a unique safe deterministic match without AI", () => {
  const route = planIntelligenceRepairRoute({ baseSha, targetPath, source: "const ready = true;\ndebugger;\n" });
  assert.deepEqual(route, {
    ok: true,
    mode: "deterministic_no_ai",
    repairRuleId: "remove-standalone-debugger-v1",
    reason: "unique_deterministic_match"
  });
});

test("routes a valid source without a deterministic match to quota-guarded AI", () => {
  const route = planIntelligenceRepairRoute({ baseSha, targetPath, source: "const ready = true;\n" });
  assert.equal(route.ok, true);
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "deterministic_pattern_not_found");
});

test("routes ambiguous deterministic matches to bounded AI review", () => {
  const route = planIntelligenceRepairRoute({ baseSha, targetPath, source: "debugger;\ndebugger;\n" });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.reason, "deterministic_pattern_ambiguous");
});

test("blocks unsafe paths and invalid source instead of falling through to AI", () => {
  const unsafePath = planIntelligenceRepairRoute({ baseSha, targetPath: "worker.js", source: "const ready = true;\n" });
  const invalidSource = planIntelligenceRepairRoute({ baseSha, targetPath, source: "" });
  assert.equal(unsafePath.ok, false);
  assert.equal(unsafePath.mode, "blocked");
  assert.equal(invalidSource.ok, false);
  assert.equal(invalidSource.mode, "blocked");
});
