import test from "node:test";
import assert from "node:assert/strict";
import {
  GITHUB_NATIVE_SOURCE_SCAN_LIMIT,
  extractCssAssetReferences,
  extractExternalHtmlScripts,
  extractHtmlMediaReferences,
  extractInlineHtmlScripts,
  inspectWorkflowYamlSyntax,
  summarizeRepositoryScanCompleteness
} from "./intelligence-github-native-tick.mjs";

test("records unreadable stylesheet and HTML inputs instead of silently skipping them", () => {
  const errors = [];
  const failRead = path => { throw new Error("EACCES: " + path); };

  assert.deepEqual(extractCssAssetReferences(["site.css"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractExternalHtmlScripts(["index.html"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractHtmlMediaReferences(["index.html"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractInlineHtmlScripts(["index.html"], failRead, item => errors.push(item)), []);

  assert.equal(errors.length, 4);
  assert.deepEqual(errors.map(item => item.operation), [
    "read_stylesheet",
    "read_html_external_scripts",
    "read_html_media",
    "read_inline_html_scripts"
  ]);
  assert.ok(errors.every(item => item.error.includes("EACCES")));
});

test("scan completeness fails closed on read errors and truncation", () => {
  assert.deepEqual(summarizeRepositoryScanCompleteness(), {
    complete: true, readErrors: 0, readErrorsTruncated: 0, errors: []
  });
  assert.equal(summarizeRepositoryScanCompleteness([{ path: "locked.js" }]).complete, false);
  assert.equal(summarizeRepositoryScanCompleteness([], true).complete, false);
});

test("scan completeness bounds retained error details without hiding the total", () => {
  const errors = Array.from({ length: 25 }, (_, index) => ({ path: "file-" + index }));
  const result = summarizeRepositoryScanCompleteness(errors);
  assert.equal(result.complete, false);
  assert.equal(result.readErrors, 25);
  assert.equal(result.errors.length, 20);
  assert.equal(result.readErrorsTruncated, 5);
});


test("validates every discovered workflow and preserves parse failures as findings data", () => {
  const files = [
    { path: ".github/workflows/good.yml", source: "name: good" },
    { path: ".github/workflows/bad.yml", source: "name: [broken" }
  ];
  const checks = inspectWorkflowYamlSyntax(files, (source, path) => {
    if (path.endsWith("bad.yml")) throw new Error("syntax error");
    assert.equal(source, "name: good");
  });
  assert.deepEqual(checks.map(item => item.passed), [true, false]);
  assert.match(checks[1].detail, /syntax error/);
});


test("Ruby YAML parser accepts valid workflow syntax and rejects malformed syntax", () => {
  const checks = inspectWorkflowYamlSyntax([
    { path: "valid.yml", source: "name: example\\non:\\n  push:\\n    branches: [main]\\n" },
    { path: "invalid.yml", source: "name: [unterminated\\n" }
  ]);
  assert.deepEqual(checks.map(item => item.passed), [true, false]);
});

test("source scan capacity has bounded headroom above the current 300 checked items", () => {
  assert.equal(GITHUB_NATIVE_SOURCE_SCAN_LIMIT, 400);
});
