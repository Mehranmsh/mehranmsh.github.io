/**
 * Exact source-path allowlist for validating persisted repository-inspection
 * checkpoints. This is intentionally broader than one inventory batch: each
 * task is still limited to six files and the executor applies its own path and
 * size guards before reading source.
 */
const ALLOWED_PATHS = new Set([
  "index.html",
  "worker.js",
  "scripts/intelligence-agent.mjs",
  "scripts/intelligence-capabilities.mjs",
  "scripts/intelligence-capabilities.test.mjs",
  "scripts/intelligence-inbox-schema.mjs",
  "scripts/intelligence-inbox-schema.test.mjs",
  "scripts/intelligence-patch-policy.mjs",
  "scripts/intelligence-remediation-planner.mjs",
  "scripts/intelligence-remediation-planner.test.mjs",
  "scripts/intelligence-routine-planner.mjs",
  "scripts/intelligence-routine-planner.test.mjs",
  "scripts/intelligence-self-improvement.mjs",
  "scripts/intelligence-self-improvement.test.mjs",
  "scripts/intelligence-patch-generation-service.mjs",
  "scripts/intelligence-private-patch-store.mjs",
  "scripts/intelligence-proposal-pr-runner.mjs",
  ".github/workflows/mehran-intelligence-runner.yml",
  ".github/workflows/intelligence-proposal-pr-runner.yml",
  "docs/INTELLIGENCE_EXECUTION_PROTOCOL.md"
]);

export function isAllowedIntelligenceInspectionCheckpointPath(path) {
  return typeof path === "string" && ALLOWED_PATHS.has(path);
}

export function getIntelligenceInspectionCheckpointPaths() {
  return [...ALLOWED_PATHS];
}
