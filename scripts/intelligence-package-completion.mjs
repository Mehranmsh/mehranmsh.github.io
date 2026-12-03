export function areRequiredIntelligenceTasksComplete(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { total, completed, optionalPendingCount } = input;
  if (!Number.isSafeInteger(total) || total < 1 ||
      !Number.isSafeInteger(completed) || completed < 0 ||
      !Number.isSafeInteger(optionalPendingCount) || optionalPendingCount < 0 ||
      completed > Number.MAX_SAFE_INTEGER - optionalPendingCount) {
    return false;
  }
  return completed + optionalPendingCount === total;
}
