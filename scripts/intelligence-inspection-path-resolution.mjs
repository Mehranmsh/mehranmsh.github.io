import { isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";

/**
 * Resolve a planner-supplied inspection path against the exact immutable tree.
 * Exact paths win. A missing prefixed path may fall back to a unique basename
 * only; ambiguous matches are rejected rather than guessed.
 */
export function resolveExistingInspectionPath(requestedPath, trackedPaths) {
  if (!isAllowedInspectionPath(requestedPath) || !Array.isArray(trackedPaths)) return null;
  const tracked = trackedPaths.filter(path => typeof path === "string" && isAllowedInspectionPath(path));
  const exact = tracked.find(path => path === requestedPath);
  if (exact) return exact;
  const basename = requestedPath.slice(requestedPath.lastIndexOf("/") + 1);
  const matches = tracked.filter(path => path.slice(path.lastIndexOf("/") + 1) === basename);
  return matches.length === 1 ? matches[0] : null;
}
