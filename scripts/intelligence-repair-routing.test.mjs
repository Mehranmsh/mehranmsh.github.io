import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";

const FALLBACK_CODES = new Set([
  "deterministic_pattern_not_found",
  "deterministic_pattern_ambiguous",
  "objective_not_matched"
]);
const DEBUGGER_INTENT = /\b(?:remove|delete|strip|eliminate)\b[\s\S]{0,80}\bdebugger\b|\bdebugger\b[\s\S]{0,80}\b(?:remove|delete|strip|eliminate)\b/i;
const NEGATED_DEBUGGER_INTENT = /\b(?:not|never|avoid|keep|preserve|retain)\b[\s\S]{0,80}\bdebugger\b|\b(?:mustn't|shouldn't)\b[\s\S]{0,80}\bdebugger\b|\b(?:don't|do not|must not|should not)\b[\s\S]{0,80}\b(?:remove|delete|strip|eliminate)\b[\s\S]{0,80}\bdebugger\b|\bdebugger\b[\s\S]{0,80}\b(?:must not|should not|do not|don't)\b/i;
const PERSIAN_DEBUGGER_INTENT = /(?:حذف|پاک|بردار)[\s\S]{0,80}(?:debugger|دیباگر)|(?:debugger|دیباگر)[\s\S]{0,80}(?:حذف|پاک|بردار)/i;
const PERSIAN_NEGATED_DEBUGGER_INTENT = /(?:حذف\s*نکن|پاک\s*نکن|حذف\s*نشود|حذف\s*نشه|نگه\s*دار|حفظ\s*کن|دست\s*نزن)[\s\S]{0,80}(?:debugger|دیباگر)|(?:debugger|دیباگر)[\s\S]{0,80}(?:حذف\s*نکن|پاک\s*نکن|حذف\s*نشود|حذف\s*نشه|نگه\s*دار|حفظ\s*کن|دست\s*نزن)/i;
const TRAILING_SPACE_INTENT = /\b(?:remove|trim|strip|clean)\b[\s\S]{0,60}\btrailing\s+whitespace\b|\btrailing\s+whitespace\b[\s\S]{0,60}\b(?:remove|trim|strip|clean)\b/i;
const PERSIAN_TRAILING_SPACE_INTENT = /(?:فاصله(?:های)?\s+اضافی|فاصله(?:های)?\s+انتهای\s+خط)[\s\S]{0,60}(?:حذف|پاک|اصلاح|تمیز)|(?:حذف|پاک|اصلاح|تمیز)[\s\S]{0,60}(?:فاصله(?:های)?\s+اضافی|فاصله(?:های)?\s+انتهای\s+خط)/i;
const NEGATED_TRAILING_SPACE_INTENT = /\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b[\s\S]{0,80}\btrailing\s+whitespace\b|\btrailing\s+whitespace\b[\s\S]{0,80}\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b/i;
const PERSIAN_NEGATED_TRAILING_SPACE_INTENT = /(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)[\s\S]{0,80}(?:فاصله(?:های)?\s+اضافی|فاصله(?:های)?\s+انتهای\s+خط)|(?:فاصله(?:های)?\s+اضافی|فاصله(?:های)?\s+انتهای\s+خط)[\s\S]{0,80}(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)/i;

/**
 * Choose a repair path only when the deterministic rule matches both the
 * immutable source and the stated objective. A source match alone is not
 * evidence that deleting the statement addresses the requested failure.
 */
export function planIntelligenceRepairRoute({ baseSha, targetPath, source, objective } = {}) {
  const taskObjective = String(objective || "");
  const debuggerPositive = DEBUGGER_INTENT.test(taskObjective) || PERSIAN_DEBUGGER_INTENT.test(taskObjective);
  const debuggerNegative = NEGATED_DEBUGGER_INTENT.test(taskObjective) || PERSIAN_NEGATED_DEBUGGER_INTENT.test(taskObjective);
  const whitespacePositive = TRAILING_SPACE_INTENT.test(taskObjective) || PERSIAN_TRAILING_SPACE_INTENT.test(taskObjective);
  const whitespaceNegative = NEGATED_TRAILING_SPACE_INTENT.test(taskObjective) || PERSIAN_NEGATED_TRAILING_SPACE_INTENT.test(taskObjective);
  const candidates = [
    { ruleId: "remove-standalone-debugger-v1", positive: debuggerPositive, negative: debuggerNegative },
    { ruleId: "trim-single-line-trailing-whitespace-v1", positive: whitespacePositive, negative: whitespaceNegative }
  ];
  for (const candidate of candidates) {
    if (!candidate.positive || candidate.negative) continue;
    const deterministic = buildDeterministicRepairPatch({
      ruleId: candidate.ruleId, baseSha, targetPath, source
    });
    if (deterministic.ok) {
      return {
        ok: true,
        mode: "deterministic_no_ai",
        repairRuleId: deterministic.ruleId,
        reason: "unique_objective_matched_deterministic_rule"
      };
    }
  }
  const debuggerCandidate = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-debugger-v1", baseSha, targetPath, source
  });
  const whitespaceCandidate = buildDeterministicRepairPatch({
    ruleId: "trim-single-line-trailing-whitespace-v1", baseSha, targetPath, source
  });
  const deterministic = debuggerCandidate.ok || whitespaceCandidate.ok
    ? (debuggerCandidate.ok ? debuggerCandidate : whitespaceCandidate)
    : debuggerCandidate.code === "deterministic_pattern_ambiguous" || whitespaceCandidate.code === "deterministic_pattern_ambiguous"
      ? { code: "deterministic_pattern_ambiguous" }
      : debuggerCandidate;
  const fallbackCode = deterministic.ok
    ? "objective_not_matched"
    : deterministic.code;
  if (FALLBACK_CODES.has(fallbackCode)) {
    return {
      ok: true,
      mode: "quota_guarded_ai_fallback",
      repairRuleId: null,
      reason: fallbackCode
    };
  }
  return {
    ok: false,
    mode: "blocked",
    repairRuleId: null,
    reason: fallbackCode || "deterministic_route_rejected"
  };
}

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
    source: "debugger;\\nconst ready = true;   \\n"
  });
  assert.equal(route.mode, "quota_guarded_ai_fallback");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "objective_not_matched");
});
