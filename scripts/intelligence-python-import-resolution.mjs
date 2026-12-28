import { dirname, relative, resolve } from "node:path";

function moduleCandidates(root, importer, moduleName, relativeLevel, isSafeFile) {
  const parts = moduleName ? moduleName.split(".").filter(Boolean) : [];
  const importerDirectory = dirname(importer);
  const base = relativeLevel > 0
    ? resolve(root, importerDirectory, ...Array(relativeLevel - 1).fill(".."), ...parts)
    : resolve(root, ...parts);
  const candidates = [base + ".py", resolve(base, "__init__.py")];
  for (const candidate of candidates) {
    const relativePath = relative(root, candidate).replaceAll("\\\\", "/");
    if (relativePath && relativePath !== ".." && !relativePath.startsWith("../") &&
        !relativePath.startsWith("/") && isSafeFile(relativePath)) return relativePath;
  }
  return null;
}

function logicalImportStatements(source) {
  const lines = String(source).replace(/\\\\\\r?\\n/g, " ").split(/\\r?\\n/);
  const statements = [];
  let pending = "";
  let depth = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!pending && !/^(?:from\\s+|import\\s+)/.test(line)) continue;
    pending = pending ? pending + " " + line : line;
    for (const char of line) {
      if (char === "(") depth += 1;
      else if (char === ")") depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && !pending.endsWith("\\\\")) {
      statements.push(pending.replace(/\\s+#.*$/, "").trim());
      pending = "";
    }
  }
  if (pending) statements.push(pending.replace(/\\\\\\s*$/, "").trim());
  return statements;
}

function importedNames(value) {
  return value.replace(/^\\(/, "").replace(/\\)$/, "").split(",")
    .map(item => item.trim().split(/\\s+as\\s+/i)[0].trim())
    .filter(item => /^[A-Za-z_]\\w*$/.test(item));
}

export function importedLocalPythonPaths(root, importer, source, isSafeFile) {
  if (typeof isSafeFile !== "function" || typeof root !== "string" ||
      typeof importer !== "string" || !importer.endsWith(".py")) return [];
  const found = [];
  const add = (name, level = 0, names = []) => {
    const candidates = [...names.map(item => name ? name + "." + item : item), name];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const path = moduleCandidates(root, importer, candidate, level, isSafeFile);
      if (path && path !== importer && !found.includes(path)) found.push(path);
    }
  };
  for (const statement of logicalImportStatements(source)) {
    const fromMatch = /^from\\s+([.]*)([A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*)?\\s+import\\s+(.+)$/u.exec(statement);
    if (fromMatch) {
      add(fromMatch[2] || "", fromMatch[1].length, importedNames(fromMatch[3]));
      continue;
    }
    const importMatch = /^import\\s+(.+)$/u.exec(statement);
    if (importMatch) {
      for (const name of importMatch[1].split(",")) {
        const moduleName = name.trim().split(/\\s+as\\s+/i)[0];
        if (/^[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*$/.test(moduleName)) add(moduleName);
      }
    }
  }
  return found;
}
