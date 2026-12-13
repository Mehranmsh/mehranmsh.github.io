import test from "node:test";
import assert from "node:assert/strict";
import { buildPatchGenerationResponseSchema } from "./intelligence-patch-response-schema.mjs";

test("single-file patch output requires exactly summary and diff strings", () => {
  const schema = buildPatchGenerationResponseSchema();
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["summary", "diff"]);
  assert.deepEqual(schema.properties, {
    summary: { type: "string" },
    diff: { type: "string" }
  });
  assert.equal(schema.additionalProperties, false);
});

test("multi-file patch output requires summary and typed target/diff entries", () => {
  const schema = buildPatchGenerationResponseSchema({ multiFile: true });
  assert.deepEqual(schema.required, ["summary", "files"]);
  assert.equal(schema.properties.files.type, "array");
  assert.deepEqual(schema.properties.files.items.required, ["targetPath", "diff"]);
  assert.deepEqual(schema.properties.files.items.properties, {
    targetPath: { type: "string" },
    diff: { type: "string" }
  });
  assert.equal(schema.properties.files.items.additionalProperties, false);
  assert.equal(schema.additionalProperties, false);
});

test("each call returns a fresh schema object", () => {
  const first = buildPatchGenerationResponseSchema();
  const second = buildPatchGenerationResponseSchema();
  assert.notEqual(first, second);
  assert.notEqual(first.properties, second.properties);
});
