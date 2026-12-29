import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { importedLocalJavaScriptPaths, hasUnresolvedDynamicJavaScriptImports } from "./intelligence-javascript-import-resolution.mjs";

test("resolves extensionless files and directory index modules across import forms", () => {
  const root = mkdtempSync(resolve(tmpdir(), "mehran-js-import-resolution-"));
  try {
    mkdirSync(resolve(root, "scripts"), { recursive: true });
    mkdirSync(resolve(root, "modules", "directory-entry"), { recursive: true });
    writeFileSync(resolve(root, "modules", "plain-module.mjs"), "");
    writeFileSync(resolve(root, "modules", "directory-entry", "index.js"), "");
    writeFileSync(resolve(root, "modules", "cjs-entry.cjs"), "");
    writeFileSync(resolve(root, "scripts", "self.mjs"), "");
    const source = [
      "import { run } from '../modules/plain-module';",
      "export { run as forwarded } from '../modules/directory-entry';",
      "const legacy = require('../modules/cjs-entry');",
      "const lazy = import('../modules/directory-entry');",
      "require.resolve('../modules/plain-module');",
      "import(variableName);",
      "require(buildModuleName());",
      "import 'external-package';"
    ].join("\n");
    const result = importedLocalJavaScriptPaths(
      root, "scripts/self.mjs", source,
      path => existsSync(resolve(root, path))
    );
    assert.deepEqual(result, [
      "modules/plain-module.mjs",
      "modules/directory-entry/index.js",
      "modules/cjs-entry.cjs"
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("resolves extensionless TypeScript and JSX imports", () => {
  const root = mkdtempSync(resolve(tmpdir(), "mehran-js-ts-import-resolution-"));
  try {
    mkdirSync(resolve(root, "scripts"), { recursive: true });
    mkdirSync(resolve(root, "modules"), { recursive: true });
    writeFileSync(resolve(root, "modules", "typed-module.ts"), "export const typed = true;\n");
    writeFileSync(resolve(root, "modules", "view.tsx"), "export const View = () => null;\n");
    const result = importedLocalJavaScriptPaths(
      root, "scripts/self.mjs",
      "import { typed } from '../modules/typed-module';\nimport { View } from '../modules/view';",
      path => existsSync(resolve(root, path))
    );
    assert.deepEqual(result, ["modules/typed-module.ts", "modules/view.tsx"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("flags computed and composed dynamic imports as unresolved evidence", () => {
  assert.equal(hasUnresolvedDynamicJavaScriptImports([
    "import(moduleName);",
    "require(buildName());",
    'import("./modules/" + moduleName);',
    "import(`./modules/\u0024{name}.mjs`);"
  ].join("\n")), true);
  assert.equal(hasUnresolvedDynamicJavaScriptImports([
    'import("./modules/known.mjs");',
    'require("./legacy.cjs");'
  ].join("\n")), false);
});


test("fails closed on aliased CommonJS require and require.resolve calls", () => {
  assert.equal(hasUnresolvedDynamicJavaScriptImports([
    "const load = require;",
    'load("./modules/static.mjs");',
    "const resolveModule = require.resolve;",
    'resolveModule("./modules/other.mjs");'
  ].join("\n")), true);
});

test("rejects traversal and non-relative package specifiers", () => {
  const root = mkdtempSync(resolve(tmpdir(), "mehran-js-import-boundary-"));
  try {
    mkdirSync(resolve(root, "scripts"), { recursive: true });
    writeFileSync(resolve(root, "outside.js"), "");
    const source = [
      "import '../../../outside.js';",
      "import 'package-name';",
      "require('../../etc/passwd');"
    ].join("\n");
    const result = importedLocalJavaScriptPaths(
      root, "scripts/self.mjs", source,
      path => existsSync(resolve(root, path))
    );
    assert.deepEqual(result, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("root-cause runner uses the safe JavaScript resolver for every graph depth", () => {
  const runner = readFileSync(new URL("./intelligence-github-native-root-cause-analysis-runner.mjs", import.meta.url), "utf8");
  assert.equal(runner.includes("importedLocalPaths"), false);
  assert.ok((runner.match(/importedLocalJavaScriptPaths/g) || []).length >= 2);
  assert.match(runner, /collectBoundedDependencyPaths/);
  assert.match(runner, /resolveDependencies: path =>/);
  assert.ok(runner.includes("isAllowedInspectionPath(path)"));
  assert.ok(runner.includes("SOURCE_EXTENSION.test(path)"));
  assert.ok(runner.includes("unsupported_source_candidate_format"));
  assert.ok(runner.includes("unsupported_source_target_format"));
});
