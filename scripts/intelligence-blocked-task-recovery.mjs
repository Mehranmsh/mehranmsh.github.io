import { classifyIntelligenceFailure } from "./intelligence-error-quarantine.mjs";

const ALLOWED_ACTIONS = new Set([
  "repository_quality_check",
  "service_health_report",
  "source_security_audit",
  "inspect_repository",
  "run_repository_tests",
  "propose_code_patch"
]);
const SAFE_DIAGNOSTIC_KEYS = ["actionType", "diagnostic", "failureCode", "stage"];

function readSafeDiagnostic(resultText, actionType) {
  if (typeof resultText !== "string" || resultText.length > 3000) return null;
  let parsed;
  try { parsed = JSON.parse(resultText); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const keys = Object.keys(parsed).sort();
  if (keys.length !== SAFE_DIAGNOSTIC_KEYS.length ||
      keys.some((key, index) => key !== SAFE_DIAGNOSTIC_KEYS[index])) return null;
  if (parsed.actionType !== actionType || !ALLOWED_ACTIONS.has(actionType)) return null;
  if (typeof parsed.failureCode !== "string" || !/^[a-z0-9_]{1,80}$/.test(parsed.failureCode)) return null;
  if (typeof parsed.stage !== "string" || !/^[a-z0-9_]{1,80}$/.test(parsed.stage)) return null;
  if (parsed.diagnostic !== "Executor failure classified by an allowlisted signature." &&
      parsed.diagnostic !== "Executor failure requires additional bounded evidence.") return null;
  return parsed;
}

/**
 * Requeues only legacy blocked tasks whose persisted, sanitized executor
 * diagnostic proves a transient failure. It never resets attempts or bypasses
 * approval, quarantine, dependency, action-scope, or retry-budget controls.
 */
export function planBlockedTransientTaskRecovery(row, now = Date.now()) {
  if (!row || row.status !== "blocked" || row.last_error_code !== "non_retryable_agent_error") return null;
  if (row.requires_approval !== 0 && row.requires_approval !== false) return null;
  if (!["mehran_intelligence", "shared"].includes(row.assigned_to)) return null;
  if (row.quarantined === true) return null;
  if (typeof row.action_type !== "string" || !ALLOWED_ACTIONS.has(row.action_type)) return null;
  const attempts = Number(row.attempts ?? 0);
  const maxAttempts = Number(row.max_attempts ?? 3);
  if (!Number.isInteger(attempts) || !Number.isInteger(maxAttempts) ||
      attempts < 0 || maxAttempts < 1 || attempts >= maxAttempts) return null;
  const diagnostic = readSafeDiagnostic(row.result_text, row.action_type);
  if (!diagnostic || classifyIntelligenceFailure(JSON.stringify(diagnostic)).kind !== "transient") return null;
  const timestamp = Number(now);
  if (!Number.isFinite(timestamp) || !Number.isFinite(new Date(timestamp).getTime())) return null;
  const delaySeconds = Math.min(3600, 30 * (2 ** Math.max(0, attempts - 1)));
  const nextAttemptAt = new Date(timestamp + delaySeconds * 1000);
  if (!Number.isFinite(nextAttemptAt.getTime())) return null;
  return {
    nextStatus: "retry_wait",
    nextAttemptAt: nextAttemptAt.toISOString(),
    delaySeconds,
    failureCode: diagnostic.failureCode
  };
}
