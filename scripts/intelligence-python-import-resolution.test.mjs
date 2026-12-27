import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importedLocalPythonPaths } from "./intelligence-python-import-resolution.mjs";

test("resolves Python relative and absolute repository imports but ignores external packages", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-imports-"));
  try {
    mkdirSync(join(root, "ai-singer", "models"), { recursive: true });
    mkdirSync(join(root, "shared"), { recursive: true });
    writeFileSync(join(root, "ai-singer", "models", "__init__.py"), "");
    writeFileSync(join(root, "ai-singer", "models", "loader.py"), "");
    writeFileSync(join(root, "shared", "utils.py"), "");
    const importer = "ai-singer/tests/test_loader.py";
    const source = ["from ..models import loader", "from shared import utils", "import os", "import installed_package.submodule"].join("\n");
    const result = importedLocalPythonPaths(root, importer, source, path => existsSync(resolve(root, path)));
    assert.deepEqual(result.sort(), ["ai-singer/models/__init__.py", "ai-singer/models/loader.py", "shared/utils.py"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
