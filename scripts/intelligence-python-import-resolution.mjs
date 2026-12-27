import { dirname, resolve } from "node:path";

function moduleCandidates(root, importer, moduleName, relativeLevel, isSafeFile) {
  const parts = moduleName ? moduleName.split(".").filter(Boolean) : [];
  const importerDirectory = dirname(importer);
  let base;
  if (relativeLevel > 0) {
    const packageRoot = relativeLevel === 1
      ? importerDirectory
      : resolve(importerDirectory, ...Array(relativeLevel - 1).fill(".."));
    base = resolve(root, packageRoot, ...parts);
  } else {
    base = resolve(root, ...parts);
  }
  for (const candidate of [base + ".py", resolve(base, "__init__.py")]) {
    const relativePath = candidate.slice(root.length + 1).replaceAll("\\", "/");
    if (candidate.startsWith(root + "/") && isSafeFile(relativePath)) return relativePath;
  }
  return null;
}

export function importedLocalPythonPaths(root, importer, source, isSafeFile) {
  if (typeof isSafeFile !== "function") return [];
  const found = [];
  const add = (name, level = 0, importedNames = []) => {
    const candidates = [...importedNames.map(item => name ? name + "." + item : item), name];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const path = moduleCandidates(root, importer, candidate, level, isSafeFile);
      if (path && path !== importer && !found.includes(path)) found.push(path);
    }
  };
  for (const line of String(source).split(/\r?\n/)) {
    const fromMatch = /^\s*from\s+([.]*)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?\s+import\s+/u.exec(line);
    if (fromMatch) {
      const imported = line.slice(fromMatch[0].length).split(",")
        .map(value => value.trim().split(/\s+as\s+/i)[0])
        .filter(value => /^[A-Za-z_]\w*$/.test(value));
      add(fromMatch[2] || "", fromMatch[1].length, imported);
      continue;
    }
    const importMatch = /^\s*import\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/u.exec(line);
    if (importMatch) add(importMatch[1], 0);
  }
  return found;
}
