import test from "node:test";
import assert from "node:assert/strict";
import { buildDeterministicRepairPatch, listDeterministicRepairRules, selectDeterministicRepairRule } from "./intelligence-deterministic-repair.mjs";

const baseSha = "a".repeat(40);
const targetPath = "src/app.js";

test("deterministic rule catalog is explicit and bounded", () => {
  assert.deepEqual(listDeterministicRepairRules(), [
    "remove-standalone-debugger-v1",
    "trim-single-line-trailing-whitespace-v1",
    "remove-standalone-console-debug-v1",
    "remove-standalone-console-log-v1",
    "remove-standalone-console-info-v1",
    "remove-standalone-console-warn-v1",
    "remove-standalone-console-error-v1"
  ]);
});

test("removes exactly one standalone debugger statement with a validated patch", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-debugger-v1",
    baseSha,
    targetPath,
    source: "function run() {\n  debugger;\n  return true;\n}\n"
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "deterministic_no_ai");
  assert.match(result.diff, /@@ -2,1 \+2,0 @@/);
  assert.match(result.diff, /^--- a\/src\/app\.js/m);
  assert.equal(result.validation.deletions, 1);
});

test("removes a standalone debugger statement even when its optional semicolon is absent", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-debugger-v1",
    baseSha, targetPath,
    source: "function run() {\n  debugger\n  return true;\n}\n"
  });
  assert.equal(result.ok, true);
  assert.equal(result.validation.deletions, 1);
  assert.match(result.diff, /-  debugger\n/);
});

test("unknown rule, absent match, and ambiguous match fail closed", () => {
  assert.equal(buildDeterministicRepairPatch({ ruleId: "invented", baseSha, targetPath, source: "debugger;\n" }).code, "unknown_deterministic_rule");
  assert.equal(buildDeterministicRepairPatch({ ruleId: "remove-standalone-debugger-v1", baseSha, targetPath, source: "return true;\n" }).code, "deterministic_pattern_not_found");
  assert.equal(buildDeterministicRepairPatch({ ruleId: "remove-standalone-debugger-v1", baseSha, targetPath, source: "debugger;\ndebugger;\n" }).code, "deterministic_pattern_ambiguous");
});

test("unsafe paths and malformed source are rejected", () => {
  assert.equal(buildDeterministicRepairPatch({ ruleId: "remove-standalone-debugger-v1", baseSha, targetPath: ".github/workflows/runner.yml", source: "debugger;\n" }).code, "path_not_allowed");
  assert.equal(buildDeterministicRepairPatch({ ruleId: "remove-standalone-debugger-v1", baseSha, targetPath, source: "debugger;\r\n" }).code, "unsupported_source_encoding");
});

test("automatic selection requires exactly one safe deterministic match", () => {
  assert.equal(selectDeterministicRepairRule({ baseSha, targetPath, source: "function run() {\n\tdebugger;\n}\n" }), "remove-standalone-debugger-v1");
  assert.equal(selectDeterministicRepairRule({ baseSha, targetPath, source: "return true;\n" }), null);
  assert.equal(selectDeterministicRepairRule({ baseSha, targetPath, source: "debugger;\ndebugger;\n" }), null);
  assert.equal(selectDeterministicRepairRule({ baseSha, targetPath: ".github/workflows/runner.yml", source: "debugger;\n" }), null);
});

test("trims trailing whitespace on exactly one line with a validated replacement patch", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "trim-single-line-trailing-whitespace-v1",
    baseSha,
    targetPath,
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(result.ok, true);
  assert.equal(result.validation.additions, 1);
  assert.equal(result.validation.deletions, 1);
  assert.match(result.diff, /-const ready = true;   \n\+const ready = true;/);
});

test("whitespace repair rejects multiple matching lines as ambiguous", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "trim-single-line-trailing-whitespace-v1",
    baseSha,
    targetPath,
    source: "const a = 1;  \nconst b = 2;  \n"
  });
  assert.equal(result.code, "deterministic_pattern_ambiguous");
});

test("removes exactly one simple standalone console.debug statement", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-console-debug-v1",
    baseSha, targetPath,
    source: 'function run() {\n  console.debug("temporary trace");\n  return true;\n}\n'
  });
  assert.equal(result.ok, true);
  assert.equal(result.validation.deletions, 1);
  assert.equal(result.validation.additions, 0);
});

test("removes exactly one simple standalone console.log statement", () => {
  const result = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-console-log-v1",
    baseSha, targetPath,
    source: 'function run() {\n  console.log("temporary trace");\n  return true;\n}\n'
  });
  assert.equal(result.ok, true);
  assert.equal(result.validation.deletions, 1);
  assert.equal(result.validation.additions, 0);
});

test("console cleanup rejects nested calls and multiple matching lines", () => {
  const nested = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-console-log-v1",
    baseSha, targetPath,
    source: "console.log(format(value));\n"
  });
  assert.equal(nested.code, "deterministic_pattern_not_found");
  const multiple = buildDeterministicRepairPatch({
    ruleId: "remove-standalone-console-debug-v1",
    baseSha, targetPath,
    source: 'console.debug("one");\nconsole.debug("two");\n'
  });
  assert.equal(multiple.code, "deterministic_pattern_ambiguous");
});

for (const method of ["info", "warn", "error"]) {
  test("removes one simple standalone console." + method + " statement", () => {
    const result = buildDeterministicRepairPatch({
      ruleId: "remove-standalone-console-" + method + "-v1",
      baseSha, targetPath,
      source: 'console.' + method + '("temporary trace");\n'
    });
    assert.equal(result.ok, true);
    assert.equal(result.mode, "deterministic_no_ai");
    assert.equal(result.validation.deletions, 1);
    assert.equal(result.validation.additions, 0);
  });
}


test("automatic selection rejects overlapping deterministic rules instead of choosing the first", () => {
  const source = 'console.log("temporary trace");   \n';
  assert.equal(selectDeterministicRepairRule({ baseSha, targetPath, source }), null);
  assert.equal(
    buildDeterministicRepairPatch({
      ruleId: "trim-single-line-trailing-whitespace-v1",
      baseSha, targetPath, source
    }).ok,
    true
  );
  assert.equal(
    buildDeterministicRepairPatch({
      ruleId: "remove-standalone-console-log-v1",
      baseSha, targetPath, source
    }).ok,
    true
  );
});

test("deterministic batch accepts 2-240 files only when every target matches the same rule", async () => {
  const { buildDeterministicRepairBatch } = await import("./intelligence-deterministic-repair-batch.mjs");
  const baseSha = "d".repeat(40);
  const result = buildDeterministicRepairBatch({ ruleId: "remove-standalone-debugger-v1", baseSha, files: [
    { targetPath: "scripts/one.mjs", source: "debugger;\nexport const one = 1;\n" },
    { targetPath: "scripts/two.mjs", source: "debugger;\nexport const two = 2;\n" }
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 2);
  assert.equal(result.mode, "deterministic_no_ai_atomic_batch");
  const partialFailure = buildDeterministicRepairBatch({ ruleId: "remove-standalone-debugger-v1", baseSha, files: [
    { targetPath: "scripts/one.mjs", source: "debugger;\n" },
    { targetPath: "scripts/two.mjs", source: "export const safe = true;\n" }
  ] });
  assert.equal(partialFailure.ok, false);
  assert.equal(partialFailure.targetPath, "scripts/two.mjs");
  assert.equal(buildDeterministicRepairBatch({ ruleId: "remove-standalone-debugger-v1", baseSha, files: [] }).code, "invalid_batch_file_count");
  const maximumBatch = buildDeterministicRepairBatch({ ruleId: "remove-standalone-debugger-v1", baseSha, files: Array.from({length:240},(_,i)=>({targetPath:"scripts/"+i+".mjs",source:"debugger;\n"})) });
  assert.equal(maximumBatch.ok, true);
  assert.equal(maximumBatch.files.length, 240);
  assert.equal(buildDeterministicRepairBatch({ ruleId: "remove-standalone-debugger-v1", baseSha, files: Array.from({length:241},(_,i)=>({targetPath:"scripts/"+i+".mjs",source:"debugger;\n"})) }).code, "invalid_batch_file_count");
});
