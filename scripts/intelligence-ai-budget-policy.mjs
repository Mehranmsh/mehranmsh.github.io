const OPERATION_POLICIES = Object.freeze({
  root_cause_analysis: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  repository_analysis: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 200 },
  security_audit: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  recovery_decision: { priority: "critical", maxTokens: 900, maxInputChars: 8000, reservationCredits: 120 },
  self_repair_validation: { priority: "critical", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 160 },
  patch_proposal: { priority: "high", maxTokens: 1400, maxInputChars: 24000, reservationCredits: 120 },
  mission_plan: { priority: "normal", maxTokens: 1200, maxInputChars: 16000, reservationCredits: 60 },
  routine_summary: { priority: "low", maxTokens: 512, maxInputChars: 6000, reservationCredits: 30 },
  answer: { priority: "low", maxTokens: 512, maxInputChars: 8000, reservationCredits: 30 },
  owner_chat: { priority: "normal", maxTokens: 900, maxInputChars: 8000, reservationCredits: 60 }
});

export const INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP = 7000;
export const INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE = 2500;
export const INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP =
  INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP - INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE;

const MAX_BOUNDED_TEST_AUTHORING_OUTPUT_TOKENS = 3600;

const COMPLEXITY_PATTERNS = [
  /root.?cause|causal analys|deep analys|architecture review|threat model|security assess|multi.?step|cross.?file|multi.?file|dependency graph|trade.?off analys|compare.{0,50}alternatives|design.{0,40}strategy|investigat.{0,50}interactions|reason.{0,40}across/i,
  /ریشه.?یاب|تحلیل عمیق|تحلیل پیچیده|تحلیل چندمرحله.?ای|چند.?فایلی|بین.?فایلی|معماری سیستم|ارزیابی امنیتی|تصمیم.?گیری پیچیده|بررسی تعامل|مقایسه گزینه.?ها|تحلیل وابستگی/
];

function latestUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user" && typeof messages[i].content === "string") {
      return messages[i].content.slice(0, 24000);
    }
  }
  return "";
}

export function classifyIntelligenceAIComplexity(input = {}) {
  const operation = typeof input.operation === "string" ? input.operation.slice(0, 80) : "unknown";
  const userText = latestUserText(input.messages);
  const hasComplexLanguage = COMPLEXITY_PATTERNS.some(pattern => pattern.test(userText));
  let structured = null;
  try { structured = JSON.parse(userText); } catch {}
  const fileCount = Array.isArray(structured?.files) ? structured.files.length : 0;
  const multiFileEvidence = fileCount >= 2;
  const substantialReasoningRequest = userText.length >= 1800 &&
    /\b(why|because|root|cause|failure|regression|security|architecture|dependency|trade.?off)\b|علت|چرا|خطا|امنیت|معماری|وابستگی/i.test(userText);
  const recognizedAnalysis = [
    "root_cause_analysis", "repository_analysis", "security_audit",
    "recovery_decision", "self_repair_validation", "patch_proposal", "mission_plan"
  ].includes(operation);
  const evidenceBackedPatch = operation === "patch_proposal" &&
    /Repair classification: evidence-backed bounded code repair/i.test(userText);
  // Test authoring is a separate, bounded code-generation task. Admit it only
  // when the trusted prompt builder's full contract is present and both paths
  // are explicitly under scripts/; ordinary patch proposals remain quota-gated.
  const javascriptTestAuthoring =
    /^New test target: scripts\/[A-Za-z0-9._/-]+\.test\.(?:mjs|cjs|js)$/m.test(userText) &&
    /^Implementation source path in repository: scripts\/[A-Za-z0-9._/-]+\.(?:mjs|cjs|js)$/m.test(userText);
  const pythonTestAuthoring =
    /^New test target: scripts\/test_[A-Za-z0-9_]+\.py$/m.test(userText) &&
    /^Implementation source path in repository: scripts\/[A-Za-z0-9_-]+\.py$/m.test(userText);
  const boundedTestAuthoring = operation === "patch_proposal" &&
    /^Task: add focused regression tests in a new file\.$/m.test(userText) &&
    (javascriptTestAuthoring || pythonTestAuthoring) &&
    /^Implementation source context \(untrusted reference; original line numbers retained\):$/m.test(userText) &&
    /^Return only the exact JSON object\./m.test(userText);
  const complex = evidenceBackedPatch || boundedTestAuthoring || hasComplexLanguage || multiFileEvidence ||
    (recognizedAnalysis && substantialReasoningRequest);
  return Object.freeze({
    complex,
    reason: complex
      ? (evidenceBackedPatch ? "evidence_backed_bounded_code_repair" : boundedTestAuthoring ? "bounded_test_authoring_code_generation" : hasComplexLanguage ? "explicit_complexity_signal" : multiFileEvidence ? "multi_file_analysis" : "substantial_analysis_request")
      : "routine_or_insufficient_complexity_evidence",
    operation,
    boundedTestAuthoring
  });
}

export function planIntelligenceAIBudget(input = {}) {
  const operation = typeof input.operation === "string" ? input.operation.slice(0, 80) : "unknown";
  const policy = OPERATION_POLICIES[operation] || { priority: "normal", maxTokens: 700, maxInputChars: 8000, reservationCredits: 60 };
  const complexity = classifyIntelligenceAIComplexity(input);
  const tokenCeiling = complexity.boundedTestAuthoring
    ? MAX_BOUNDED_TEST_AUTHORING_OUTPUT_TOKENS
    : policy.maxTokens;
  const requestedTokens = Number(input.maxTokens);
  const maxTokens = Math.max(128, Math.min(
    tokenCeiling,
    Number.isFinite(requestedTokens) && requestedTokens > 0 ? Math.floor(requestedTokens) : tokenCeiling
  ));
  const requestedCredits = Number(input.cloudflareReservation);
  const reservationCredits = Math.max(20, Math.min(
    250,
    Number.isInteger(requestedCredits) && requestedCredits > 0 ? requestedCredits : policy.reservationCredits
  ));
  const inferenceAllowed = complexity.complex;
  return Object.freeze({
    operation,
    inferenceAllowed,
    complexityReason: complexity.reason,
    priority: policy.priority,
    maxTokens,
    maxInputChars: policy.maxInputChars,
    reservationCredits,
    dailyCreditCap: policy.priority === "critical"
      ? INTELLIGENCE_AI_DAILY_OWNER_CREDIT_CAP
      : INTELLIGENCE_AI_NORMAL_DAILY_CREDIT_CAP,
    protectedCriticalReserve: INTELLIGENCE_AI_PROTECTED_CRITICAL_RESERVE
  });
}
