import test from "node:test";
import assert from "node:assert/strict";
import { buildTestContent } from "./intelligence-test-authoring-executor.mjs";

const SHA="b".repeat(40);
const PATH="scripts/example.test.mjs";
const SUMMARY="Add focused regression coverage for the module.";

test("creates a missing allowlisted test file from a line-one additive hunk",()=>{
  const diff=[
    "--- a/"+PATH,
    "+++ b/"+PATH,
    "@@ -0,0 +1,2 @@",
    "+import test from \"node:test\";",
    "+test(\"regression\",()=>{});",
    ""
  ].join("\n");
  const content=buildTestContent({baseSha:SHA,targetPath:PATH,summary:SUMMARY,diff,source:null});
  assert.equal(content,'import test from "node:test";\ntest("regression",()=>{});\n');
});

test("rejects deletion or replacement hunks for a new test file",()=>{
  const diff=[
    "--- a/"+PATH,
    "+++ b/"+PATH,
    "@@ -1,1 +1,1 @@",
    "-old assertion",
    "+new assertion",
    ""
  ].join("\n");
  assert.throws(()=>buildTestContent({baseSha:SHA,targetPath:PATH,summary:SUMMARY,diff,source:null}));
});

test("rejects non-test and protected test targets",()=>{
  const diff=["--- a/worker.js","+++ b/worker.js","@@ -0,0 +1,1 @@","+test",""].join("\n");
  assert.throws(()=>buildTestContent({baseSha:SHA,targetPath:"worker.js",summary:SUMMARY,diff,source:null}));
});
