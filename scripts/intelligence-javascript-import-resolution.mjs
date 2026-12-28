import { dirname, relative, resolve } from "node:path";

const RELATIVE_SPECIFIER = /^(?:\.{1,2})\//;
const IMPORT_REFERENCES = /\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)|\brequire\.resolve\s*\(\s*["']([^"']+)["']\s*\)/g;
const EXTENSIONS = [".mjs", ".js", ".cjs", ".jsx", ".ts", ".tsx", ".py"];

function candidatesFor(base) {
  if (/\.[A-Za-z0-9]+$/.test(base)) return [base];
  return [
    ...EXTENSIONS.map(extension => base + extension),
    ...EXTENSIONS.map(extension => resolve(base, "index" + extension))
  ];
}

function safeRelativePath(root, candidate, isSafeFile) {
  const relativePath = relative(root, candidate).replaceAll("\\", "/");
  if (!relativePath || relativePath === ".." || relativePath.startsWith("../") ||
      relativePath.startsWith("/") || relativePath.split("/").some(part => !part || part === "." || part === "..")) {
    return null;
  }
  return isSafeFile(relativePath) ? relativePath : null;
}


/** True when a dynamic JavaScript import cannot be statically resolved to a literal specifier. */
export function hasUnresolvedDynamicJavaScriptImports(source) {
  const text = String(source || "");
  const computedCall = /\b(?:import|require)\s*\(\s*(?!["'])|\brequire\.resolve\s*\(\s*(?!["'])/;
  const composedLiteral = /\b(?:import|require(?:\.resolve)?)\s*\(\s*(['"])[^'"]*\1\s*[+%]/;
  const aliases = new Set();
  for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require(?:\.resolve)?\s*;?/g)) {
    aliases.add(match[1]);
  }
  const aliasedCall = [...aliases].some(alias => new RegExp("\\b" + alias + "\\s*\\(").test(text));
  return computedCall.test(text) || composedLiteral.test(text) || aliasedCall;
}

export function importedLocalJavaScriptPaths(root, importer, source, isSafeFile) {
  if (typeof root !== "string" || typeof importer !== "string" ||
      typeof source !== "string" || typeof isSafeFile !== "function") return [];
  const found = [];
  for (const match of source.matchAll(IMPORT_REFERENCES)) {
    const specifier = match[1] || match[2] || match[3] || match[4];
    if (typeof specifier !== "string" || !RELATIVE_SPECIFIER.test(specifier)) continue;
    const base = resolve(root, dirname(importer), specifier);
    const resolved = candidatesFor(base)
      .map(candidate => safeRelativePath(root, candidate, isSafeFile))
      .find(Boolean);
    if (resolved && resolved !== importer && !found.includes(resolved)) found.push(resolved);
  }
  return found;
}
