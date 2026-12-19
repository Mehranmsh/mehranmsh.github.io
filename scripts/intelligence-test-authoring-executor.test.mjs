import test from "node:test";
import assert from "node:assert/strict";
import { buildTestContent, buildIsolatedTestDiagnostics, buildTestAuthoringRetryObjective, selectNextTestAuthoringMission } from "./intelligence-test-authoring-executor.mjs";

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

test("preserves bounded Docker and TAP failure evidence without exposing secrets",()=>{
  const diagnostics=buildIsolatedTestDiagnostics({
    test:{
      status:1,signal:"",
      stdout:"not ok 1 - expected result\n"+"x".repeat(900),
      stderr:"Authorization: Bearer abcdefghijklmnop token=ghp_abcdefghijklmnopqrstuvwxyz123456"
    },
    evidence:{
      valid:true,passed:false,summary:{total:1,passed:0,failed:1,cancelled:0},
      failureClass:"assertion",failedTests:["expected result"]
    }
  });
  assert.equal(diagnostics.exitCode,1);
  assert.equal(diagnostics.evidence.failureClass,"assertion");
  assert.deepEqual(diagnostics.evidence.failedTests,["expected result"]);
  assert.ok(diagnostics.stdoutTail.length<=700);
  assert.ok(diagnostics.stderrTail.length<=700);
  const syntaxOutput="SyntaxError: Unexpected token '<'\n"+"x".repeat(900)+"\n    at ModuleLoader.load (node:internal/modules/esm/loader:000:00)";
  const syntaxDiagnostics=buildIsolatedTestDiagnostics({
    test:{status:1,stdout:syntaxOutput,stderr:""},
    evidence:{valid:true,passed:false,failureClass:"syntax",failedTests:[PATH]}
  });
  assert.match(syntaxDiagnostics.stdoutExcerpt,/SyntaxError: Unexpected token/);
  assert.match(syntaxDiagnostics.stdoutExcerpt,/ModuleLoader\.load/);
  assert.ok(syntaxDiagnostics.stdoutExcerpt.length<1500);
  assert.doesNotMatch(JSON.stringify(diagnostics),/abcdefghijklmnop|ghp_abcdefghijklmnopqrstuvwxyz123456/);
});
test("records Docker spawn failures and timeout signals",()=>{
  const diagnostics=buildIsolatedTestDiagnostics({
    test:{status:null,signal:"SIGTERM",error:{code:"ETIMEDOUT",syscall:"spawnSync docker",message:"spawnSync docker ETIMEDOUT"}},
    evidence:{valid:false,code:"tap_summary_missing_or_invalid"}
  });
  assert.equal(diagnostics.exitCode,null);
  assert.equal(diagnostics.signal,"SIGTERM");
  assert.equal(diagnostics.spawnError.code,"ETIMEDOUT");
  assert.equal(diagnostics.evidence.failureClass,"tap_summary_missing_or_invalid");
});

test("skips stale queued missions and selects the next mission bound to current main SHA",()=>{
  const current="c".repeat(40);
  const stale={missionId:"evolution-1111111111111111",baseSha:"a".repeat(40),status:"queued"};
  const fresh={missionId:"evolution-2222222222222222",baseSha:current,status:"queued"};
  const queue={schemaVersion:1,missions:[stale,fresh]};
  const selected=selectNextTestAuthoringMission(queue,current);
  assert.equal(selected.item,fresh);
  assert.deepEqual(selected.staleMissionIds,[stale.missionId]);
  assert.equal(stale.status,"failed");
  assert.equal(stale.lastError,"stale_mission_base_sha");
  assert.equal(fresh.status,"queued");
});


test("normalizes standard /dev/null headers and unprefixed additions for a new test file",()=>{
  const diff=[
    "--- /dev/null",
    "+++ b/"+PATH,
    "@@ -0,0 +1,3 @@",
    "+import test from \"node:test\";",
    "import assert from \"node:assert/strict\";",
    "+test(\"regression\",()=>assert.ok(true));",
    ""
  ].join("\n");
  const content=buildTestContent({baseSha:SHA,targetPath:PATH,summary:SUMMARY,diff,source:null});
  assert.equal(content,'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("regression",()=>assert.ok(true));\n');
});
test("adds bounded sanitized failure feedback to exactly one test-authoring retry",()=>{
  const item={
    objective:"Add focused regression tests for the bounded response module.",
    testFailureRetries:1,
    lastDiagnostics:{
      evidence:{failureClass:"assertion",failedTests:["readBoundedResponse: valid response"]},
      stdoutExcerpt:"Response exceeded the configured byte limit."
    }
  };
  const retry=buildTestAuthoringRetryObjective(item);
  assert.match(retry,/Previous generated test failed isolated validation/);
  assert.match(retry,/Response exceeded the configured byte limit/);
  assert.ok(retry.length<=780);
  assert.equal(buildTestAuthoringRetryObjective({...item,testFailureRetries:0}),item.objective);
});

test("does not include unredacted secrets in retry feedback",()=>{
  const retry=buildTestAuthoringRetryObjective({
    objective:"Add focused regression tests for the module.",
    testFailureRetries:1,
    lastDiagnostics:{evidence:{failureClass:"assertion"},stdoutExcerpt:"token=ghp_abcdefghijklmnopqrstuvwxyz123456"}
  });
  assert.doesNotMatch(retry,/ghp_abcdefghijklmnopqrstuvwxyz123456/);
  assert.match(retry,/REDACTED/);
});
