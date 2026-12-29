#!/usr/bin/env node
import { readFileSync } from "node:fs";
import ts from "/opt/mehran-tools/node_modules/typescript/lib/typescript.js";

const targetPath = process.argv[2];
if (typeof targetPath !== "string" || !targetPath.trim()) {
  console.error("typescript_syntax_target_required");
  process.exit(2);
}
const extension = targetPath.slice(targetPath.lastIndexOf(".")).toLowerCase();
const scriptKind = extension === ".tsx" ? ts.ScriptKind.TSX
  : extension === ".jsx" ? ts.ScriptKind.JSX
    : extension === ".ts" ? ts.ScriptKind.TS : null;
if (scriptKind === null) {
  console.error("unsupported_typescript_syntax_target");
  process.exit(2);
}
let sourceText;
try {
  sourceText = readFileSync(targetPath, "utf8");
} catch (error) {
  console.error("typescript_syntax_source_unreadable: " + String(error?.message || error).slice(0, 180));
  process.exit(2);
}
const sourceFile = ts.createSourceFile(
  targetPath, sourceText, ts.ScriptTarget.Latest, true, scriptKind
);
if (sourceFile.parseDiagnostics.length) {
  for (const diagnostic of sourceFile.parseDiagnostics.slice(0, 20)) {
    const position = sourceFile.getLineAndCharacterOfPosition(diagnostic.start || 0);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
    console.error(targetPath + ":" + (position.line + 1) + ":" + (position.character + 1) + " " + message);
  }
  process.exit(1);
}
console.log("typescript_syntax_valid: " + targetPath);
