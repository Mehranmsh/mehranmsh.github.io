import { buildDeterministicRepairPatch, listDeterministicRepairRules } from "./intelligence-deterministic-repair.mjs";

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
const PERSIAN_TRAILING_SPACE_INTENT = /(?:فاصله(?:‌?های)?\s+اضافی|فاصله(?:‌?های)?\s+انتهای\s+خط)[\s\S]{0,60}(?:حذف|پاک|اصلاح|تمیز)|(?:حذف|پاک|اصلاح|تمیز)[\s\S]{0,60}(?:فاصله(?:‌?های)?\s+اضافی|فاصله(?:‌?های)?\s+انتهای\s+خط)/i;
const NEGATED_TRAILING_SPACE_INTENT = /\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b[\s\S]{0,80}\btrailing\s+whitespace\b|\btrailing\s+whitespace\b[\s\S]{0,80}\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b/i;
const PERSIAN_NEGATED_TRAILING_SPACE_INTENT = /(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)[\s\S]{0,80}(?:فاصله(?:‌?های)?\s+اضافی|فاصله(?:‌?های)?\s+انتهای\s+خط)|(?:فاصله(?:‌?های)?\s+اضافی|فاصله(?:‌?های)?\s+انتهای\s+خط)[\s\S]{0,80}(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)/i;
const CONSOLE_DEBUG_INTENT = /\b(?:remove|delete|strip|eliminate)\b[\s\S]{0,60}\bconsole\.debug\b|\bconsole\.debug\b[\s\S]{0,60}\b(?:remove|delete|strip|eliminate)\b/i;
const CONSOLE_LOG_INTENT = /\b(?:remove|delete|strip|eliminate)\b[\s\S]{0,60}\bconsole\.log\b|\bconsole\.log\b[\s\S]{0,60}\b(?:remove|delete|strip|eliminate)\b/i;
const NEGATED_CONSOLE_INTENT = /\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b[\s\S]{0,80}\bconsole\.(?:debug|log|info|warn|error)\b|\bconsole\.(?:debug|log|info|warn|error)\b[\s\S]{0,80}\b(?:do not|don't|must not|should not|never|avoid|preserve|keep)\b/i;
const EXTRA_CONSOLE_INTENTS = [
  { method: "info", ruleId: "remove-standalone-console-info-v1" },
  { method: "warn", ruleId: "remove-standalone-console-warn-v1" },
  { method: "error", ruleId: "remove-standalone-console-error-v1" }
];
function extraConsoleIntent(objective, method) {
  const escaped = method.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const english = new RegExp("\\b(?:remove|delete|strip|eliminate)\\b[\\s\\S]{0,60}\\bconsole\\." + escaped + "\\b|\\bconsole\\." + escaped + "\\b[\\s\\S]{0,60}\\b(?:remove|delete|strip|eliminate)\\b", "i");
  const persian = new RegExp("(?:حذف|پاک|بردار)[\\s\\S]{0,60}console\\." + escaped + "|console\\." + escaped + "[\\s\\S]{0,60}(?:حذف|پاک|بردار)", "i");
  return english.test(objective) || persian.test(objective);
}
const PERSIAN_CONSOLE_DEBUG_INTENT = /(?:حذف|پاک|بردار)[\s\S]{0,60}console\.debug|console\.debug[\s\S]{0,60}(?:حذف|پاک|بردار)/i;
const PERSIAN_CONSOLE_LOG_INTENT = /(?:حذف|پاک|بردار)[\s\S]{0,60}console\.log|console\.log[\s\S]{0,60}(?:حذف|پاک|بردار)/i;
const PERSIAN_NEGATED_CONSOLE_INTENT = /(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)[\s\S]{0,80}console\.(?:debug|log|info|warn|error)|console\.(?:debug|log|info|warn|error)[\s\S]{0,80}(?:حذف\s*نکن|پاک\s*نکن|دست\s*نزن|نگه\s*دار|حفظ\s*کن)/i;

function objectiveIntent(objective) {
  const debuggerPositive = DEBUGGER_INTENT.test(objective) || PERSIAN_DEBUGGER_INTENT.test(objective);
  const debuggerNegative = NEGATED_DEBUGGER_INTENT.test(objective) || PERSIAN_NEGATED_DEBUGGER_INTENT.test(objective);
  const whitespacePositive = TRAILING_SPACE_INTENT.test(objective) || PERSIAN_TRAILING_SPACE_INTENT.test(objective);
  const whitespaceNegative = NEGATED_TRAILING_SPACE_INTENT.test(objective) || PERSIAN_NEGATED_TRAILING_SPACE_INTENT.test(objective);
  return [
    { ruleId: "remove-standalone-debugger-v1", positive: debuggerPositive, negative: debuggerNegative },
    { ruleId: "trim-single-line-trailing-whitespace-v1", positive: whitespacePositive, negative: whitespaceNegative },
    { ruleId: "remove-standalone-console-debug-v1", positive: CONSOLE_DEBUG_INTENT.test(objective) || PERSIAN_CONSOLE_DEBUG_INTENT.test(objective), negative: NEGATED_CONSOLE_INTENT.test(objective) || PERSIAN_NEGATED_CONSOLE_INTENT.test(objective) },
    { ruleId: "remove-standalone-console-log-v1", positive: CONSOLE_LOG_INTENT.test(objective) || PERSIAN_CONSOLE_LOG_INTENT.test(objective), negative: NEGATED_CONSOLE_INTENT.test(objective) || PERSIAN_NEGATED_CONSOLE_INTENT.test(objective) },
    ...EXTRA_CONSOLE_INTENTS.map(item => ({ ruleId: item.ruleId, positive: extraConsoleIntent(objective, item.method), negative: NEGATED_CONSOLE_INTENT.test(objective) || PERSIAN_NEGATED_CONSOLE_INTENT.test(objective) }))
  ];
}

/**
 * Identify a unique, non-negated deterministic intent before queue selection.
 * Source matching remains mandatory in the runner before any patch is generated.
 */
export function selectDeterministicRepairRuleForObjective(objective) {
  const candidates = objectiveIntent(String(objective || ""));
  const positive = candidates.filter(candidate => candidate.positive);
  if (positive.length !== 1 || positive[0].negative) return null;
  return positive[0].ruleId;
}

/**
 * Choose a repair path only when one deterministic rule matches both the
 * immutable source and the stated objective. Ambiguous or unrelated tasks
 * stay in manual review on the GitHub-only route; unsafe inputs remain blocked.
 */
export function planIntelligenceRepairRoute({ baseSha, targetPath, source, objective } = {}) {
  const taskObjective = String(objective || "");
  const candidates = objectiveIntent(taskObjective);
  const positiveCount = candidates.filter(candidate => candidate.positive).length;
  if (positiveCount === 1) {
    const candidate = candidates.find(item => item.positive);
    if (!candidate.negative) {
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
  }

  const sourceCandidates = listDeterministicRepairRules().map(ruleId =>
    buildDeterministicRepairPatch({ ruleId, baseSha, targetPath, source })
  );
  const matchingSource = sourceCandidates.find(candidate => candidate.ok);
  const ambiguousSource = sourceCandidates.some(candidate => candidate.code === "deterministic_pattern_ambiguous");
  const fallbackCode = matchingSource
    ? "objective_not_matched"
    : ambiguousSource
      ? "deterministic_pattern_ambiguous"
      : sourceCandidates[0]?.code;
  if (FALLBACK_CODES.has(fallbackCode)) {
    return {
      ok: true,
      mode: "manual_review_required",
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
