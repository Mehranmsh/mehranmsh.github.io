import test from "node:test";
import assert from "node:assert/strict";
import {
  extractCssAssetReferences,
  inspectCssAssetTargets
} from "./intelligence-github-native-tick.mjs";

test("discovers relative, root-relative, and imported CSS assets", () => {
  const files = ["styles/site.css"];
  const css = '@font-face{src:url("../fonts/site.woff2")} @import "theme/base.css"; body{background:url("/images/bg.svg?v=3")}';
  const refs = extractCssAssetReferences(files, () => css);
  assert.deepEqual(refs.map(item => item.targetPath), [
    "fonts/site.woff2",
    "styles/theme/base.css",
    "images/bg.svg"
  ]);
});

test("ignores remote, data, fragment, and CSS variable URLs", () => {
  const css = [
    'a{background:url("https://cdn.example/a.png")}',
    'b{background:url("//cdn.example/b.png")}',
    'c{background:url(data:image/png;base64,abc)}',
    'd{mask:url(#shape)}',
    'e{background:var(--image)}'
  ].join("");
  assert.deepEqual(extractCssAssetReferences(["site.css"], () => css), []);
});

test("reports missing local CSS assets without fetching or executing them", () => {
  const refs = inspectCssAssetTargets(
    ["styles/site.css"],
    () => 'a{background:url("../img/ok.svg")} b{background:url("../img/missing.svg")}',
    path => path === "img/ok.svg"
  );
  assert.deepEqual(refs.map(item => item.present), [true, false]);
  assert.equal(refs[1].targetPath, "img/missing.svg");
});
