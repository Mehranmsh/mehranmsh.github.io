import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { checkCssSourceSyntax } from "./intelligence-github-native-tick.mjs";

function fail(code) {
  process.stderr.write(code + "\n");
  process.exitCode = 1;
}

try {
  const [filePath] = process.argv.slice(2);
  if (typeof filePath !== "string" || !filePath || isAbsolute(filePath) ||
      filePath.includes("\\") || filePath.split("/").some(part => !part || part === "." || part === "..") ||
      !/^(?:assets\/css|public\/css)\/[A-Za-z0-9_./-]+\.css$/i.test(filePath)) {
    throw new Error("css_structure_target_invalid");
  }
  const root = realpathSync(process.cwd());
  const absolute = resolve(root, filePath);
  const rel = relative(root, absolute);
  if (!rel || rel.startsWith(".." + sep) || rel === ".." || isAbsolute(rel)) {
    throw new Error("css_structure_path_outside_workspace");
  }
  let cursor = root;
  for (const part of rel.split(sep)) {
    cursor = resolve(cursor, part);
    if (lstatSync(cursor).isSymbolicLink()) throw new Error("css_structure_symlink_rejected");
  }
  if (!lstatSync(absolute).isFile() || realpathSync(absolute) !== absolute) {
    throw new Error("css_structure_non_regular_file");
  }
  const source = readFileSync(absolute, "utf8");
  const result = checkCssSourceSyntax(source);
  if (!result.passed) throw new Error("css_structure_invalid:" + String(result.detail || "unknown"));
} catch (error) {
  fail("css_structure_validation_failed:" + String(error?.message || error).slice(0, 120));
}
