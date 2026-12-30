import assert from "node:assert/strict";
import test from "node:test";
import { parseJsoncSource } from "./intelligence-jsonc-parser.mjs";

test("JSONC parser removes line and block comments outside strings", () => {
  const result = parseJsoncSource(`{
    // leading comment
    "url": "https://example.test/a//b", /* inline comment */
    "enabled": true
  }`);
  assert.deepEqual(result, {
    url: "https://example.test/a//b",
    enabled: true
  });
});

test("JSONC parser preserves line breaks while removing multiline block comments", () => {
  const source = "{\r\n  \"first\": 1, /* comment\r\n     across lines\r\n  */ \"second\": 2\r\n}";
  const result = parseJsoncSource(source);
  assert.deepEqual(result, { first: 1, second: 2 });
});

test("JSONC parser removes trailing commas from nested objects and arrays", () => {
  const result = parseJsoncSource(`{
    "items": [1, 2,],
    "nested": {
      "enabled": true,
      "labels": ["a", "b",],
    },
  }`);
  assert.deepEqual(result, {
    items: [1, 2],
    nested: { enabled: true, labels: ["a", "b"] }
  });
});

test("JSONC parser does not interpret comment markers or comma-delimiter text inside strings", () => {
  const result = parseJsoncSource(`{
    "line": "text // not a comment",
    "block": "text /* not a comment */",
    "closing": "text ,} and ,]",
    "escaped": "quote: \\" and slash: \\\\"
  }`);
  assert.equal(result.line, "text // not a comment");
  assert.equal(result.block, "text /* not a comment */");
  assert.equal(result.closing, "text ,} and ,]");
  assert.equal(result.escaped, 'quote: " and slash: \\');
});

test("JSONC parser accepts a final line comment without a terminating newline", () => {
  assert.deepEqual(parseJsoncSource('{"value": 7} // trailing comment'), { value: 7 });
});

test("JSONC parser rejects non-string input and unterminated block comments", () => {
  assert.throws(() => parseJsoncSource(null), {
    name: "TypeError",
    message: "jsonc_source_must_be_string"
  });
  assert.throws(() => parseJsoncSource('{"value": 1 /* unfinished'), {
    name: "SyntaxError",
    message: "unterminated_jsonc_block_comment"
  });
});

test("JSONC parser preserves strict JSON syntax errors after comment cleanup", () => {
  assert.throws(() => parseJsoncSource('{"value": }'), SyntaxError);
  assert.throws(() => parseJsoncSource('{"value": 1} trailing'), SyntaxError);
});
