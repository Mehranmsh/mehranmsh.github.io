import { sanitizeIntelligenceProviderAttempts } from "./intelligence-safe-provider-diagnostics.mjs";

const ALLOWED_OPERATIONS = new Set(["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"]);
const ALLOWED_METHODS = new Set(["GET","POST","PUT","PATCH","DELETE","OTHER"]);
const ALLOWED_NAMES = new Set(["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"]);
const ALLOWED_TRANSPORT = new Set(["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"]);

export function sanitizeIntelligenceRequestFailure(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  if (!ALLOWED_OPERATIONS.has(item.apiOperation) || !ALLOWED_METHODS.has(item.httpMethod)) return null;
  return {
    apiOperation: item.apiOperation,
    // Opaque run-scoped ID only; never export URLs, headers, payloads, or credentials.
    traceId: typeof item.traceId === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(item.traceId) ? item.traceId : null,
    httpMethod: item.httpMethod,
    httpStatus: Number.isInteger(item.httpStatus) && item.httpStatus >= 100 && item.httpStatus <= 599 ? item.httpStatus : null,
    requestAttempt: Number.isInteger(item.requestAttempt) && item.requestAttempt >= 1 && item.requestAttempt <= 3 ? item.requestAttempt : null,
    apiElapsedMs: Number.isInteger(item.apiElapsedMs) && item.apiElapsedMs >= 0 ? Math.min(item.apiElapsedMs, 600000) : null,
    errorName: ALLOWED_NAMES.has(item.errorName) ? item.errorName : null,
    transportCode: ALLOWED_TRANSPORT.has(item.transportCode) ? item.transportCode : null,
    stage: /^[a-z0-9_]{1,48}$/.test(String(item.stage || "")) ? item.stage : "unknown_stage",
    diagnosticCode: /^[a-z0-9_]{1,80}$/.test(String(item.code || "")) ? item.code : null,
    diagnosticOperation: /^[a-z0-9_]{1,80}$/.test(String(item.operation || "")) ? item.operation : null,
    diagnosticElapsedMs: Number.isInteger(item.elapsedMs) && item.elapsedMs >= 0
      ? Math.min(item.elapsedMs, 600000) : null,
    providerAttempts: sanitizeIntelligenceProviderAttempts(item.providerAttempts)
  };
}


// Parse bounded, complete log lines before sanitizing. The previous inline
// regex silently ignored valid records longer than 1,600 characters.
export function extractIntelligenceRequestFailures(log, limit = 30) {
  if (typeof log !== "string" || !Number.isInteger(limit) || limit < 1) return [];
  const prefix = "[request-failure] ";
  const failures = [];
  for (const line of log.split(/\\r?\\n/)) {
    if (!line.startsWith(prefix) || line.length > 32768) continue;
    try {
      const safe = sanitizeIntelligenceRequestFailure(JSON.parse(line.slice(prefix.length)));
      if (safe) failures.push(safe);
    } catch {
      // Ignore malformed or oversized log records; never emit their raw content.
    }
    if (failures.length >= Math.min(limit, 100)) break;
  }
  return failures;
}
