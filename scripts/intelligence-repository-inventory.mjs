import { isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";

const SOURCE_EXTENSION = /\.(?:mjs|js|jsx|ts|tsx|html|css|json|py|ya?ml)$/i;
const EXCLUDED_SEGMENT = /^(?:node_modules|vendor|dist|build|coverage|\.git|\.next|\.cache)$/i;\nconst WORKFLOW_PATH = /^\\.github\\/workflows\\/[A-Za-z0-9._-]+\\.ya?ml$/i;\n\nfunction isAllowedWorkflowInspectionPath(path) {\n  return typeof path === "string" && path.length <= 240 && WORKFLOW_PATH.test(path) &&\n    !/(?:secret|credential|private[-_]?key|wallet|user[-_]?data|account[-_]?data)/i.test(path);\n}

export function filterRepositoryInventoryPaths(paths) {
  if (!Array.isArray(paths)) return [];
  return [...new Set(paths.filter(path =>
    typeof path === "string" &&
    SOURCE_EXTENSION.test(path) &&
    !path.split("/").some(segment => EXCLUDED_SEGMENT.test(segment)) &&
    isAllowedInspectionPath(path)
  ))].sort();
}

export function getRepositoryModuleKey(path) {
  const parts = String(path || "").split("/");
  return parts.length > 1 ? parts[0] : "root";
}
