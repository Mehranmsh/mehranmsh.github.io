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

/**
 * Choose a repair path only when the deterministic rule matches both the
 * immutable source and the stated objective. A source match alone is not
 * evidence that deleting the statement addresses the requested failure.
 */
export function planIntelligenceRepairRoute({ baseSha, targetPath, source, objective } = {}) {
  const deterministic = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-debugger-v1",
    baseSha,
    targetPath,
    source
  });
  const taskObjective = String(objective || "");
  const positiveIntent = DEBUGGER_INTENT.test(taskObjective) || PERSIAN_DEBUGGER_INTENT.test(taskObjective);
  const negativeIntent = NEGATED_DEBUGGER_INTENT.test(taskObjective) || PERSIAN_NEGATED_DEBUGGER_INTENT.test(taskObjective);
  if (deterministic.ok && positiveIntent && !negativeIntent) {
    return {
      ok: true,
      mode: "deterministic_no_ai",
      repairRuleId: deterministic.ruleId,
      reason: "unique_objective_matched_deterministic_rule"
    };
  }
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
