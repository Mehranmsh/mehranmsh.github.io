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
  const graph = new Map([...sources.keys()].map((file) => [file, new Set()]));
  const unresolved = [];
  const importPattern = /(?:\bimport\s+(?:[^"'()]*?\s+from\s*)?|\bexport\s+[^"'()]*?\s+from\s*|\brequire\s*\(|\bimport\s*\()(["'])(\.\.?\/[^"'\n]+)\1/g;
  for (const [file, source] of sources) {
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[2];
      const target = resolveLocalImport(file, specifier, new Set(sources.keys()));
      if (target) graph.get(file).add(target);
      else if (specifier.startsWith(".")) unresolved.push({ from: file, specifier });
    }
  }
  const state = new Map();
  const stack = [];
  const cycles = [];
  const cycleKeys = new Set();
  function visit(file) {
    state.set(file, 1);
    stack.push(file);
    for (const target of graph.get(file) || []) {
      if (state.get(target) === 1) {
        const start = stack.indexOf(target);
        const cycle = [...stack.slice(start), target];
        const key = cycle.slice(0, -1).sort().join("|");
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(cycle.slice(0, 12));
        }
      } else if (!state.has(target)) visit(target);
    }
    stack.pop();
    state.set(file, 2);
  }
  for (const file of graph.keys()) if (!state.has(file)) visit(file);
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
