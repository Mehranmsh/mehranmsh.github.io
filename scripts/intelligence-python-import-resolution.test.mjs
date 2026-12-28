import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importedLocalPythonPaths, hasUnresolvedDynamicPythonImports } from "./intelligence-python-import-resolution.mjs";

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
      "from ..models import loader",
      "from ..models.nested import (",
      "    codec as selected_codec,",
      ")",
      "from shared import utils",
      "import os",
      "import installed_package.submodule",
      "import shared.utils as shared_utils",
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


test("flags computed Python dynamic imports as unresolved evidence", () => {
  assert.equal(hasUnresolvedDynamicPythonImports([
    "import importlib as il",
    "il.import_module(module_name)",
    "from importlib import import_module as load",
    "load(build_module_name())",
    "load('shared.' + module_name)",
    "__import__(module_name)"
  ].join("\n")), true);
  assert.equal(hasUnresolvedDynamicPythonImports([
    "import importlib",
    "importlib.import_module('shared.loader')",
    "__import__('shared.other')"
  ].join("\n")), false);
});


test("flags computed dynamic imports through assigned Python loader aliases", () => {
  const sources = [
    ["import importlib as il", "loader = il.import_module", "loader(module_name)"],
    ["from importlib import import_module", "loader = import_module", "loader(module_name)"],
    ["loader = __import__", "loader(module_name)"]
  ];
  for (const source of sources) {
    assert.equal(hasUnresolvedDynamicPythonImports(source.join("\n")), true);
  }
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
      "il.import_module(module_name, package='shared.dynamic_loader')",
      "load_module(build_module_name())"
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
