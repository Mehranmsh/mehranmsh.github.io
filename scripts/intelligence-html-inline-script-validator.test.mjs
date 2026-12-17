import test from "node:test";
import assert from "node:assert/strict";
import { extractInlineHtmlScripts, validateInlineHtmlScript } from "./intelligence-html-inline-script-validator.mjs";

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
