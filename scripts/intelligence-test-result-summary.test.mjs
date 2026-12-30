import test from "node:test";
import assert from "node:assert/strict";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";
const success=["TAP version 13","1..2","ok 1 - first test","ok 2 - second test","# tests 2","# suites 0","# pass 2","# fail 0","# cancelled 0","# skipped 0","# todo 0","# duration_ms 12.5",""].join("\n");
const failed=["TAP version 13","1..2","ok 1 - first test","not ok 2 - rejects invalid input","  error: AssertionError: expected true","# tests 2","# suites 0","# pass 1","# fail 1","# cancelled 0","# skipped 0","# todo 0","# duration_ms 12.5",""].join("\n");
test("summarizes a complete successful TAP run",()=>{const r=summarizeIntelligenceTestOutput({stdout:success,exitCode:0});assert.equal(r.valid,true);assert.equal(r.passed,true);assert.equal(r.summary.total,2);assert.deepEqual(r.failedTests,[]);assert.equal(r.failureClass,"none");});
test("returns bounded failed test names and a safe failure class",()=>{const r=summarizeIntelligenceTestOutput({stdout:failed,exitCode:1});assert.equal(r.valid,true);assert.equal(r.passed,false);assert.equal(r.failureClass,"assertion");assert.deepEqual(r.failedTests,["rejects invalid input"]);});
test("rejects missing or inconsistent TAP summaries",()=>{assert.equal(summarizeIntelligenceTestOutput({stdout:"not TAP",exitCode:1}).valid,false);assert.equal(summarizeIntelligenceTestOutput({stdout:success.replace("# pass 2","# pass 1"),exitCode:0}).valid,false);});
test("redacts suspicious failure labels and caps name count and length",()=>{const output=["not ok 1 - safe test","not ok 2 - token leaked","not ok 3 - "+"x".repeat(300),"# tests 3","# suites 0","# pass 0","# fail 3","# cancelled 0","# skipped 0","# todo 0","# duration_ms 1",""].join("\n");const r=summarizeIntelligenceTestOutput({stdout:output,exitCode:1});assert.deepEqual(r.failedTests,["safe test","x".repeat(180)]);assert.equal(r.failedTestsTruncated,1);});
test("rejects invalid exit codes",()=>assert.equal(summarizeIntelligenceTestOutput({stdout:success,exitCode:-1}).code,"invalid_exit_code"));
test("does not certify a TAP run when every test was skipped or marked todo",()=>{const allSkipped=["TAP version 13","1..2","ok 1 - skipped test # SKIP","ok 2 - skipped test # SKIP","# tests 2","# suites 0","# pass 0","# fail 0","# cancelled 0","# skipped 2","# todo 0","# duration_ms 1",""].join(String.fromCharCode(10));const skipped=summarizeIntelligenceTestOutput({stdout:allSkipped,exitCode:0});assert.equal(skipped.valid,true);assert.equal(skipped.passed,false);assert.equal(skipped.summary.passed,0);});

test("rejects duplicated or trailing fake TAP summaries",()=>{const duplicate=success+"\n"+success;const trailing=success+"late fake output";assert.equal(summarizeIntelligenceTestOutput({stdout:duplicate,exitCode:0}).valid,false);assert.equal(summarizeIntelligenceTestOutput({stdout:trailing,exitCode:0}).valid,false);});

test("does not certify a partially skipped suite",()=>{const output=["TAP version 13","1..2","ok 1 - passed test","ok 2 - skipped test # SKIP","# tests 2","# suites 0","# pass 1","# fail 0","# cancelled 0","# skipped 1","# todo 0","# duration_ms 1",""].join(String.fromCharCode(10));const r=summarizeIntelligenceTestOutput({stdout:output,exitCode:0});assert.equal(r.valid,true);assert.equal(r.passed,false);assert.deepEqual(r.skippedTests,["skipped test # SKIP"]);});
test("does not certify a suite containing todo tests",()=>{const output=["TAP version 13","1..2","ok 1 - passed test","not ok 2 - todo test # TODO","# tests 2","# suites 0","# pass 1","# fail 0","# cancelled 0","# skipped 0","# todo 1","# duration_ms 1",""].join(String.fromCharCode(10));const r=summarizeIntelligenceTestOutput({stdout:output,exitCode:0});assert.equal(r.valid,true);assert.equal(r.passed,false);});

test("rejects a TAP footer that claims tests without matching assertion records",()=>{const forged=["TAP version 13","# tests 2","# suites 0","# pass 2","# fail 0","# cancelled 0","# skipped 0","# todo 0","# duration_ms 1",""].join(String.fromCharCode(10));assert.equal(summarizeIntelligenceTestOutput({stdout:forged,exitCode:0}).valid,false);});
test("rejects TAP assertion counts that disagree with the footer",()=>{const forged=success.replace("ok 2 - second test","not ok 2 - second test").replace("# pass 2","# pass 1").replace("# fail 0","# fail 1");assert.equal(summarizeIntelligenceTestOutput({stdout:forged,exitCode:0}).valid,true);assert.equal(summarizeIntelligenceTestOutput({stdout:forged,exitCode:0}).passed,false);});

test("counts nested Node test-runner TAP records",()=>{const nested=["TAP version 13","# Subtest: scripts/example.test.mjs","    # Subtest: first nested test","    ok 1 - first nested test","    # Subtest: second nested test","    ok 2 - second nested test","    1..2","ok 1 - scripts/example.test.mjs","1..1","# tests 3","# suites 1","# pass 3","# fail 0","# cancelled 0","# skipped 0","# todo 0","# duration_ms 2",""].join(String.fromCharCode(10));const r=summarizeIntelligenceTestOutput({stdout:nested,exitCode:0});assert.equal(r.valid,true);assert.equal(r.passed,true);assert.equal(r.summary.total,3);});

test("extracts indented nested TAP failures without weakening footer validation",()=>{
  const nested=["TAP version 13","# Subtest: parent suite","    # Subtest: nested failure","    not ok 1 - nested assertion failure","      error: AssertionError: expected value","    1..1","not ok 1 - parent suite","  ---","  error: nested tests failed","  ...","1..1","# tests 2","# suites 1","# pass 0","# fail 2","# cancelled 0","# skipped 0","# todo 0","# duration_ms 3",""].join(String.fromCharCode(10));
  const r=summarizeIntelligenceTestOutput({stdout:nested,exitCode:1});
  assert.equal(r.valid,true);
  assert.equal(r.passed,false);
  assert.deepEqual(r.failedTests,["nested assertion failure","parent suite"]);
  assert.equal(r.failedTestsTruncated,0);
});
test("reports why a structurally incomplete TAP stream is rejected",()=>{
  const malformed=success.replace("# pass 2","# pass 1");
  const r=summarizeIntelligenceTestOutput({stdout:malformed,exitCode:1});
  assert.equal(r.valid,false);
  assert.equal(r.parseDiagnostic.reason,"footer_count_inconsistent");
});

test("preserves bounded TAP failure diagnostics for root-cause analysis",()=>{
  const output=[
    "TAP version 13","1..2","ok 1 - first test",
    "not ok 2 - process restart recovers checkpoint","  ---",
    "  duration_ms: 4","  failureType: 'testCodeFailure'",
    "  error: 'AssertionError: expected 0 to equal 77'",
    "  code: 'ERR_ASSERTION'","  operator: 'strictEqual'","  ...",
    "# tests 2","# suites 0","# pass 1","# fail 1","# cancelled 0",
    "# skipped 0","# todo 0","# duration_ms 12.5",""
  ].join("\n");
  const r=summarizeIntelligenceTestOutput({stdout:output,exitCode:1});
  assert.equal(r.valid,true);
  assert.deepEqual(r.failureDetails,[{
    test:"process restart recovers checkpoint",
    failureType:"testCodeFailure",
    code:"ERR_ASSERTION",
    operator:"strictEqual",
    error:"AssertionError: expected 0 to equal 77",
    diagnostic:"duration_ms: 4 failureType: 'testCodeFailure' error: 'AssertionError: expected 0 to equal 77' code: 'ERR_ASSERTION' operator: 'strictEqual'"
  }]);
});
test("redacts credentials from preserved TAP failure diagnostics",()=>{
  const output=[
    "TAP version 13","1..1","not ok 1 - safe test","  ---",
    "  error: 'request failed token=ghp_abcdefghijklmnopqrstuvwxyz123456'",
    "  code: 'ERR_ASSERTION'","  ...",
    "# tests 1","# suites 0","# pass 0","# fail 1","# cancelled 0",
    "# skipped 0","# todo 0","# duration_ms 1",""
  ].join("\n");
  const r=summarizeIntelligenceTestOutput({stdout:output,exitCode:1});
  assert.equal(r.valid,true);
  assert.equal(r.failureDetails[0].error,"request failed token=[redacted]");
});
