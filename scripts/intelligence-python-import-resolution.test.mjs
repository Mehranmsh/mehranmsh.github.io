import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importedLocalPythonPaths } from "./intelligence-python-import-resolution.mjs";

test("resolves Python absolute and relative imports, package initializers, and excludes external packages", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-imports-"));
  try {
    mkdirSync(join(root, "ai-singer", "tests"), { recursive: true });
    mkdirSync(join(root, "ai-singer", "models", "nested"), { recursive: true });
    mkdirSync(join(root, "shared"), { recursive: true });
    writeFileSync(join(root, "ai-singer", "models", "__init__.py"), "");
    writeFileSync(join(root, "ai-singer", "models", "loader.py"), "");
    writeFileSync(join(root, "ai-singer", "models", "nested", "codec.py"), "");
    writeFileSync(join(root, "shared", "utils.py"), "");
    const importer = "ai-singer/tests/test_loader.py";
    const source = [
      "import importlib as il",
      "from importlib import import_module as load_module",
      "il.import_module('shared.dynamic_loader')",
      "load_module(\"shared.dynamic_nested\")",
      "__import__('shared.alias_loader')",
      "il.import_module(module_name, package='shared.dynamic_loader')",
      "load_module(build_module_name())"
    ].join("\n");
    const result = importedLocalPythonPaths(root, importer, source, path => existsSync(resolve(root, path)));
    assert.deepEqual(result.sort(), [
      "ai-singer/models/__init__.py",
      "ai-singer/models/loader.py",
      "ai-singer/models/nested/codec.py",
      "shared/utils.py",
    ].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("resolves one-level relative imports from the importing package", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-relative-"));
  try {
    mkdirSync(join(root, "pkg", "sub"), { recursive: true });
    writeFileSync(join(root, "pkg", "common.py"), "");
    const result = importedLocalPythonPaths(root, "pkg/sub/module.py", "from .. import common", path => existsSync(resolve(root, path)));
    assert.deepEqual(result, ["pkg/common.py"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test("resolves literal Python dynamic imports through importlib aliases and __import__", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-dynamic-imports-"));
  try {
    mkdirSync(join(root, "shared"), { recursive: true });
    writeFileSync(join(root, "shared", "dynamic_loader.py"), "");
    writeFileSync(join(root, "shared", "dynamic_nested.py"), "");
    writeFileSync(join(root, "shared", "alias_loader.py"), "");
    const source = [
      "import importlib as il",
      "from importlib import import_module as load_module",
      "il.import_module('shared.dynamic_loader')",
      "load_module(\"shared.dynamic_nested\")",
      "__import__('shared.alias_loader')",
      "il.import_module(module_name, package='shared.dynamic_loader')"
      "load_module(build_module_name())",
      "il.import_module(module_name, package=\\"shared.dynamic_loader\\")"
    ].join("\n");
    const result = importedLocalPythonPaths(root, "scripts/test_dynamic.py", source,
      path => existsSync(resolve(root, path)));
    assert.deepEqual(result.sort(), [
      "shared/alias_loader.py",
      "shared/dynamic_loader.py",
      "shared/dynamic_nested.py"
    ].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
