import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import ts from "/usr/local/lib/node_modules/typescript/lib/typescript.js";

const target = process.argv[2] || "";
if (process.argv.length !== 3 || typeof target !== "string" ||
    target.length > 240 || target.startsWith("/") || target.includes("\\") ||
    target.split("/").some(part => !part || part === "." || part === "..") ||
    !/\.(?:jsx|ts|tsx)$/i.test(target)) {
  process.stderr.write("typescript_validation_target_rejected\\n");
  process.exit(2);
}

const root = realpathSync(process.cwd());
const absolute = resolve(root, target);
const rel = relative(root, absolute);
if (!rel || rel === ".." || rel.startsWith(".." + sep) || rel.startsWith("/")) {
  process.stderr.write("typescript_validation_path_outside_workspace\\n");
  process.exit(2);
}
const stat = lstatSync(absolute);
if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) {
  process.stderr.write("typescript_validation_target_not_regular_or_too_large\\n");
  process.exit(2);
}
const bytes = readFileSync(absolute);
let source;
try {
  source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
} catch {
  process.stderr.write("typescript_validation_invalid_utf8\\n");
  process.exit(2);
}

const result = ts.transpileModule(source, {
  fileName: target,
  reportDiagnostics: true,
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    sourceMap: false,
    inlineSourceMap: false
  }
});
const errors = (result.diagnostics || []).filter(item =>
  item.category === ts.DiagnosticCategory.Error
);
if (errors.length) {
  for (const diagnostic of errors) {
    const location = diagnostic.file && Number.isInteger(diagnostic.start)
      ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : null;
    const prefix = location ? target + ":" + (location.line + 1) + ":" + (location.character + 1) + ": " : "";
    process.stderr.write(prefix + ts.flattenDiagnosticMessageText(diagnostic.messageText, "\\n") + "\\n");
  }
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  success: true,
  target,
  sourceSha256: createHash("sha256").update(bytes).digest("hex"),
  syntaxDiagnostics: 0,
  semanticTypeChecking: false
}) + "\\n");
