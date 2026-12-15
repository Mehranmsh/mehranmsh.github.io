import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIntelligenceInspectionExcerpt,
  INTELLIGENCE_INSPECTION_EXCERPT_POLICY
} from "./intelligence-inspection-excerpts.mjs";

test("returns an empty excerpt for non-string paths or sources", () => {
  assert.equal(buildIntelligenceInspectionExcerpt(null, "source"), "");
  assert.equal(buildIntelligenceInspectionExcerpt("worker.js", null), "");
});

test("returns an empty excerpt for empty or whitespace-only source", () => {
  assert.equal(buildIntelligenceInspectionExcerpt("worker.js", ""), "");
  assert.equal(buildIntelligenceInspectionExcerpt("worker.js", "  \n  "), "");
});

test("uses the default character limit when maxChars is not an integer", () => {
  assert.equal(buildIntelligenceInspectionExcerpt("unknown.js", "source", 1.5), "source");
});

test("returns an empty excerpt for non-positive integer limits", () => {
  assert.equal(buildIntelligenceInspectionExcerpt("unknown.js", "source", 0), "");
  assert.equal(buildIntelligenceInspectionExcerpt("unknown.js", "source", -1), "");
});

test("returns the source prefix when the path has no configured inspection anchors", () => {
  assert.equal(buildIntelligenceInspectionExcerpt("unknown.js", "abcdefghij", 6), "abcdef");
});

test("selects bounded path-aware windows for configured inspection anchors", () => {
  const source = [
    "before source",
    "const ownerOrchestrationRoute = buildRoute();",
    "after source"
  ].join("\n");
  const excerpt = buildIntelligenceInspectionExcerpt("worker.js", source, 180);
  assert.ok(excerpt.length <= 180);
  assert.match(excerpt, /\[worker\.js chars \d+-\d+\]/);
  assert.match(excerpt, /const ownerOrchestrationRoute =/);
});

test("exports a frozen inspection policy with bounded selection settings", () => {
  assert.equal(Object.isFrozen(INTELLIGENCE_INSPECTION_EXCERPT_POLICY), true);
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.maxCharsPerFile, 2800);
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.maxWindowsPerFile, 7);
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.maxCharsPerWindow, 360);
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.sourceExecution, false);
});
