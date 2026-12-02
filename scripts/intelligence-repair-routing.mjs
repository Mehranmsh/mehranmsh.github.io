import { buildDeterministicRepairPatch } from "./intelligence-deterministic-repair.mjs";

const FALLBACK_CODES = new Set([
  "deterministic_pattern_not_found",
  "deterministic_pattern_ambiguous"
]);

/**
 * Choose the safest repair generation path for an already verified immutable source.
 * Only a valid source with no unique deterministic match may reach the quota-guarded AI path.
 */
export function planIntelligenceRepairRoute({ baseSha, targetPath, source } = {}) {
  const deterministic = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-debugger-v1",
    baseSha,
    targetPath,
    source
  });
  if (deterministic.ok) {
    return {
      ok: true,
      mode: "deterministic_no_ai",
      repairRuleId: deterministic.ruleId,
      reason: "unique_deterministic_match"
    };
  }
  if (FALLBACK_CODES.has(deterministic.code)) {
    return {
      ok: true,
      mode: "quota_guarded_ai_fallback",
      repairRuleId: null,
      reason: deterministic.code
    };
  }
  return {
    ok: false,
    mode: "blocked",
    repairRuleId: null,
    reason: deterministic.code || "deterministic_route_rejected"
  };
}
