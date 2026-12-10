import test from "node:test";
import assert from "node:assert/strict";
import {
  extractHtmlMediaReferences, inspectHtmlMediaTargets,
  extractExternalHtmlScripts, extractInlineHtmlScripts
} from "./intelligence-github-native-tick.mjs";

test("discovers local image, media, stylesheet, icon, manifest and srcset targets", () => {
  const html = [
    '<img src="../img/hero.webp" srcset="../img/small.webp 480w, /img/large.webp 960w">',
    '<video poster="/media/poster.jpg" src="clip.mp4"></video>',
    '<audio src="../media/audio.ogg"></audio><source src="movie.webm">',
    '<link rel="stylesheet" href="/css/site.css"><link rel="icon" href="/favicon.svg">',
    '<link rel="manifest" href="/manifest.webmanifest">'
  ].join("");
  const refs = extractHtmlMediaReferences(["pages/home.html"], () => html);
  assert.deepEqual(refs.map(item => item.targetPath), [
    "img/hero.webp", "img/small.webp", "img/large.webp", "pages/clip.mp4",
    "media/poster.jpg", "media/audio.ogg", "pages/movie.webm", "css/site.css",
    "favicon.svg", "manifest.webmanifest"
  ]);
});

test("ignores remote, protocol-relative, data and fragment media URLs", () => {
  const html = [
    '<img src="https://cdn.example/a.png">',
    '<img src="//cdn.example/b.png">',
    '<img src="data:image/png;base64,abc">',
    '<video poster="#frame"></video>',
    '<link rel="preconnect" href="/not-an-asset">'
  ].join("");
  assert.deepEqual(extractHtmlMediaReferences(["index.html"], () => html), []);
});

test("reports missing local media targets without fetching or executing", () => {
  const html = '<img src="/img/ok.svg"><video poster="missing.jpg"></video>';
  const result = inspectHtmlMediaTargets(["index.html"], () => html, path => path === "img/ok.svg");
  assert.deepEqual(result.map(item => item.present), [true, false]);
  assert.equal(result[1].targetPath, "missing.jpg");
});


test("ignores media-like markup inside inline scripts and JavaScript template strings", () => {
  const html = [
    '<script>',
    'const card = `<img src="${sx(photo.url)}"><video src="${fileUrl}"></video>`;',
    'const markup = "<img src=\'/runtime/avatar\'>";',
    '</script>',
    '<img src="/images/real-missing.png">'
  ].join("");
  const refs = extractHtmlMediaReferences(["index.html"], () => html);
  assert.deepEqual(refs.map(item => item.source), ["/images/real-missing.png"]);
});

test("ignores commented-out media tags but retains real static media after comments", () => {
  const html = [
    '<!-- <img src="/removed/dead.png"><video poster="/old/poster.jpg"></video> -->',
    '<img src="/images/current.png">'
  ].join("");
  const refs = extractHtmlMediaReferences(["index.html"], () => html);
  assert.deepEqual(refs.map(item => item.source), ["/images/current.png"]);
});

test("does not mistake dynamic script markup for missing targets while preserving real missing target findings", () => {
  const html = [
    '<script>container.innerHTML = `<img src="${photo.url}">`;</script>',
    '<img src="/assets/absent.png">'
  ].join("");
  const result = inspectHtmlMediaTargets(
    ["index.html"], () => html, path => path !== "assets/absent.png"
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].present, false);
  assert.equal(result[0].targetPath, "assets/absent.png");
});



test("HTML tag parsing preserves attributes after greater-than signs inside quoted values", () => {
  const html = [
    '<script data-note="a > b" src="/assets/real-external.js"></script>',
    '<script data-note="a > b">const inlineAfterQuotedGreaterThan = 1;</script>',
    '<img data-note="a > b" src="/assets/quoted-image.png">',
    '<video data-note=\'a > b\' poster="/assets/quoted-poster.png"></video>'
  ].join("\\n");

  assert.deepEqual(
    extractExternalHtmlScripts(["index.html"], () => html).map(item => item.source),
    ["/assets/real-external.js"]
  );
  const inline = extractInlineHtmlScripts(["index.html"], () => html);
  assert.equal(inline.length, 1);
  assert.match(inline[0].source, /inlineAfterQuotedGreaterThan/);
  assert.deepEqual(
    extractHtmlMediaReferences(["index.html"], () => html).map(item => item.source),
    ["/assets/quoted-image.png", "/assets/quoted-poster.png"]
  );
});

test("script diagnostics require exact src and type attribute names", () => {
  const html = [
    '<script data-src="/assets/fake-external.js" data-type="module">const inlineOne = 1;</script>',
    '<script src="/assets/real-external.js"></script>',
    '<script data-src="/assets/also-fake.js">const inlineTwo = 2;</script>',
    '<script type="module">const inlineModule = 3;</script>'
  ].join("\n");

  assert.deepEqual(
    extractExternalHtmlScripts(["index.html"], () => html).map(item => item.source),
    ["/assets/real-external.js"]
  );
  const inline = extractInlineHtmlScripts(["index.html"], () => html);
  assert.equal(inline.length, 3);
  assert.deepEqual(inline.map(item => item.module), [false, false, true]);
  assert.deepEqual(inline.map(item => item.source.trim()), [
    "const inlineOne = 1;",
    "const inlineTwo = 2;",
    "const inlineModule = 3;"
  ]);
});
