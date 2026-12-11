import test from "node:test";
import assert from "node:assert/strict";
import { groupDiagnosticFindings } from "./intelligence-diagnostic-clustering.mjs";
test("groups repeated syntax findings as one likely shared root cause", () => {
  const groups = groupDiagnosticFindings([
    { code: "critical_source_syntax_invalid", severity: "frequent", targetPath: "scripts/a.mjs" },
    { code: "critical_source_syntax_invalid", severity: "frequent", targetPath: "scripts/b.mjs" },
    { code: "protected_source_syntax_invalid", severity: "medium", targetPath: "scripts/c.mjs" }
  ]);
  assert.equal(groups.length, 1); assert.equal(groups[0].rootCauseKey, "source_syntax");
  assert.equal(groups[0].count, 3); assert.equal(groups[0].recurrence, "frequent");
  assert.deepEqual(groups[0].affectedTargets, ["scripts/a.mjs", "scripts/b.mjs", "scripts/c.mjs"]);
  assert.equal(groups[0].maxSeverity, "frequent");
});
test("keeps unrelated root causes separate and orders higher severity first", () => {
  const groups = groupDiagnosticFindings([
    { code: "queue_json_corrupt", severity: "medium" },
    { code: "critical_source_syntax_invalid", severity: "frequent" },
    { code: "missing_relative_import", severity: "frequent" }
  ]);
  assert.deepEqual(groups.map(group => group.rootCauseKey), ["source_syntax", "module_resolution", "queue_integrity"]);
  assert.equal(groups[0].recurrence, "single");
});
test("does not leak finding details or arbitrary payload fields", () => {
  const groups = groupDiagnosticFindings([{ code: "queue_read_failed", severity: "frequent", detail: "private-token-must-not-appear", secret: "hidden" }]);
  assert.equal(JSON.stringify(groups).includes("private-token"), false);
  assert.equal(JSON.stringify(groups).includes("hidden"), false);
});
test("ignores malformed findings and caps exposed group inventories", () => {
  const groups = groupDiagnosticFindings([null, {}, { code: "" }, ...Array.from({ length: 25 }, (_, index) => ({ code: "queue_json_corrupt", severity: "medium", targetPath: "queue/" + index + ".json" }))]);
  assert.equal(groups.length, 1); assert.equal(groups[0].count, 25); assert.equal(groups[0].affectedTargets.length, 20);
});
