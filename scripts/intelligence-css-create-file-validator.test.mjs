import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const validator = resolve(dirname(fileURLToPath(import.meta.url)), "intelligence-css-create-file-validator.mjs");
const validCss = ".card { color: red; }";

function runValidator({ ownerPath = "styles/main.css", ownerSource = '@import "./theme.css";', targetPath = "styles/theme.css", targetSource = validCss, referenceSource = "./theme.css", referenceIndex = "1", inlineStyleIndex } = {}) {
  const root = mkdtempSync(join(tmpdir(), "css-create-validator-"));
  try {
    for (const path of [ownerPath, targetPath]) mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, ownerPath), ownerSource);
    writeFileSync(join(root, targetPath), targetSource);
    const args = [validator, targetPath, ownerPath, referenceSource, referenceIndex];
    if (inlineStyleIndex !== undefined) args.push(String(inlineStyleIndex));
    return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts a valid target referenced by the exact CSS @import", () => {
  const result = runValidator();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
});

test("rejects an import whose source does not exactly match the requested reference", () => {
  const result = runValidator({ referenceSource: "./other.css" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exact_css_import_not_found/);
});

test("rejects CSS targets with no usable declaration content", () => {
  const result = runValidator({ targetSource: "/* comments only */" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /created_css_content_invalid/);
});

test("rejects traversal in the target path", () => {
  const result = runValidator({ targetPath: "../theme.css" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /path_invalid/);
});

test("validates the selected inline style block in an HTML owner", () => {
  const result = runValidator({
    ownerPath: "pages/index.html",
    ownerSource: '<html><head><style>@import "./theme.css";</style></head></html>',
    targetPath: "pages/theme.css",
    inlineStyleIndex: 1
  });
  assert.equal(result.status, 0, result.stderr);
});
