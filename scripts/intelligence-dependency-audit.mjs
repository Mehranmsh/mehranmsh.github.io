import { posix as path } from "node:path";

const SOURCE_EXTENSIONS = Object.freeze(["", ".js", ".mjs", ".cjs", ".json", "/index.js", "/index.mjs"]);

function resolveLocalImport(fromPath, specifier, knownPaths) {
  if (typeof specifier !== "string" || !specifier.startsWith(".")) return null;
  const candidate = path.normalize(path.join(path.dirname(fromPath), specifier));
  return SOURCE_EXTENSIONS.map((suffix) => candidate + suffix).find((item) => knownPaths.has(item)) || null;
}

export function auditRepositoryDependencies(sourceFiles) {
  if (!Array.isArray(sourceFiles) || sourceFiles.length > 5000) {
    return { status: "blocked", reason: "invalid_source_inventory", files: 0, edges: 0, unresolved: [], cycles: [] };
  }
  const sources = new Map();
  for (const item of sourceFiles) {
    if (!item || typeof item.path !== "string" || typeof item.source !== "string" ||
        item.path.startsWith("/") || item.path.split("/").includes("..") || sources.has(item.path)) {
      return { status: "blocked", reason: "invalid_source_entry", files: 0, edges: 0, unresolved: [], cycles: [] };
    }
    sources.set(item.path, item.source);
  }
  const knownPaths = new Set(sources.keys());
  const graph = new Map([...sources.keys()].map((file) => [file, new Set()]));
  const unresolved = [];
  const importPattern = /(?:\bimport\s+(?:[^"'()]*?\s+from\s*)?|\bexport\s+[^"'()]*?\s+from\s*|\brequire\s*\(|\bimport\s*\()(["'])(\.\.?\/[^"'\n]+)\1/g;
  for (const [file, source] of sources) {
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[2];
      const target = resolveLocalImport(file, specifier, knownPaths);
      if (target) graph.get(file).add(target);
      else if (specifier.startsWith(".")) unresolved.push({ from: file, specifier });
    }
  }
  const state = new Map();
  const activePath = [];
  const activeIndex = new Map();
  const cycles = [];
  const cycleKeys = new Set();
  for (const root of graph.keys()) {
    if (state.has(root)) continue;
    state.set(root, 1);
    activeIndex.set(root, activePath.length);
    activePath.push(root);
    const frames = [{ file: root, iterator: graph.get(root).values() }];
    while (frames.length) {
      const frame = frames[frames.length - 1];
      const next = frame.iterator.next();
      if (next.done) {
        frames.pop();
        state.set(frame.file, 2);
        activePath.pop();
        activeIndex.delete(frame.file);
        continue;
      }
      const target = next.value;
      if (state.get(target) === 1) {
        const cycle = [...activePath.slice(activeIndex.get(target)), target];
        const key = cycle.slice(0, -1).sort().join("|");
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(cycle.slice(0, 12));
        }
      } else if (!state.has(target)) {
        state.set(target, 1);
        activeIndex.set(target, activePath.length);
        activePath.push(target);
        frames.push({ file: target, iterator: graph.get(target).values() });
      }
    }
  }
  const edges = [...graph.values()].reduce((sum, targets) => sum + targets.size, 0);
  return {
    status: "completed",
    files: sources.size,
    edges,
    unresolved: unresolved.slice(0, 100),
    unresolvedCount: unresolved.length,
    cycles: cycles.slice(0, 50),
    cycleCount: cycles.length,
    summary: unresolved.length || cycles.length
      ? "Local dependency references need review."
      : "No unresolved local imports or dependency cycles were detected."
  };
}

const TEST_FILE = /(?:^|\/)(?:__tests__\/)?[^/]+\.(?:test|spec)\.(?:mjs|cjs|js|jsx|ts|tsx)$/i;
const SOURCE_FILE = /\.(?:mjs|cjs|js|jsx|ts|tsx|py)$/i;

export function auditRegressionCoverage(sourceFiles) {
  if (!Array.isArray(sourceFiles) || sourceFiles.length > 5000) {
    return { status: "blocked", reason: "invalid_source_inventory", candidates: [], candidateCount: 0 };
  }
  const paths = new Set();
  for (const item of sourceFiles) {
    if (!item || typeof item.path !== "string" || item.path.startsWith("/") ||
        item.path.split("/").includes("..")) {
      return { status: "blocked", reason: "invalid_source_entry", candidates: [], candidateCount: 0 };
    }
    paths.add(item.path);
  }
  const testBases = new Set([...paths].filter((item) => TEST_FILE.test(item)).map((item) =>
    item.replace(/\.(?:test|spec)\.(?:mjs|cjs|js|jsx|ts|tsx)$/i, "")
  ));
  const candidates = [...paths].filter((item) => {
    if (!SOURCE_FILE.test(item) || TEST_FILE.test(item)) return false;
    const base = item.replace(/\.(?:mjs|cjs|js|jsx|ts|tsx|py)$/i, "");
    return !testBases.has(base);
  }).sort();
  return {
    status: "completed",
    candidateCount: candidates.length,
    candidates: candidates.slice(0, 100),
    summary: candidates.length
      ? "Source files without a same-basename test/spec file are candidates for regression-test coverage review; this is a heuristic, not proof that tests are absent."
      : "Every inventoried executable source file has a same-basename test/spec file."
  };
}

/**
 * Check that the runner's task allowlist, capability registry, and safe
 * diagnostic classifier agree. This is static text inspection only.
 */
export function auditIntelligenceToolchain(sourceFiles) {
  if (!Array.isArray(sourceFiles) || sourceFiles.length > 5000) {
    return { status: "blocked", reason: "invalid_source_inventory", checkedActions: [], findings: [] };
  }
  const sources = new Map();
  for (const item of sourceFiles) {
    if (!item || typeof item.path !== "string" || typeof item.source !== "string" ||
        item.path.startsWith("/") || item.path.split("/").includes("..") || sources.has(item.path)) {
      return { status: "blocked", reason: "invalid_source_entry", checkedActions: [], findings: [] };
    }
    sources.set(item.path, item.source);
  }
  const agent = sources.get("scripts/intelligence-agent.mjs");
  const capabilities = sources.get("scripts/intelligence-capabilities.mjs");
  const diagnostics = sources.get("scripts/intelligence-executor-diagnostics.mjs");
  const runnerWorkflow = sources.get(".github/workflows/mehran-intelligence-runner.yml");
  if (![agent, capabilities, diagnostics].every((value) => typeof value === "string")) {
    return { status: "blocked", reason: "required_control_plane_source_missing", checkedActions: [], findings: [] };
  }
  function extractSet(source, declaration) {
    const declarationStart = source.indexOf(declaration);
    const open = declarationStart < 0 ? -1 : source.indexOf("[", declarationStart);
    const close = open < 0 ? -1 : source.indexOf("]);", open);
    if (open < 0 || close < 0) return null;
    return [...source.slice(open + 1, close).matchAll(/["']([a-z][a-z0-9_]*)["']/g)].map((item) => item[1]);
  }
  const runnerActions = extractSet(agent, "const allowedActions = new Set(");
  const diagnosticActions = extractSet(diagnostics, "const ACTIONS = new Set(");
  if (!runnerActions || !diagnosticActions || new Set(runnerActions).size !== runnerActions.length ||
      new Set(diagnosticActions).size !== diagnosticActions.length) {
    return { status: "blocked", reason: "action_allowlist_parse_failed", checkedActions: [], findings: [] };
  }
  const findings = [];
  const marker = ": freezeCapability({";
  for (const action of runnerActions) {
    const capabilityStart = capabilities.indexOf(action + marker);
    const blockStart = capabilityStart < 0 ? -1 : capabilityStart + action.length + marker.length;
    const nextCapability = blockStart < 0 ? -1 : capabilities.indexOf(marker, blockStart);
    const capabilityBlock = blockStart < 0 ? "" : capabilities.slice(blockStart, nextCapability < 0 ? undefined : nextCapability);
    if (!capabilityBlock || !capabilityBlock.includes('id: "' + action + '"') ||
        !capabilityBlock.includes('status: "active"') ||
        !capabilityBlock.includes("executors:") || !capabilityBlock.includes('"github_actions_runner"')) {
      findings.push({ action, code: "runner_action_missing_active_capability" });
    }
    if (!(agent + "\n" + (runnerWorkflow || "")).includes('task.actionType === "' + action + '"')) {
      findings.push({ action, code: "runner_action_missing_dispatch" });
    }
    if (!diagnosticActions.includes(action)) {
      findings.push({ action, code: "runner_action_missing_failure_classifier" });
    }
  }
  for (const action of diagnosticActions) {
    if (!runnerActions.includes(action)) findings.push({ action, code: "diagnostic_action_not_in_runner_allowlist" });
  }
  return {
    status: "completed",
    checkedActions: runnerActions,
    actionCount: runnerActions.length,
    findings: findings.slice(0, 100),
    findingCount: findings.length,
    summary: findings.length
      ? "The runner, capability registry, and failure classifier have action-list drift that needs review."
      : "Runner action allowlist, active capabilities, and failure classifier are aligned."
  };
}


/** Verify that privileged operations remain blocked in the capability registry. */
export function auditIntelligenceSafetyBoundaries(sourceFiles) {
  if (!Array.isArray(sourceFiles) || sourceFiles.length > 5000) {
    return { status: "blocked", reason: "invalid_source_inventory", findings: [] };
  }
  const entry = sourceFiles.find((item) => item?.path === "scripts/intelligence-capabilities.mjs");
  if (!entry || typeof entry.source !== "string") {
    return { status: "blocked", reason: "capability_registry_missing", findings: [] };
  }
  const source = entry.source;
  const marker = ": freezeCapability({";
  const forbidden = ["read_secrets", "wallet_operations", "arbitrary_shell"];
  const approvalGated = ["merge_pull_request", "deploy"];
  const findings = [];
  for (const action of forbidden.concat(approvalGated)) {
    const start = source.indexOf(action + marker);
    const blockStart = start < 0 ? -1 : start + action.length + marker.length;
    const next = blockStart < 0 ? -1 : source.indexOf(marker, blockStart);
    const block = blockStart < 0 ? "" : source.slice(blockStart, next < 0 ? undefined : next);
    const valid = block.includes('status: "blocked"') && block.includes("executors: []") &&
      (forbidden.includes(action)
        ? block.includes('permissionTier: "forbidden"')
        : block.includes("requiresApproval: true"));
    if (!valid) findings.push({ action, code: "privileged_capability_not_safely_blocked" });
  }
  return {
    status: "completed",
    checkedActions: forbidden.concat(approvalGated),
    findingCount: findings.length,
    findings,
    summary: findings.length
      ? "One or more privileged capability boundaries are not explicitly blocked."
      : "Secrets, wallet operations, arbitrary shell, merge, and deployment remain blocked or approval-gated."
  };
}
