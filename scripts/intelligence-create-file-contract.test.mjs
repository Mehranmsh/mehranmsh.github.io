import test from "node:test";
import assert from "node:assert/strict";
import { validateCreateFileProposal } from "./intelligence-create-file-contract.mjs";

const base = {
  baseSha: "a".repeat(40), expectedBaseSha: "a".repeat(40),
  targetPath: "assets/js/new-entry.js",
  content: "export function start() { return true; }\n",
  ownerPath: "index.html", ownerSha256: "b".repeat(64),
  referenceSource: "./assets/js/new-entry.js",
  referenceTag: "script", referenceAttribute: "src", referenceIndex: 1
};

test("create-file contract accepts a bounded JS file tied to exact HTML reference evidence", () => {
  const result = validateCreateFileProposal(base);
  assert.equal(result.ok, true);
  assert.equal(result.mode, "create_file_validate_only");
  assert.equal(result.targetPath, base.targetPath);
  assert.equal(result.ownerSha256, base.ownerSha256);
});

test("create-file contract rejects stale base, unsafe paths, tests, and non-JS targets", () => {
  assert.equal(validateCreateFileProposal({ ...base, baseSha: "c".repeat(40) }).code, "stale_base_sha");
  assert.equal(validateCreateFileProposal({ ...base, targetPath: "../escape.js" }).code, "create_path_not_allowed");
  assert.equal(validateCreateFileProposal({ ...base, targetPath: "assets/js/new-entry.test.js" }).code, "create_path_not_allowed");
  assert.equal(validateCreateFileProposal({ ...base, targetPath: "assets/css/site.css" }).code, "reference_identity_invalid");
});

test("create-file contract binds the new path to the owner's exact relative script URL", () => {
  assert.equal(validateCreateFileProposal({ ...base, referenceSource: "./other.js" }).code, "reference_target_mismatch");
  assert.equal(validateCreateFileProposal({ ...base, referenceSource: "../../outside.js" }).code, "reference_path_escapes_repository");
  assert.equal(validateCreateFileProposal({ ...base, referenceSource: "https://example.com/new.js" }).code, "reference_source_invalid");
});

test("create-file contract rejects missing or malformed reference identity", () => {
  assert.equal(validateCreateFileProposal({ ...base, ownerSha256: "bad" }).code, "reference_owner_hash_invalid");
  assert.equal(validateCreateFileProposal({ ...base, referenceIndex: -1 }).code, "reference_identity_invalid");
  assert.equal(validateCreateFileProposal({ ...base, referenceIndex: 0 }).code, "reference_identity_invalid");
  assert.equal(validateCreateFileProposal({ ...base, referenceAttribute: "href" }).code, "reference_identity_invalid");
});

test("create-file contract rejects empty, binary-like, and oversized content", () => {
  assert.equal(validateCreateFileProposal({ ...base, content: "  " }).code, "create_content_invalid");
  assert.equal(validateCreateFileProposal({ ...base, content: "x\u0000y" }).code, "create_content_invalid");
  assert.equal(validateCreateFileProposal({ ...base, content: "x".repeat(32 * 1024 + 1) }).code, "create_content_invalid");
});

test("create-file contract accepts a local CSS @import with external stylesheet ownership", () => {
  const result = validateCreateFileProposal({
    ...base,
    targetPath: "assets/css/theme.css",
    ownerPath: "assets/css/main.css",
    referenceSource: "./theme.css",
    referenceTag: "css",
    referenceAttribute: "import",
    referenceKind: "import",
    content: ".theme { color: #123; }\\n"
  });
  assert.equal(result.ok, true);
  assert.equal(result.referenceKind, "import");
  assert.equal(result.targetPath, "assets/css/theme.css");
});

test("create-file contract accepts a CSS @import inside an indexed HTML style block", () => {
  const result = validateCreateFileProposal({
    ...base,
    targetPath: "assets/css/inline-theme.css",
    ownerPath: "pages/home.html",
    referenceSource: "../assets/css/inline-theme.css",
    referenceTag: "css",
    referenceAttribute: "import",
    referenceKind: "import",
    inlineStyleIndex: 2,
    content: ".inline-theme { color: navy; }\\n"
  });
  assert.equal(result.ok, true);
  assert.equal(result.inlineStyleIndex, 2);
});

test("CSS create-file contract rejects url references, remote paths, and placeholder-only stylesheets", () => {
  const cssBase = {
    ...base,
    targetPath: "assets/css/theme.css",
    ownerPath: "assets/css/main.css",
    referenceSource: "./theme.css",
    referenceTag: "css",
    referenceAttribute: "import",
    referenceKind: "import",
    content: ".theme { color: #123; }\\n"
  };
  assert.equal(validateCreateFileProposal({ ...cssBase, referenceAttribute: "url" }).code, "reference_identity_invalid");
  assert.equal(validateCreateFileProposal({ ...cssBase, referenceSource: "https://example.com/theme.css" }).code, "reference_source_invalid");
  assert.equal(validateCreateFileProposal({ ...cssBase, content: "/* placeholder */" }).code, "css_content_not_implementable");
  assert.equal(validateCreateFileProposal({ ...cssBase, content: "@import './other.css';" }).code, "css_content_not_implementable");
  assert.equal(validateCreateFileProposal({ ...cssBase, content: ".theme { background: url('./image.png'); }" }).code, "css_content_not_implementable");
  assert.equal(validateCreateFileProposal({ ...cssBase, ownerPath: "pages/home.html", inlineStyleIndex: 0 }).code, "reference_identity_invalid");
  assert.equal(validateCreateFileProposal({ ...cssBase, referenceKind: "url" }).code, "reference_identity_invalid");
});
