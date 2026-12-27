import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertActiveTestAuthoringLease, rollbackUnpublishedTestAuthoringClaim, buildTestContent, buildIsolatedTestCommand, normalizeDuplicateStaticImports, buildIsolatedTestDiagnostics, buildCommandFailureDiagnostics, classifyTestAuthoringFailure, isDockerInfrastructureFailure, persistTestAuthoringQueueAtomically, selectNextTestAuthoringMission, reconcileAwaitingMergeMissions, reconcileQueuedPullRequestMissions, validateOrphanBranchEvidence, recoverExpiredTestAuthoringLeases, reconcileAndPersistMissionLifecycle } from "./intelligence-test-authoring-executor.mjs";
import { compactTestAuthoringQueue } from "./intelligence-test-authoring-queue-bridge.mjs";
import { resolvePythonSourceForTestTarget, resolveJavaScriptSourceForTestTarget, buildTestAuthoringPatch } from "./intelligence-test-authoring-executor.mjs";

const SHA="b".repeat(40);
const PATH="scripts/intelligence-example.test.mjs";
const SUMMARY="Add focused regression coverage for the module.";

test("actual executor resolves a sibling Python source and builds a quota-free AST test", async () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-source-resolution-"));
  try {
    const directory = join(root, "ai-singer");
    const sourcePath = "ai-singer/speaker_encoder.py";
    const targetPath = "ai-singer/test_speaker_encoder.py";
    const sourceContent = [
      "def build_speaker_encoder(mel_bins=100):",
      "    if mel_bins < 1:",
      "        raise ValueError('mel_bins must be positive')",
      "    return None"
    ].join("\n");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(root, sourcePath), sourceContent, "utf8");
    const source = resolvePythonSourceForTestTarget(root, targetPath);
    assert.deepEqual(source, { sourcePath, sourceContent });
    let aiCalls = 0;
    const result = await buildTestAuthoringPatch({
      root, baseSha: SHA,
      item: { targetPath, objective: "Add focused tests for ai-singer/speaker_encoder.py." },
      source: null,
      generateAIProposal: async () => { aiCalls++; throw new Error("AI should not be called"); }
    });
    assert.equal(aiCalls, 0);
    assert.equal(result.aiRequired, false);
    assert.equal(result.authoringMode, "deterministic_no_ai");
    assert.match(result.content, /import ast/);
    assert.match(result.content, /EXPECTED_PUBLIC_DECLARATIONS/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("actual executor rejects JavaScript artifacts for Python targets", async () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-reject-js-"));
  try {
    const directory = join(root, "ai-singer");
    const sourcePath = "ai-singer/encoder.py";
    const targetPath = "ai-singer/test_encoder.py";
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(root, sourcePath), "x = 1\n", "utf8");
    const diff = [
      "--- a/" + targetPath, "+++ b/" + targetPath, "@@ -0,0 +1,2 @@",
      "+import test from 'node:test';",
      "+test('wrong language', () => {});", ""
    ].join("\n");
    await assert.rejects(() => buildTestAuthoringPatch({
      root, baseSha: SHA,
      item: { targetPath, objective: "Add Python unit tests for the encoder module." },
      source: null,
      generateAIProposal: async () => ({ ok: true, artifact: { summary: "Add Python unit tests for the encoder module", diff } })
    }), /generated_python_test_contract_invalid/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("builds Python unittest commands rooted at each approved target directory", () => {
  const cases = [
    ["scripts/test_import_additional_instruments.py", "scripts", "test_import_additional_instruments.py"],
    ["ai-singer/test_speaker_encoder.py", "ai-singer", "test_speaker_encoder.py"],
    ["engine/test_model_policy.py", "engine", "test_model_policy.py"]
  ];
  for (const [targetPath, directory, filename] of cases) {
    const command = buildIsolatedTestCommand(targetPath);
    assert.ok(command.startsWith("python3 -m unittest discover -s " + JSON.stringify(directory) + " -p " + JSON.stringify(filename)), targetPath);
    assert.ok(command.includes("grep -Eq 'Ran [1-9][0-9]* tests?'"));
    assert.ok(command.includes("TAP version 13") && command.includes("1..1"));
  }
  assert.throws(() => buildIsolatedTestCommand("scripts/import-additional-instruments.py"), /test_authoring_target_rejected/);
});

test("persists PR lifecycle reconciliation to both queue and self-evolution mission state", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-pr-lifecycle-cross-store-"));
  try {
    const queuePath = join(root, "queue.json");
    const missionStatePath = join(root, "missions.json");
    const missionId = "evolution-1234567890abcdef";
    const queue = {schemaVersion: 1, missions: [{
      missionId, status: "completed", baseSha: SHA,
      prUrl: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/42",
      prNumber: 42, prHeadSha: "c".repeat(40),
      mergedAt: "2026-12-19T00:00:00.000Z",
      mergedHeadSha: "c".repeat(40),
      finishedAt: "2026-12-19T00:00:00.000Z"
    }], history: []};
    const missionState = {schemaVersion: 1, missions: [{
      id: missionId, status: "awaiting_merge", lane: "ai_assisted",
      requiresAI: true, executable: false, baseSha: SHA
    }]};
    writeFileSync(queuePath, JSON.stringify(queue));
    writeFileSync(missionStatePath, JSON.stringify(missionState));
    const result = reconcileAndPersistMissionLifecycle({queuePath, missionStatePath, queue, currentBaseSha: SHA});
    const savedQueue = JSON.parse(readFileSync(queuePath, "utf8"));
    const savedMissions = JSON.parse(readFileSync(missionStatePath, "utf8"));
    assert.equal(result.consistency.valid, true);
    assert.equal(savedMissions.missions[0].status, "completed");
    assert.equal(savedMissions.missions[0].queueStatus, "completed");
    assert.equal(savedQueue.missions.length, 0);
    assert.equal(savedQueue.history[0].missionId, missionId);
    assert.equal(savedQueue.history[0].status, "completed");
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});


test("retries a same-base transient authoring failure during lifecycle reconciliation", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-lifecycle-retry-"));
  try {
    const queuePath = join(root, "queue.json");
    const missionStatePath = join(root, "missions.json");
    const missionId = "evolution-abcdef0123456789";
    const backlogId = "test_coverage_abcdef012345";
    const targetPath = "scripts/intelligence-example.test.mjs";
    const queue = {schemaVersion: 1, missions: [], history: [{
      missionId, backlogId, baseSha: SHA, targetPath,
      status: "failed", lastError: "generated_test_contract_invalid",
      attempts: 1
    }]};
    const missionState = {schemaVersion: 1, missions: [{
      id: missionId, backlogId, baseSha: SHA, targetPath,
      status: "awaiting_ai_quota", lane: "ai_assisted",
      requiresAI: true, executable: false
    }]};
    writeFileSync(queuePath, JSON.stringify(queue));
    writeFileSync(missionStatePath, JSON.stringify(missionState));
    reconcileAndPersistMissionLifecycle({queuePath, missionStatePath, queue, currentBaseSha: SHA});
    const savedQueue = JSON.parse(readFileSync(queuePath, "utf8"));
    const savedMissions = JSON.parse(readFileSync(missionStatePath, "utf8"));
    assert.equal(savedMissions.missions[0].retryCount, 1);
    assert.equal(savedMissions.missions[0].status, "awaiting_ai_quota");
    assert.equal(savedMissions.missions[0].queueStatus, undefined);
    assert.equal(savedQueue.missions.length, 0);
    assert.equal(savedQueue.history.length, 0);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test("atomically persists a complete queue snapshot without leaving temporary files",()=>{
  const root=mkdtempSync(join(tmpdir(),"mehran-queue-atomic-test-"));
  try {
    const path=join(root,"queue.json");
    const queue={schemaVersion:1,missions:[{missionId:"evolution-7777777777777777",status:"queued"}],history:[]};
    persistTestAuthoringQueueAtomically(path,queue);
    const saved=JSON.parse(readFileSync(path,"utf8"));
    assert.equal(saved.missions[0].missionId,queue.missions[0].missionId);
    assert.ok(saved.updatedAt);
    assert.deepEqual(readdirSync(root),["queue.json"]);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});

test("treats ambiguous PR creation outcomes as deferred, never terminal failure",()=>{
  assert.deepEqual(classifyTestAuthoringFailure({
    error:new Error("gh_pr_create_transport_error"),prCreationAttempted:true,itemStatus:"queued"
  }),{deferred:true,preservePrState:false,nextStatus:"queued"});
});

test("keeps transient orphan-branch inspection failures recoverable",()=>{
  const error=new Error("orphan_branch_head_read_deferred");
  error.deferred=true;
  assert.deepEqual(classifyTestAuthoringFailure({
    error,branchPushAttempted:false,prCreationAttempted:false,itemStatus:"leased"
  }),{deferred:true,preservePrState:false,nextStatus:"queued"});
});

test("defers an ambiguous remote branch push so orphan recovery can inspect it",()=>{
  assert.deepEqual(classifyTestAuthoringFailure({
    error:new Error("git_push_transport_timeout"),branchPushAttempted:true,
    prCreationAttempted:false,itemStatus:"leased"
  }),{deferred:true,preservePrState:false,nextStatus:"queued"});
});

test("preserves an already-created PR lifecycle state when queue persistence fails",()=>{
  assert.deepEqual(classifyTestAuthoringFailure({
    error:new Error("queue_write_failed"),prCreationAttempted:true,itemStatus:"awaiting_merge"
  }),{deferred:true,preservePrState:true,nextStatus:"awaiting_merge"});
  assert.deepEqual(classifyTestAuthoringFailure({
    error:new Error("queue_write_failed"),prCreationAttempted:true,itemStatus:"completed"
  }),{deferred:true,preservePrState:true,nextStatus:"completed"});
});

test("ordinary pre-PR deterministic failures remain terminal",()=>{
  assert.deepEqual(classifyTestAuthoringFailure({
    error:new Error("target_rejected"),prCreationAttempted:false,itemStatus:"queued"
  }),{deferred:false,preservePrState:false,nextStatus:"failed"});
});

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

test("deduplicates repeated static imports in newly generated test files",()=>{
  const diff=[
    "--- a/"+PATH,
    "+++ b/"+PATH,
    "@@ -0,0 +1,4 @@",
    "+import { readFileSync } from \"node:fs\";",
    "+import { readFileSync, writeFileSync } from \"node:fs\";",
    "+import { join } from \"node:path\";",
    "+test(\"regression\",()=>{});",
    ""
  ].join("\n");
  const content=buildTestContent({baseSha:SHA,targetPath:PATH,summary:SUMMARY,diff,source:null});
  assert.equal((content.match(/\breadFileSync\b/g)||[]).length,1);
  assert.match(content,/writeFileSync/);
  assert.match(content,/import \{ join \} from "node:path";/);
  assert.equal(normalizeDuplicateStaticImports(content),content);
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
test("classifies Docker daemon, spawn, timeout and image-pull failures as infrastructure",()=>{
  for (const result of [
    {error:{code:"ENOENT",message:"spawnSync docker ENOENT"},status:null},
    {error:{code:"ETIMEDOUT",message:"spawnSync docker ETIMEDOUT"},status:null,signal:"SIGTERM"},
    {status:125,stderr:"Cannot connect to the Docker daemon"},
    {status:1,stderr:"failed to resolve reference: manifest unknown"},
    {status:1,stderr:"context deadline exceeded"}
  ]) {
    assert.equal(isDockerInfrastructureFailure(result),true);
    assert.equal(classifyTestAuthoringFailure({error:{deferred:isDockerInfrastructureFailure(result)}}).nextStatus,"queued");
  }
});
test("does not retry a real regression-test failure as infrastructure",()=>{
  const result={status:1,signal:null,stdout:"not ok 1 - regression",stderr:"AssertionError: expected true"};
  assert.equal(isDockerInfrastructureFailure(result),false);
  assert.equal(classifyTestAuthoringFailure({error:{deferred:isDockerInfrastructureFailure(result)}}).nextStatus,"failed");
});
test("captures sanitized PR-creation command failure diagnostics",()=>{
  const diagnostics=buildCommandFailureDiagnostics({
    status:1,signal:null,
    stdout:"remote response: denied",
    stderr:"HTTP 403: token=ghp_abcdefghijklmnopqrstuvwxyz1234567890 Bearer abc.def.ghi"
  });
  assert.equal(diagnostics.exitCode,1);
  assert.match(diagnostics.stderrExcerpt,/HTTP 403/);
  assert.doesNotMatch(diagnostics.stderrExcerpt,/ghp_abcdefghijklmnopqrstuvwxyz/);
  assert.doesNotMatch(diagnostics.stderrExcerpt,/abc\.def\.ghi/);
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
test("recovers queued missions when a PR was created before queue persistence",()=>{
  const queued={missionId:"evolution-5555555555555555",status:"queued",baseSha:SHA};
  const queue={schemaVersion:1,missions:[queued]};
  const head="9".repeat(40);
  const url="https://github.com/Mehranmsh/mehranmsh.github.io/pull/55";
  const result=reconcileQueuedPullRequestMissions(queue,{getPullRequestsByHead:branch=>{
    assert.equal(branch,"intelligence/github-native-evolution-5555555555555555");
    return [{number:55,url,state:"OPEN",mergedAt:null,baseRefName:"main",
      headRefName:branch,headRefOid:head}];
  }});
  assert.deepEqual(result,[{missionId:queued.missionId,status:"awaiting_merge"}]);
  assert.equal(queued.status,"awaiting_merge");
  assert.equal(queued.prUrl,url);
  assert.equal(queued.prHeadSha,head);
});

test("does not promote queued missions from ambiguous or mismatched PR evidence",()=>{
  const queued={missionId:"evolution-6666666666666666",status:"queued",baseSha:SHA};
  const queue={schemaVersion:1,missions:[queued]};
  reconcileQueuedPullRequestMissions(queue,{getPullRequestsByHead:()=>[
    {number:66,url:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/66",
      state:"MERGED",mergedAt:"2026-12-19T00:00:00Z",baseRefName:"main",
      headRefName:"intelligence/github-native-evolution-6666666666666666",headRefOid:"a".repeat(40)},
    {number:67,url:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/67",
      state:"OPEN",mergedAt:null,baseRefName:"main",
      headRefName:"intelligence/github-native-evolution-6666666666666666",headRefOid:"b".repeat(40)}
  ]});
  assert.equal(queued.status,"queued");
  assert.equal(queued.reconciliationRequired,true);
  assert.equal(queued.lastReconcileError,"queued_pr_identity_conflict");
});

test("reconciles a mission only when the exact recorded PR head is merged",()=>{
  const mission={missionId:"evolution-0123456789abcdef",status:"awaiting_merge",prNumber:42,
    prUrl:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/42",prHeadSha:"d".repeat(40)};
  const queue={schemaVersion:1,missions:[mission]};
  const result=reconcileAwaitingMergeMissions(queue,{getPullRequest:()=>({
    url:mission.prUrl,state:"MERGED",mergedAt:"2026-12-18T00:00:00Z",baseRefName:"main",
    headRefName:"intelligence/github-native-evolution-0123456789abcdef",headRefOid:mission.prHeadSha
  })});
  assert.deepEqual(result,[{missionId:mission.missionId,status:"completed"}]);
  assert.equal(mission.status,"completed");
  assert.equal(mission.mergedHeadSha,mission.prHeadSha);
});

test("retires a closed unmerged PR when its mission-bound branch head drifted, but rejects a changed merged head",()=>{
  const closed={missionId:"evolution-1111111111111111",status:"awaiting_merge",prNumber:7,
    prUrl:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/7",prHeadSha:"a".repeat(40)};
  const changed={missionId:"evolution-2222222222222222",status:"awaiting_merge",prNumber:8,
    prUrl:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/8",prHeadSha:"b".repeat(40)};
  const queue={schemaVersion:1,missions:[closed,changed]};
  reconcileAwaitingMergeMissions(queue,{getPullRequest:number=>number===7?({
    url:closed.prUrl,state:"CLOSED",mergedAt:null,baseRefName:"main",
    headRefName:"intelligence/github-native-evolution-1111111111111111",headRefOid:"c".repeat(40)
  }):({
    url:changed.prUrl,state:"MERGED",mergedAt:"2026-12-18T00:00:00Z",baseRefName:"main",
    headRefName:"intelligence/github-native-evolution-2222222222222222",headRefOid:"c".repeat(40)
  })});
  assert.equal(closed.status,"failed");
  assert.equal(closed.lastError,"pull_request_closed_without_merge");
  assert.equal(closed.reconciliationRequired,false);
  assert.equal(closed.lastReconcileError,null);
  assert.equal(changed.status,"awaiting_merge");
  assert.equal(changed.reconciliationRequired,true);
  assert.equal(changed.lastReconcileError,"pr_identity_or_head_sha_mismatch");
});

test("keeps open PRs awaiting merge and records lookup failures without losing the mission",()=>{
  const mission={missionId:"evolution-3333333333333333",status:"awaiting_merge",prNumber:9,
    prUrl:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/9",prHeadSha:"e".repeat(40)};
  const queue={schemaVersion:1,missions:[mission]};
  reconcileAwaitingMergeMissions(queue,{getPullRequest:()=>({
    url:mission.prUrl,state:"OPEN",mergedAt:null,baseRefName:"main",
    headRefName:"intelligence/github-native-evolution-3333333333333333",headRefOid:mission.prHeadSha
  })});
  assert.equal(mission.status,"awaiting_merge");
  reconcileAwaitingMergeMissions(queue,{getPullRequest:()=>{throw new Error("temporary API failure");}});
  assert.equal(mission.status,"awaiting_merge");
  assert.equal(mission.lastReconcileError,"temporary API failure");
});

test("backfills exact head SHA for legacy queue records only from their mission-bound PR branch",()=>{
  const mission={missionId:"evolution-4444444444444444",status:"awaiting_merge",prNumber:10,
    prUrl:"https://github.com/Mehranmsh/mehranmsh.github.io/pull/10"};
  const head="f".repeat(40);
  const queue={schemaVersion:1,missions:[mission]};
  reconcileAwaitingMergeMissions(queue,{getPullRequest:()=>({
    url:mission.prUrl,state:"MERGED",mergedAt:"2026-12-18T01:00:00Z",baseRefName:"main",
    headRefName:"intelligence/github-native-evolution-4444444444444444",headRefOid:head
  })});
  assert.equal(mission.prHeadSha,head);
  assert.equal(mission.status,"completed");
  assert.ok(mission.prHeadShaBackfilledAt);
});


test("compacts completed and failed missions into bounded history while retaining active missions",()=>{
  const completed={missionId:"evolution-aaaaaaaaaaaaaaaa",status:"completed"};
  const failed={missionId:"evolution-bbbbbbbbbbbbbbbb",status:"failed"};
  const active={missionId:"evolution-cccccccccccccccc",status:"awaiting_merge"};
  const queue=compactTestAuthoringQueue({schemaVersion:1,missions:[completed,failed,active],history:[]});
  assert.deepEqual(queue.missions,[active]);
  assert.deepEqual(queue.history,[completed,failed]);
});

test("accepts only a single-parent orphan branch based exactly on the mission SHA with one additive test target",()=>{
  const head="c".repeat(40);
  const diff=["diff --git a/"+PATH+" b/"+PATH,"--- a/"+PATH,"+++ b/"+PATH,
    "@@ -1,0 +2,1 @@","+test(\"recovered regression\",()=>{});",""].join("\n");
  const valid=validateOrphanBranchEvidence({baseSha:SHA,targetPath:PATH,branchHead:head,
    parentShas:[SHA],changedPaths:[PATH],diff});
  assert.equal(valid.ok,true);
  assert.equal(valid.headSha,head);
  assert.equal(validateOrphanBranchEvidence({baseSha:SHA,targetPath:PATH,branchHead:head,
    parentShas:[],changedPaths:[PATH],diff}).ok,false);
  assert.equal(validateOrphanBranchEvidence({baseSha:SHA,targetPath:PATH,branchHead:head,
    parentShas:["a".repeat(40)],changedPaths:[PATH],diff}).ok,false);
  assert.equal(validateOrphanBranchEvidence({baseSha:SHA,targetPath:PATH,branchHead:head,
    parentShas:[SHA],changedPaths:[PATH,"worker.js"],diff}).ok,false);
  assert.equal(validateOrphanBranchEvidence({baseSha:SHA,targetPath:PATH,branchHead:head,
    parentShas:[SHA],changedPaths:[PATH],diff:diff.replace("+test","-old\n+test")}).ok,false);
  assert.equal(validateOrphanBranchEvidence({baseSha:SHA,targetPath:"worker.js",branchHead:head,
    parentShas:[SHA],changedPaths:["worker.js"],diff}).ok,false);
});


test("rolls back a claim when its checkpoint cannot be published", () => {
  const item = {missionId:"evolution-1234567890abcdef",status:"leased",
    leaseToken:"lease-token-123456789012345",leaseRunId:"run-current",
    leaseStartedAt:"2026-12-19T00:00:00.000Z",leaseExpiresAt:"2026-12-19T00:35:00.000Z"};
  const queue = {schemaVersion:1,missions:[item],history:[]};
  assert.equal(rollbackUnpublishedTestAuthoringClaim(queue,item,{
    runId:"run-current",leaseToken:item.leaseToken,now:Date.parse("2026-12-19T00:01:00.000Z")
  }),true);
  assert.equal(item.status,"queued");
  assert.equal(item.leaseToken,null);
  assert.equal(item.leaseRunId,null);
  assert.equal(item.leaseStartedAt,null);
  assert.equal(item.leaseExpiresAt,null);
  assert.equal(item.lastError,"claim_checkpoint_persistence_failed");
  assert.equal(rollbackUnpublishedTestAuthoringClaim(queue,item,{
    runId:"run-stale",leaseToken:"lease-token-123456789012345"
  }),false);
  const newerLease={...item,status:"leased",leaseToken:"newer-lease-token-123456789",leaseRunId:"run-current"};
  queue.missions[0]=newerLease;
  assert.equal(rollbackUnpublishedTestAuthoringClaim(queue,newerLease,{
    runId:"run-current",leaseToken:"old-lease-token-123456789"
  }),false);
  assert.equal(newerLease.status,"leased");
  assert.equal(newerLease.leaseToken,"newer-lease-token-123456789");
});

test("lease fence accepts only the active matching run, token, base, and expiry", () => {
  const item = {missionId:"evolution-1234567890abcdef",status:"leased",baseSha:SHA,
    leaseToken:"lease-token-123456789012345",leaseRunId:"run-current",
    leaseStartedAt:"2026-12-18T23:50:00.000Z",leaseExpiresAt:"2026-12-19T00:10:00.000Z"};
  const now = Date.parse("2026-12-19T00:00:00.000Z");
  assert.equal(assertActiveTestAuthoringLease(item,{runId:"run-current",baseSha:SHA,
    leaseToken:item.leaseToken,now}).missionId,item.missionId);
  for (const overrides of [
    {runId:"run-stale"},
    {leaseToken:"different-token-123456789"},
    {baseSha:"a".repeat(40)},
    {now:Date.parse("2026-12-19T00:10:00.000Z")}
  ]) {
    assert.throws(()=>assertActiveTestAuthoringLease(item,{
      runId:"run-current",baseSha:SHA,leaseToken:item.leaseToken,now,...overrides
    }),/test_authoring_lease_fence_rejected/);
  }
  assert.throws(()=>assertActiveTestAuthoringLease({...item,status:"queued"},{
    runId:"run-current",baseSha:SHA,leaseToken:item.leaseToken,now
  }),/test_authoring_lease_fence_rejected/);
});

test("recovers an expired executor lease without losing the queued mission", () => {
  const now = Date.parse("2026-12-19T00:00:00.000Z");
  const queue = {schemaVersion: 1, missions: [{
    missionId: "evolution-1234567890abcdef", baseSha: SHA, status: "leased",
    leaseToken: "lease-token-123456789012345", leaseRunId: "run-old",
    leaseStartedAt: "2026-12-18T23:20:00.000Z", leaseExpiresAt: "2026-12-18T23:59:00.000Z"
  }], history: []};
  const result = recoverExpiredTestAuthoringLeases(queue, {now});
  assert.deepEqual(result.recoveredMissionIds, ["evolution-1234567890abcdef"]);
  assert.deepEqual(result.activeMissionIds, []);
  assert.equal(queue.missions[0].status, "queued");
  assert.equal(queue.missions[0].leaseToken, null);
});

test("selects an expired lease for a fresh claim and clears every old lease credential", () => {
  const expired = {
    missionId:"evolution-1234567890abcdef",baseSha:SHA,status:"leased",
    leaseToken:"expired-token-123456789012",leaseRunId:"run-crashed",
    leaseStartedAt:"2026-12-18T23:20:00.000Z",
    leaseExpiresAt:"2026-12-18T23:59:00.000Z"
  };
  const queue = {schemaVersion:1,missions:[expired]};
  const selected = selectNextTestAuthoringMission(queue,SHA,{
    now:Date.parse("2026-12-19T00:00:00.000Z")
  });
  assert.equal(selected.item,expired);
  assert.deepEqual(selected.leaseRecovery.recoveredMissionIds,[expired.missionId]);
  assert.equal(expired.status,"queued");
  assert.equal(expired.leaseToken,null);
  assert.equal(expired.leaseRunId,null);
  assert.equal(expired.leaseStartedAt,null);
  assert.equal(expired.leaseExpiresAt,null);
  assert.equal(expired.reconciliationRequired,false);
});

test("recovers an expired lease before reconciling a PR created before runner failure", () => {
  const queue = {schemaVersion: 1, missions: [{
    missionId: "evolution-1234567890abcdef", baseSha: SHA, status: "leased",
    leaseToken: "expired-token-123456789012", leaseRunId: "run-crashed",
    leaseStartedAt: "2026-12-18T23:20:00.000Z", leaseExpiresAt: "2026-12-18T23:59:00.000Z"
  }], history: []};
  const recovery = recoverExpiredTestAuthoringLeases(queue, {
    now: Date.parse("2026-12-19T00:00:00.000Z")
  });
  assert.deepEqual(recovery.recoveredMissionIds, ["evolution-1234567890abcdef"]);
  const reconciled = reconcileQueuedPullRequestMissions(queue, {
    getPullRequestsByHead: head => [{
      number: 42,
      url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/42",
      state: "OPEN",
      mergedAt: null,
      baseRefName: "main",
      headRefName: head,
      headRefOid: "c".repeat(40)
    }]
  });
  assert.deepEqual(reconciled, [{missionId: "evolution-1234567890abcdef", status: "awaiting_merge"}]);
  assert.equal(queue.missions[0].status, "awaiting_merge");
  assert.equal(queue.missions[0].prNumber, 42);
});

test("clears stale lease credentials when PR reconciliation leaves queued state", () => {
  const missionId = "evolution-1234567890abcdef";
  const branch = "intelligence/github-native-" + missionId;
  const queue = {schemaVersion: 1, missions: [{
    missionId, baseSha: SHA, status: "queued",
    leaseToken: "stale-token", leaseRunId: "old-run",
    leaseStartedAt: "2026-12-18T23:00:00.000Z",
    leaseExpiresAt: "2026-12-18T23:35:00.000Z"
  }], history: []};
  reconcileQueuedPullRequestMissions(queue, {
    getPullRequestsByHead: head => [{
      number: 43,
      url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/43",
      state: "OPEN", mergedAt: null, baseRefName: "main",
      headRefName: head, headRefOid: "d".repeat(40)
    }]
  });
  assert.equal(queue.missions[0].status, "awaiting_merge");
  assert.equal(queue.missions[0].leaseToken, null);
  assert.equal(queue.missions[0].leaseRunId, null);
  assert.equal(queue.missions[0].leaseExpiresAt, null);
});

test("does not reclaim a live lease or an invalid lease without evidence", () => {
  const now = Date.parse("2026-12-19T00:00:00.000Z");
  const queue = {schemaVersion: 1, missions: [
    {missionId: "evolution-1234567890abcdef", baseSha: SHA, status: "leased", leaseToken: "live-token-123456789012", leaseRunId: "run-live", leaseStartedAt: "2026-12-18T23:30:00.000Z", leaseExpiresAt: "2026-12-19T00:10:00.000Z"},
    {missionId: "evolution-abcdef1234567890", status: "leased", leaseExpiresAt: "invalid"}
  ], history: []};
  const result = recoverExpiredTestAuthoringLeases(queue, {now});
  assert.deepEqual(result.activeMissionIds, ["evolution-1234567890abcdef"]);
  assert.deepEqual(result.invalidLeaseMissionIds, ["evolution-abcdef1234567890"]);
  assert.equal(queue.missions[0].status, "leased");
  assert.equal(queue.missions[1].status, "leased");
});

test("does not auto-recover an expired lease with incomplete evidence", () => {
  const queue = {schemaVersion: 1, missions: [{
    missionId: "evolution-abcdef1234567890", baseSha: SHA, status: "leased",
    leaseToken: "short", leaseRunId: "run-old",
    leaseStartedAt: "2026-12-18T23:20:00.000Z",
    leaseExpiresAt: "2026-12-18T23:59:00.000Z"
  }], history: []};
  const result = recoverExpiredTestAuthoringLeases(queue, {
    now: Date.parse("2026-12-19T00:00:00.000Z")
  });
  assert.deepEqual(result.recoveredMissionIds, []);
  assert.deepEqual(result.invalidLeaseMissionIds, ["evolution-abcdef1234567890"]);
  assert.equal(queue.missions[0].status, "leased");
  assert.equal(queue.missions[0].reconciliationRequired, true);
});

test("quarantined invalid leases do not block unrelated queued missions", () => {
  const queue = {schemaVersion:1,missions:[
    {missionId:"evolution-abcdef1234567890",baseSha:SHA,status:"leased",leaseExpiresAt:"invalid"},
    {missionId:"evolution-1234567890abcdef",baseSha:SHA,status:"queued"}
  ],history:[]};
  const result = selectNextTestAuthoringMission(queue,SHA,{now:Date.parse("2026-12-19T00:00:00.000Z")});
  assert.equal(result.item.missionId,"evolution-1234567890abcdef");
  assert.deepEqual(result.leaseRecovery.invalidLeaseMissionIds,["evolution-abcdef1234567890"]);
  assert.equal(queue.missions[0].reconciliationRequired,true);
});

test("returns lease recovery details when selection is blocked by a live lease", () => {
  const queue = {schemaVersion: 1, missions: [{
    missionId: "evolution-1234567890abcdef", baseSha: SHA, status: "leased",
    leaseToken: "live-token-123456789012", leaseRunId: "run-live",
    leaseStartedAt: "2026-12-18T23:30:00.000Z", leaseExpiresAt: "2026-12-19T00:10:00.000Z"
  }], history: []};
  const result = selectNextTestAuthoringMission(queue, SHA, {
    now: Date.parse("2026-12-19T00:00:00.000Z")
  });
  assert.equal(result.item, null);
  assert.deepEqual(result.leaseRecovery.activeMissionIds, ["evolution-1234567890abcdef"]);
  assert.deepEqual(result.leaseRecovery.invalidLeaseMissionIds, []);
});


test("actual executor builds deterministic static JavaScript contract tests without AI", async () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-js-static-source-resolution-"));
  try {
    const directory = join(root, "scripts");
    const sourcePath = "scripts/intelligence-intelligence-example.mjs";
    const targetPath = "scripts/intelligence-example.test.mjs";
    const sourceContent = [
      "async function main() { return true; }",
      "function normalizeResult(value) { return value; }"
    ].join("\n");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(root, sourcePath), sourceContent, "utf8");
    assert.deepEqual(resolveJavaScriptSourceForTestTarget(root, targetPath), { sourcePath, sourceContent });
    let aiCalls = 0;
    const result = await buildTestAuthoringPatch({
      root, baseSha: SHA,
      item: {
        targetPath, sourcePath, lane: "deterministic_static_source_contract",
        requiresAI: false, objective: "Add focused source-contract tests for scripts/intelligence-intelligence-example.mjs."
      },
      source: null,
      generateAIProposal: async () => { aiCalls++; throw new Error("AI should not be called"); }
    });
    assert.equal(aiCalls, 0);
    assert.equal(result.aiRequired, false);
    assert.equal(result.authoringMode, "deterministic_static_source_contract");
    assert.match(result.content, /readFileSync\(new URL/);
    assert.match(result.content, /source declares main/);
    assert.match(result.content, /source declares normalizeResult/);
    assert.doesNotMatch(result.content, /import .*example\.mjs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deterministic static JavaScript lane rejects exported source without calling AI", async () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-js-static-exported-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/intelligence-intelligence-example.mjs"), "export function main() { return true; }\n", "utf8");
    let aiCalls = 0;
    await assert.rejects(() => buildTestAuthoringPatch({
      root, baseSha: SHA,
      item: {
        targetPath: "scripts/intelligence-example.test.mjs", sourcePath: "scripts/intelligence-intelligence-example.mjs",
        lane: "deterministic_static_source_contract", requiresAI: false,
        objective: "Add focused tests for the module."
      },
      source: null,
      generateAIProposal: async () => { aiCalls++; throw new Error("AI should not be called"); }
    }), /deterministic_static_source_has_exports/);
    assert.equal(aiCalls, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
