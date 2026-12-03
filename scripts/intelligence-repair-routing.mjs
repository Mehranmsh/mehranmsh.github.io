import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";

const FALLBACK_CODES = new Set([
  "deterministic_pattern_not_found",
  "deterministic_pattern_ambiguous",
  "objective_not_matched"
]);
const DEBUGGER_INTENT = /\b(?:remove|delete|strip|eliminate)\b[\s\S]{0,80}\bdebugger\b|\bdebugger\b[\s\S]{0,80}\b(?:remove|delete|strip|eliminate)\b/i;
const NEGATED_DEBUGGER_INTENT = /\b(?:not|never|avoid|keep|preserve|retain)\b[\s\S]{0,80}\bdebugger\b|\b(?:mustn't|shouldn't)\b[\s\S]{0,80}\bdebugger\b/i;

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
  if (
    deterministic.ok &&
    DEBUGGER_INTENT.test(taskObjective) &&
    !NEGATED_DEBUGGER_INTENT.test(taskObjective)
  ) {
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
