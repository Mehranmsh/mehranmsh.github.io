import test from "node:test";
import assert from "node:assert/strict";
import {
  extractCssAssetReferences,
  inspectCssAssetTargets,
  extractInlineHtmlStyles,
  checkCssSourceSyntax,
  checkRepositoryCssSyntax
} from "./intelligence-github-native-tick.mjs";

test("HTML style blocks preserve CSS after greater-than signs in quoted tag attributes", () => {
  const html = '<style data-note="a > b">.hero{background:url("/assets/hero.png")}</style><div style="content: &quot;a > b&quot;"></div>';
  const styles = extractInlineHtmlStyles(["index.html"], () => html);
  assert.equal(styles.length, 2);
  assert.equal(styles[0].source, '.hero{background:url("/assets/hero.png")}');
  assert.match(styles[1].source, /a > b/);
});

test("discovers relative, root-relative, and imported CSS assets", () => {
  const files = ["styles/site.css"];
  const css = '@font-face{src:url("../fonts/site.woff2")} @import "theme/base.css"; body{background:url("/images/bg.svg?v=3")}';
  const refs = extractCssAssetReferences(files, () => css);
  assert.deepEqual(refs.map(item => item.targetPath), [
    "fonts/site.woff2",
    "images/bg.svg",
    "styles/theme/base.css"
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


test("CSS syntax scanner detects unbalanced delimiters and unterminated lexical constructs", () => {
  assert.deepEqual(checkCssSourceSyntax('a { color: red; background: url("image.svg"); }'),
    { passed: true, detail: null });
  assert.equal(checkCssSourceSyntax("a { color: red;").detail, "unclosed_block");
  assert.equal(checkCssSourceSyntax("a { color: red; }}").detail, "unmatched_closing_brace");
  assert.equal(checkCssSourceSyntax('a { content: "unterminated; }').detail, "unterminated_string");
  assert.equal(checkCssSourceSyntax("/* unterminated").detail, "unterminated_comment");
  assert.equal(checkCssSourceSyntax("a { width: calc(100% - 2px;").detail, "unclosed_parenthesis");
});

test("repository CSS syntax scan isolates unreadable files and checks every stylesheet", () => {
  const checks = checkRepositoryCssSyntax(["assets/css/good.css", "assets/css/bad.css"],
    path => path.endsWith("good.css") ? "body { color: black; }" : "body { color: red;");
  assert.deepEqual(checks, [
    { path: "assets/css/good.css", passed: true, detail: null },
    { path: "assets/css/bad.css", passed: false, detail: "unclosed_block" }
  ]);
});


test("unreadable stylesheet is reported as a read error, not misclassified as invalid CSS", () => {
  const errors = [];
  const checks = checkRepositoryCssSyntax(["assets/css/unreadable.css"], () => {
    throw new Error("permission denied");
  }, item => errors.push(item));
  assert.deepEqual(checks, [{
    path: "assets/css/unreadable.css", passed: false,
    detail: "unreadable_source", readError: true
  }]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].operation, "read_css_syntax_source");
});
