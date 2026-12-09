import test from "node:test";
import assert from "node:assert/strict";
import { extractHtmlMediaReferences, inspectHtmlMediaTargets } from "./intelligence-github-native-tick.mjs";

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
