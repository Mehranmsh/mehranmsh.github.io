import { dirname, relative, resolve } from "node:path";

function moduleCandidates(root, importer, moduleName, relativeLevel, isSafeFile) {
  const parts = moduleName ? moduleName.split(".").filter(Boolean) : [];
  const importerDirectory = dirname(importer);
  const base = relativeLevel > 0
    ? resolve(root, importerDirectory, ...Array(relativeLevel - 1).fill(".."), ...parts)
    : resolve(root, ...parts);
  const candidates = [base + ".py", resolve(base, "__init__.py")];
  for (const candidate of candidates) {
    const relativePath = relative(root, candidate).replaceAll("\\", "/");
    if (relativePath && relativePath !== ".." && !relativePath.startsWith("../") &&
        !relativePath.startsWith("/") && isSafeFile(relativePath)) return relativePath;
  }
  return null;
}

function logicalImportStatements(source) {
  const lines = String(source).replace(/\\\r?\n/g, " ").split(/\r?\n/);
  const statements = [];
  let pending = "";
  let depth = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!pending && !/^(?:from\s+|import\s+)/.test(line)) continue;
    pending = pending ? pending + " " + line : line;
    for (const char of line) {
      if (char === "(") depth += 1;
      else if (char === ")") depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && !pending.endsWith("\\")) {
      statements.push(pending.replace(/\s+#.*$/, "").trim());
      pending = "";
    }
  }
  if (pending) statements.push(pending.replace(/\\\s*$/, "").trim());
  return statements;
}

function importedNames(value) {
  return value.replace(/^\(/, "").replace(/\)$/, "").split(",")
    .map(item => item.trim().split(/\s+as\s+/i)[0].trim())
    .filter(item => /^[A-Za-z_]\w*$/.test(item));
}

function dynamicImportedModuleNames(source) {
  const text = String(source);
  const names = new Set();
  const importlibAliases = new Set(["importlib"]);
  const importModuleAliases = new Set(["import_module"]);
  for (const match of text.matchAll(/\bimport\s+importlib(?:\s+as\s+([A-Za-z_]\w*))?/g)) {
    importlibAliases.add(match[1] || "importlib");
  }
  for (const match of text.matchAll(/\bfrom\s+importlib\s+import\s+import_module(?:\s+as\s+([A-Za-z_]\w*))?/g)) {
    importModuleAliases.add(match[1] || "import_module");
  }
  const literal = /^\s*(['"])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\1/;
  const calls = [
    /\b__import__\s*\(\s*/g,
    ...[...importlibAliases].map(alias => new RegExp("\\b" + alias + "\\s*\\.\\s*import_module\\s*\\(\\s*", "g")),
    ...[...importModuleAliases].map(alias => new RegExp("\\b" + alias + "\\s*\\(\\s*", "g"))
  ];
  for (const callPattern of calls) {
    for (const call of text.matchAll(callPattern)) {
      const match = literal.exec(text.slice(call.index + call[0].length));
      if (match) names.add(match[2]);
    }
  }
  return [...names];
}


/** True when Python dynamic-import calls use a computed module expression. */
export function hasUnresolvedDynamicPythonImports(source) {
  const text = String(source || "");
  const importlibAliases = new Set(["importlib"]);
  const importModuleAliases = new Set(["import_module"]);
  for (const match of text.matchAll(/\bimport\s+importlib(?:\s+as\s+([A-Za-z_]\w*))?/g)) {
    importlibAliases.add(match[1] || "importlib");
  }
  for (const match of text.matchAll(/\bfrom\s+importlib\s+import\s+import_module(?:\s+as\s+([A-Za-z_]\w*))?/g)) {
    importModuleAliases.add(match[1] || "import_module");
  }
  const computedCalls = [
    /\b__import__\s*\(\s*(?!["'])/,
    ...[...importlibAliases].map(alias =>
      new RegExp("\\b" + alias + "\\s*\\.\\s*import_module\\s*\\(\\s*(?!['\"])")),
    ...[...importModuleAliases].map(alias =>
      new RegExp("\\b" + alias + "\\s*\\(\\s*(?!['\"])"))
  ];
  const assignedAliases = new Set();
  for (const match of text.matchAll(/\b([A-Za-z_]\w*)\s*=\s*(?:[A-Za-z_]\w*\s*\.\s*import_module|import_module|__import__)\b/g)) {
    assignedAliases.add(match[1]);
  }
  const aliasedCall = [...assignedAliases].some(alias =>
    new RegExp("\\b" + alias + "\\s*\\(").test(text));
  const literalComposition = "(['\"])[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*\\1\\s*[+%]";
  if (new RegExp("\\b__import__\\s*\\(\\s*" + literalComposition).test(text)) return true;
  return aliasedCall || computedCalls.some(pattern => pattern.test(text)) ||
    [...importModuleAliases].some(alias =>
      new RegExp("\\b" + alias + "\\s*\\(\\s*" + literalComposition).test(text)) ||
    [...importlibAliases].some(alias =>
      new RegExp("\\b" + alias + "\\s*\\.\\s*import_module\\s*\\(\\s*" + literalComposition).test(text));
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
    const fromMatch = /^from\s+([.]*)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?\s+import\s+(.+)$/u.exec(statement);
    if (fromMatch) {
      add(fromMatch[2] || "", fromMatch[1].length, importedNames(fromMatch[3]));
      continue;
    }
    const importMatch = /^import\s+(.+)$/u.exec(statement);
    if (importMatch) {
      for (const name of importMatch[1].split(",")) {
        const moduleName = name.trim().split(/\s+as\s+/i)[0];
        if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(moduleName)) add(moduleName);
      }
    }
  }
  for (const moduleName of dynamicImportedModuleNames(source)) add(moduleName);
  return found;
}
