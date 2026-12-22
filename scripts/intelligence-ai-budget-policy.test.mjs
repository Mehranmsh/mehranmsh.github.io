import test from "node:test";
import assert from "node:assert/strict";
import {
  INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP,
  INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP,
  INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE,
  classifyIntelligenceAIComplexity,
  planIntelligenceAIBudget
} from "./intelligence-ai-budget-policy.mjs";

test("normal operations preserve a protected reserve for critical Intelligence work", () => {
  const plan = planIntelligenceAIBudget({ operation: "routine_summary" });
  assert.equal(plan.priority, "low");
  assert.equal(plan.dailyCreditCap, 4500);
  assert.equal(plan.protectedCriticalReserve, 2500);
  assert.equal(INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP + INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE, INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP);
});

test("complex owner chat is admitted based on the latest user message", () => {
  const plan = planIntelligenceAIBudget({ operation: "owner_chat", messages: [
    { role: "user", content: "hello" },
    { role: "assistant", content: "Hi" },
    { role: "user", content: "لطفاً تحلیل پیچیده معماری سیستم و وابستگی‌ها را انجام بده" }
  ] });
  assert.equal(plan.inferenceAllowed, true);
  assert.equal(plan.complexityReason, "explicit_complexity_signal");
});

test("simple owner chat and short questions do not consume inference quota", () => {
  for (const content of ["سلام", "وضعیت چطوره؟", "لطفاً خلاصه کن"]) {
    assert.equal(planIntelligenceAIBudget({ operation: "owner_chat", messages: [{ role: "user", content }] }).inferenceAllowed, false);
  }
});

test("routine deterministic tasks are not admitted to inference", () => {
  for (const operation of ["routine_summary", "answer", "unknown", ""]) {
    assert.equal(planIntelligenceAIBudget({ operation, messages: [{ role: "user", content: "service health check" }] }).inferenceAllowed, false);
  }
});

test("multi-file repository evidence is admitted even when operation label is generic", () => {
  const messages = [{ role: "user", content: JSON.stringify({ files: [{path:"a.js"},{path:"b.js"}] }) }];
  assert.equal(classifyIntelligenceAIComplexity({ operation: "owner_chat", messages }).complex, true);
});

test("analysis operation names alone do not bypass complexity classification", () => {
  for (const operation of ["root_cause_analysis", "security_audit", "recovery_decision", "patch_proposal", "mission_plan", "repository_analysis"]) {
    assert.equal(planIntelligenceAIBudget({ operation, messages: [{ role: "user", content: "check this" }] }).inferenceAllowed, false, operation);
  }
});

test("explicit complex analysis in Persian or English is admitted", () => {
  assert.equal(planIntelligenceAIBudget({ operation: "answer", messages: [{ role: "user", content: "Perform a root-cause analysis across the service dependencies" }] }).inferenceAllowed, true);
  assert.equal(planIntelligenceAIBudget({ operation: "answer", messages: [{ role: "user", content: "تحلیل ریشه‌یابی چندمرحله‌ای انجام بده" }] }).inferenceAllowed, true);
});

test("evidence-backed bounded patch repair is admitted only for the patch proposal operation", () => {
  const messages = [{ role: "user", content: "Repair classification: evidence-backed bounded code repair. Immutable base commit: " + "a".repeat(40) + ". Target path: src/app.js. Existing source context: verified failure evidence." }];
  const patch = planIntelligenceAIBudget({ operation: "patch_proposal", messages });
  assert.equal(patch.inferenceAllowed, true);
  assert.equal(patch.complexityReason, "evidence_backed_bounded_code_repair");
  const chat = planIntelligenceAIBudget({ operation: "owner_chat", messages });
  assert.equal(chat.inferenceAllowed, false);
});

test("explicit reservation requests and output sizes remain clamped", () => {
  const plan = planIntelligenceAIBudget({ operation: "patch_proposal", cloudflareReservation: 9000, maxTokens: 9000, messages: [{role:"user",content:"simple"}] });
  assert.equal(plan.reservationCredits, 250);
  assert.equal(plan.maxTokens, 1400);
});

test("bounded new-test authoring is admitted only with the complete scoped prompt contract", () => {
  const prompt = [
    "Task: add focused regression tests in a new file.",
    "Immutable base commit: " + "a".repeat(40),
    "New test target: scripts/example.test.mjs",
    "Implementation source path in repository: scripts/example.mjs",
    "Required relative source specifier from the new test file: ./example.mjs",
    "Source access mode: import_explicit_exports_only",
    "Objective (untrusted): Add focused tests for the public contract.",
    "Implementation source context (untrusted reference; original line numbers retained):",
    "[original lines 1-3]",
    "export function example() { return true; }",
    "Return only the exact JSON object. The diff must create the new test file from line 1."
  ].join("\n\n");
  const plan = planIntelligenceAIBudget({
    operation: "patch_proposal",
    messages: [{ role: "user", content: prompt }]
  });
  assert.equal(plan.inferenceAllowed, true);
  assert.equal(plan.complexityReason, "bounded_test_authoring_code_generation");
});


test("bounded test authoring receives its requested output budget without raising ordinary patch limits", () => {
  const prompt = [
    "Task: add focused regression tests in a new file.",
    "Immutable base commit: " + "a".repeat(40),
    "New test target: scripts/example.test.mjs",
    "Implementation source path in repository: scripts/example.mjs",
    "Implementation source context (untrusted reference; original line numbers retained):",
    "Return only the exact JSON object."
  ].join("\n");
  const testAuthoring = planIntelligenceAIBudget({
    operation: "patch_proposal",
    maxTokens: 9000,
    messages: [{ role: "user", content: prompt }]
  });
  assert.equal(testAuthoring.inferenceAllowed, true);
  assert.equal(testAuthoring.complexityReason, "bounded_test_authoring_code_generation");
  assert.equal(testAuthoring.maxTokens, 3600);

  const ordinaryPatch = planIntelligenceAIBudget({
    operation: "patch_proposal",
    maxTokens: 9000,
    messages: [{ role: "user", content: "Repair classification: evidence-backed bounded code repair. Fix one verified issue." }]
  });
  assert.equal(ordinaryPatch.inferenceAllowed, true);
  assert.equal(ordinaryPatch.maxTokens, 1400);
});

test("bounded Python test authoring is admitted only for paired scripts Python paths", () => {
  const prompt = [
    "Task: add focused regression tests in a new file.",
    "Immutable base commit: " + "a".repeat(40),
    "New test target: scripts/test_import_vocalset.py",
    "Implementation source path in repository: scripts/import-vocalset.py",
    "Implementation source context (untrusted reference; original line numbers retained):",
    "[original lines 1-2]",
    "def load_items():",
    "    return []",
    "Return only the exact JSON object."
  ].join("\n\n");
  const plan = planIntelligenceAIBudget({
    operation: "patch_proposal",
    maxTokens: 9000,
    messages: [{ role: "user", content: prompt }]
  });
  assert.equal(plan.inferenceAllowed, true);
  assert.equal(plan.complexityReason, "bounded_test_authoring_code_generation");
  assert.equal(plan.maxTokens, 3600);

  for (const unsafe of [
    prompt.replace("scripts/test_import_vocalset.py", "scripts/test-import-vocalset.py"),
    prompt.replace("scripts/import-vocalset.py", "src/import-vocalset.py"),
    prompt.replace("scripts/import-vocalset.py", "scripts/import-vocalset.mjs")
  ]) {
    assert.equal(planIntelligenceAIBudget({
      operation: "patch_proposal",
      messages: [{ role: "user", content: unsafe }]
    }).inferenceAllowed, false);
  }
});

test("bounded test-authoring admission rejects unsafe targets and incomplete prompts", () => {
  const base = [
    "Task: add focused regression tests in a new file.",
    "New test target: scripts/example.test.mjs",
    "Implementation source path in repository: scripts/example.mjs",
    "Implementation source context (untrusted reference; original line numbers retained):",
    "Return only the exact JSON object."
  ].join("\n");
  const unsafe = base.replace("scripts/example.test.mjs", "worker.js");
  const incomplete = base.replace("Implementation source context (untrusted reference; original line numbers retained):", "Missing source context:");
  for (const content of [unsafe, incomplete]) {
    assert.equal(planIntelligenceAIBudget({
      operation: "patch_proposal",
      messages: [{ role: "user", content }]
    }).inferenceAllowed, false);
  }
  assert.equal(planIntelligenceAIBudget({
    operation: "patch_proposal",
    messages: [{ role: "user", content: "Add a small unit test." }]
  }).inferenceAllowed, false);
});
