import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { extractInlineHtmlScripts, validateInlineHtmlScript, validateInlineHtmlScriptPatch } from "./intelligence-html-inline-script-validator.mjs";

test("extracts only non-empty inline scripts and ignores comments and external scripts", () => {
  const html = `
    <!-- <script>broken(</script> -->
    <script src="./external.js">ignored()</script>
    <style>.x { color: red }</style>
    <script>const first = 1;</script>
    <script type="module">export const second = 2;</script>
    <script>   </script>
  `;
  const scripts = extractInlineHtmlScripts(html);
  assert.equal(scripts.length, 2);
  assert.equal(scripts[0].module, false);
  assert.match(scripts[0].source, /const first = 1/);
  assert.equal(scripts[1].module, true);
  assert.match(scripts[1].source, /export const second = 2/);
});

test("validates the exact selected classic inline script", () => {
  const html = '<script>const valid = 1;</script><script>const alsoValid = 2;</script>';
  assert.deepEqual(validateInlineHtmlScript(html, 2, false), {
    ok: true, scriptIndex: 2, module: false
  });
  assert.equal(validateInlineHtmlScript(html, 3, false).code, "inline_script_target_missing");
  assert.equal(validateInlineHtmlScript(html, 1, true).code, "inline_script_type_changed");
});

test("rejects syntax errors and invalid script indexes", () => {
  assert.equal(validateInlineHtmlScript("<script>const = ;</script>", 1, false).code,
    "inline_script_syntax_invalid");
  assert.equal(validateInlineHtmlScript("<script>const valid = 1;</script>", 0, false).code,
    "invalid_inline_script_index");
});

test("accepts a patch only when it changes the exact diagnosed inline script body", () => {
  const before = '<html><body><script>const value = ;</script><script>const untouched = 1;</script></body></html>';
  const after = '<html><body><script>const value = 1;</script><script>const untouched = 1;</script></body></html>';
  const originalScript = extractInlineHtmlScripts(before)[0].source;
  const hash = createHash("sha256").update(originalScript).digest("hex");
  assert.equal(validateInlineHtmlScriptPatch(before, after, 1, false, hash).ok, true);
  const changedMarkup = after.replace("<body>", "<body class='changed'>");
  assert.equal(validateInlineHtmlScriptPatch(before, changedMarkup, 1, false, hash).code,
    "changes_outside_target_inline_script");
  const changedOtherScript = after.replace("untouched = 1", "untouched = 2");
  assert.equal(validateInlineHtmlScriptPatch(before, changedOtherScript, 1, false, hash).code,
    "unrelated_inline_script_changed");
});
