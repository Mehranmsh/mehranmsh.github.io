import test from "node:test";
import assert from "node:assert/strict";
import {
  extractExternalHtmlScripts,
  inspectExternalHtmlScriptTargets
} from "./intelligence-github-native-tick.mjs";

test("discovers local external scripts and resolves page-relative paths", () => {
  const pages = ["pages/home.html"];
  const html = '<script src="../assets/app.js"></script><script src="/shared/runtime.js?v=2"></script>';
  const scripts = extractExternalHtmlScripts(pages, () => html);
  assert.deepEqual(scripts.map(item => item.targetPath), [
    "assets/app.js",
    "shared/runtime.js"
  ]);
});

test("ignores remote, protocol-relative, data, and fragment script sources", () => {
  const pages = ["index.html"];
  const html = [
    '<script src="https://cdn.example/app.js"></script>',
    '<script src="//cdn.example/app.js"></script>',
    '<script src="data:text/javascript,alert(1)"></script>',
    '<script src="#fragment"></script>'
  ].join("");
  assert.deepEqual(extractExternalHtmlScripts(pages, () => html), []);
});

test("reports missing local script targets without executing scripts", () => {
  const pages = ["index.html"];
  const html = '<script src="./assets/existing.js"></script><script src="./assets/missing.js"></script>';
  const checks = inspectExternalHtmlScriptTargets(
    pages,
    () => html,
    path => path === "assets/existing.js"
  );
  assert.deepEqual(checks.map(item => item.present), [true, false]);
  assert.equal(checks[1].targetPath, "assets/missing.js");
});
