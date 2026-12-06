import test from "node:test";
import assert from "node:assert/strict";
import {
  INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP,
  INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP,
  INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE,
  planIntelligenceAIBudget
} from "./intelligence-ai-budget-policy.mjs";

test("normal operations preserve a protected reserve for critical Intelligence work", () => {
  const plan = planIntelligenceAIBudget({ operation: "mission_plan", maxTokens: 5000 });
  assert.equal(plan.priority, "normal");
  assert.equal(plan.dailyCreditCap, 4500);
  assert.equal(plan.maxTokens, 1200);
  assert.equal(plan.maxInputChars, 16000);
  assert.equal(plan.protectedCriticalReserve, 2500);
  assert.equal(INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP + INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE, INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP);
});

test("critical analysis can use the protected reserve but remains capped", () => {
  const plan = planIntelligenceAIBudget({ operation: "root_cause_analysis", maxTokens: 5000 });
  assert.equal(plan.priority, "critical");
  assert.equal(plan.dailyCreditCap, 7000);
  assert.equal(plan.maxTokens, 1200);
  assert.equal(plan.maxInputChars, 16000);
  assert.equal(plan.reservationCredits, 160);
});

test("routine operations use small bounded requests", () => {
  const plan = planIntelligenceAIBudget({ operation: "routine_summary" });
  assert.equal(plan.priority, "low");
  assert.equal(plan.maxTokens, 512);
  assert.equal(plan.maxInputChars, 6000);
  assert.equal(plan.reservationCredits, 30);
});

test("explicit reservation requests and output sizes are clamped", () => {
  const plan = planIntelligenceAIBudget({
    operation: "patch_proposal",
    cloudflareReservation: 9000,
    maxTokens: 9000
  });
  assert.equal(plan.reservationCredits, 250);
  assert.equal(plan.maxTokens, 1400);
  assert.equal(plan.maxInputChars, 24000);
});


test("only complex analysis and bounded code-repair operations are admitted to inference", () => {
  for (const operation of [
    "root_cause_analysis", "security_audit", "recovery_decision",
    "self_repair_validation", "patch_proposal", "mission_plan", "repository_analysis"
  ]) {
    assert.equal(planIntelligenceAIBudget({ operation }).inferenceAllowed, true, operation);
  }
});

test("routine, conversational, and unknown operations are denied before provider inference", () => {
  for (const operation of ["routine_summary", "answer", "owner_chat", "unknown", ""]) {
    assert.equal(planIntelligenceAIBudget({ operation }).inferenceAllowed, false, operation);
  }
});
