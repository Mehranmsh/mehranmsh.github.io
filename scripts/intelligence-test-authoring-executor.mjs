/**
 * Executes at most one queued test-authoring mission.
 * Worker owns AI quota; Docker has no network or credentials; only additive
 * test-file changes are accepted. Queue state is persisted by the workflow.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync, renameSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { generateGithubNativeAIProposal } from "./intelligence-github-native-ai-transport.mjs";
import { applyValidatedPatchInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedTestAuthoringTarget } from "./intelligence-patch-policy.mjs";
import { compactTestAuthoringQueue, persistSelfEvolutionMissionStateAtomically, reconcileTestAuthoringMissionStatuses, validateTestAuthoringCrossStoreState, validateTestAuthoringQueueIdentityUniqueness } from "./intelligence-test-authoring-queue-bridge.mjs";
import { validateNewTestFileDiff } from "./intelligence-patch-generation-service.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";

const REPO = "Mehranmsh/mehranmsh.github.io";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
function run(cmd,args,{cwd,timeout=120000,allowFailure=false}={}) {
  const env={...process.env,GIT_TERMINAL_PROMPT:"0"};
  delete env.MEHRAN_ORCHESTRATOR_TOKEN;
  const r=spawnSync(cmd,args,{cwd,encoding:"utf8",timeout,maxBuffer:2*1024*1024,env});
  if(!allowFailure&&(r.error||r.status!==0)) throw new Error(String(r.error?.message||r.stderr||r.stdout||cmd+"_failed").slice(-1200));
  return r;
}
function runDeferred(cmd,args,{code=cmd+"_recovery_lookup_deferred",...options}={}) {
  const result=run(cmd,args,{...options,allowFailure:true});
  if(result.error||result.status!==0) {
    const error=new Error(code);
    error.code=code;
    error.deferred=true;
    throw error;
  }
  return result;
}
export function buildIsolatedTestCommand(targetPath) {
  if (typeof targetPath !== "string" || !isAllowedTestAuthoringTarget(targetPath)) {
    throw new Error("test_authoring_target_rejected");
  }
  if (targetPath.toLowerCase().endsWith(".py")) {
    const filename = targetPath.slice(targetPath.lastIndexOf("/") + 1);
    return "python3 -m unittest discover -s scripts -p " + JSON.stringify(filename) +
      " -v > /tmp/python-target.log 2>&1; target_status=$?; " +
      "if ! grep -Eq 'Ran [1-9][0-9]* tests?' /tmp/python-target.log; then target_status=1; fi; " +
      "cat /tmp/python-target.log; printf 'TAP version 13\\n1..1\\n'; " +
      "if [ \\"$target_status\\" -eq 0 ]; then printf 'ok 1 - Python unittest target\\n'; pass=1; fail=0; " +
      "else printf 'not ok 1 - Python unittest target\\n'; pass=0; fail=1; fi; " +
      "printf '# tests 1\\n# suites 0\\n# pass %s\\n# fail %s\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n# duration_ms 0\\n' \\"$pass\\" \\"$fail\\"; " +
      "exit \\"$target_status\\"";
  }
  return "node --test --test-reporter=tap " + JSON.stringify(targetPath) +
    " >/tmp/target-tests.tap; target_status=$?; if [ \\"$target_status\\" -ne 0 ]; then cat /tmp/target-tests.tap; exit \\"$target_status\\"; fi; node --test --test-reporter=tap";
}

export function isDockerInfrastructureFailure(result={}) {
  if (result.error || result.status === null || result.status === undefined || result.signal) return true;
  const output = String(result.stderr || result.stdout || "").toLowerCase();
  return /cannot connect to the docker daemon|docker daemon is not running|error during connect|failed to dial|pull access denied|manifest unknown|toomanyrequests|i\/o timeout|context deadline exceeded|temporary failure in name resolution|network is unreachable|connection reset by peer|tls handshake timeout|unexpected eof/.test(output);
}
function readQueue(path) {
  const value=JSON.parse(readFileSync(path,"utf8"));
  if(!value||value.schemaVersion!==1||!Array.isArray(value.missions)||value.missions.length>350||
    (value.history!==undefined&&(!Array.isArray(value.history)||value.history.length>250))) throw new Error("test_authoring_queue_invalid");
  const identityCheck = validateTestAuthoringQueueIdentityUniqueness(value);
  if (!identityCheck.valid) throw new Error(identityCheck.reason);
  compactTestAuthoringQueue(value);
  if(value.missions.length>100) throw new Error("test_authoring_active_queue_full");
  return value;
}
export function persistTestAuthoringQueueAtomically(path, queue) {
  compactTestAuthoringQueue(queue);
  if(queue.missions.length>100) throw new Error("test_authoring_active_queue_full");
  queue.updatedAt = new Date().toISOString();
  const tempDir=mkdtempSync(path+".tmp-");
  const tempFile=join(tempDir,"queue.json");
  try {
    writeFileSync(tempFile,JSON.stringify(queue,null,2)+"\n",{flag:"wx"});
    renameSync(tempFile,path);
  } finally {
    // A cleanup failure after rename must not turn a committed write into a false failure.
    try { rmSync(tempDir,{recursive:true,force:true}); } catch {}
  }
}
function persistQueue(path, queue) {
  return persistTestAuthoringQueueAtomically(path,queue);
}
function additiveOnly(diff) {
  const lines=String(diff||"").split("\n");
  return lines.some(x=>x.startsWith("@@")) && !lines.some(x=>x.startsWith("-")&&!x.startsWith("---"));
}
export function validateOrphanBranchEvidence({baseSha,targetPath,branchHead,parentShas,changedPaths,diff}={}) {
  if(!/^[a-f0-9]{40}$/.test(String(baseSha||"")) ||
      !/^[a-f0-9]{40}$/.test(String(branchHead||"").toLowerCase()) ||
      !isAllowedTestAuthoringTarget(targetPath) ||
      !Array.isArray(parentShas) || parentShas.length!==1 ||
      String(parentShas[0]).toLowerCase()!==baseSha ||
      !Array.isArray(changedPaths) || changedPaths.length!==1 || changedPaths[0]!==targetPath ||
      !additiveOnly(diff)) return {ok:false,code:"orphan_branch_evidence_rejected"};
  return {ok:true,headSha:String(branchHead).toLowerCase(),baseSha,targetPath};
}
function safeSource(root,path) {
  if(!isAllowedTestAuthoringTarget(path)) throw new Error("test_authoring_target_rejected");
  const base=realpathSync(root), file=join(root,path), parent=realpathSync(join(root,path.split("/").slice(0,-1).join("/")));
  if(!parent.startsWith(base+sep)) throw new Error("test_target_parent_outside_worktree");
  if(!existsSync(file)) return null;
  const real=realpathSync(file), stat=lstatSync(file);
  if(!real.startsWith(base+sep)||!stat.isFile()||stat.isSymbolicLink()) throw new Error("test_target_not_regular_file");
  const source=readFileSync(real,"utf8");
  if(Buffer.byteLength(source)>128*1024) throw new Error("test_target_too_large");
  return source;
}
const DIAGNOSTIC_TEXT_LIMIT = 700;
function redactDiagnosticText(value) {
  return String(value || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/\b(token|secret|password|authorization|api[_-]?key)(\s*[:=]\s*|\s+)[^\s,;]+/gi, "$1$2[REDACTED]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim();
}
function diagnosticExcerpt(value) {
  const text = redactDiagnosticText(value);
  if (text.length <= DIAGNOSTIC_TEXT_LIMIT * 2) return text;
  return text.slice(0, DIAGNOSTIC_TEXT_LIMIT) + " …[middle omitted]… " + text.slice(-DIAGNOSTIC_TEXT_LIMIT);
}
function diagnosticTail(value) {
  return redactDiagnosticText(value).slice(-DIAGNOSTIC_TEXT_LIMIT);
}
function diagnosticHead(value) {
  return redactDiagnosticText(value).slice(0, DIAGNOSTIC_TEXT_LIMIT);
}
export function buildIsolatedTestDiagnostics({test={},evidence={}}={}) {
  const spawnError=test.error ? {
    code:diagnosticTail(test.error.code || ""),
    syscall:diagnosticTail(test.error.syscall || ""),
    message:diagnosticTail(test.error.message || "")
  } : null;
  return {
    exitCode:Number.isInteger(test.status)?test.status:null,
    signal:diagnosticTail(test.signal || "") || null,
    spawnError,
    evidence:{
      valid:evidence.valid===true,
      passed:evidence.passed===true,
      summary:evidence.summary||null,
      failureClass:diagnosticTail(evidence.failureClass || evidence.code || (spawnError?"docker_spawn_error":"unknown")),
      failedTests:Array.isArray(evidence.failedTests)?evidence.failedTests.slice(0,8).map(x=>diagnosticTail(x)).filter(Boolean):[]
    },
    stdoutHead:diagnosticHead(test.stdout),
    stdoutTail:diagnosticTail(test.stdout),
    stderrHead:diagnosticHead(test.stderr),
    stderrTail:diagnosticTail(test.stderr),
    stdoutExcerpt:diagnosticExcerpt(test.stdout),
    stderrExcerpt:diagnosticExcerpt(test.stderr)
  };
}
export function buildCommandFailureDiagnostics(result={}) {
  return {
    exitCode:Number.isInteger(result.status)?result.status:null,
    signal:diagnosticTail(result.signal||"")||null,
    spawnError:result.error?{
      code:diagnosticTail(result.error.code||""),
      syscall:diagnosticTail(result.error.syscall||""),
      message:diagnosticTail(result.error.message||"")
    }:null,
    stdoutExcerpt:diagnosticExcerpt(result.stdout||""),
    stderrExcerpt:diagnosticExcerpt(result.stderr||"")
  };
}
export function normalizeDuplicateStaticImports(source) {
  const lines = String(source ?? "").split("\n");
  const seenByModule = new Map();
  const output = [];
  for (const line of lines) {
    const match = /^(\s*)import\s+(.+?)\s+from\s+([\"'])([^\"']+)\3\s*;?\s*$/.exec(line);
    if (!match) { output.push(line); continue; }
    const [, indent, clause, quote, moduleName] = match;
    const seen = seenByModule.get(moduleName) || new Set();
    seenByModule.set(moduleName, seen);
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < clause.length; i++) {
      if (clause[i] === "{") depth++;
      else if (clause[i] === "}") depth--;
      else if (clause[i] === "," && depth === 0) {
        parts.push(clause.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(clause.slice(start).trim());
    const kept = [];
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("{") && part.endsWith("}")) {
        const names = part.slice(1, -1).split(",").map(value => value.trim()).filter(Boolean);
        const unique = names.filter(name => {
          const pieces = name.split(/\s+as\s+/);
          const local = (pieces[1] || pieces[0]).trim();
          if (seen.has(local)) return false;
          seen.add(local);
          return true;
        });
        if (unique.length) kept.push("{ " + unique.join(", ") + " }");
        continue;
      }
      const namespace = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
      const local = namespace ? namespace[1] : /^([A-Za-z_$][\w$]*)$/.exec(part)?.[1];
      if (!local || seen.has(local)) continue;
      seen.add(local);
      kept.push(part);
    }
    if (kept.length) output.push(indent + "import " + kept.join(", ") + " from " + quote + moduleName + quote + ";");
  }
  return output.join("\n");
}

export function buildTestContent({baseSha,targetPath,summary,diff,source}) {
  if(!isAllowedTestAuthoringTarget(targetPath)) throw new Error("test_authoring_target_rejected");
  if(source!==null) {
    if(!additiveOnly(diff)) throw new Error("test_authoring_patch_must_be_additive");
    const result=applyValidatedPatchInMemory({baseSha,expectedBaseSha:baseSha,source,targetPath,summary,diff});
    if(!result.ok||typeof result.content!=="string") throw new Error("validated_test_patch_rejected:"+String(result.code||"unknown"));
    return result.content;
  }
  const checked=validateNewTestFileDiff({baseSha,targetPath,summary,diff});
  if(!checked.ok) throw new Error("new_test_patch_invalid:"+checked.code);
  return normalizeDuplicateStaticImports(checked.content);
}
export function classifyTestAuthoringFailure({error,prCreationAttempted=false,branchPushAttempted=false,itemStatus=""}={}) {
  const preservePrState=itemStatus==="awaiting_merge" || itemStatus==="completed";
  // A failed push response is ambiguous: the remote may have accepted the commit
  // before the connection failed. Keep the mission recoverable so the next run
  // can inspect the exact remote branch instead of terminally failing it.
  const deferred=error?.deferred===true || prCreationAttempted===true ||
    branchPushAttempted===true || itemStatus==="awaiting_merge";
  return {deferred,preservePrState,nextStatus:preservePrState?itemStatus:deferred?"queued":"failed"};
}
export function rollbackUnpublishedTestAuthoringClaim(queue,item,{runId="",leaseToken="",now=Date.now()}={}) {
  if (!queue || !Array.isArray(queue.missions) || !item ||
      !queue.missions.includes(item) || item.status !== "leased" ||
      typeof leaseToken !== "string" || leaseToken.length < 20 ||
      item.leaseToken !== leaseToken ||
      item.leaseRunId !== String(runId || "local").slice(0,80)) return false;
  updateItem(queue,item,"queued",{
    claimCheckpointRollbackAt:new Date(now).toISOString(),
    lastError:"claim_checkpoint_persistence_failed"
  });
  return true;
}
function updateItem(queue,item,status,extra={}) {
  item.status=status;
  item.updatedAt=new Date().toISOString();
  if (status !== "leased") {
    item.leaseToken = null;
    item.leaseRunId = null;
    item.leaseStartedAt = null;
    item.leaseExpiresAt = null;
  }
  Object.assign(item,extra);
  queue.updatedAt=item.updatedAt;
}
export function reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha}={}) {
  if (typeof queuePath !== "string" || !queuePath ||
      typeof missionStatePath !== "string" || !missionStatePath ||
      !queue || !Array.isArray(queue.missions)) {
    throw new Error("test_authoring_lifecycle_persistence_input_invalid");
  }
  const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
    throw new Error("self_evolution_mission_state_invalid");
  }
  const reconciliation = reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), currentBaseSha);
  const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
  if (!consistency.valid) throw new Error(consistency.reason);
  persistTestAuthoringQueueAtomically(queuePath, queue);
  persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
  return {reconciliation, consistency};
}
export function reconcileAwaitingMergeMissions(queue, { getPullRequest } = {}) {
  if (!queue || !Array.isArray(queue.missions) || typeof getPullRequest !== "function") {
    throw new Error("test_authoring_reconciliation_input_invalid");
  }
  const reconciled = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "awaiting_merge") continue;
    const number = Number(item.prNumber);
    let expectedHead = String(item.prHeadSha || "").toLowerCase();
    const expectedUrl = "https://github.com/" + REPO + "/pull/" + number;
    const expectedBranch = "intelligence/github-native-" +
      String(item.missionId || "").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    if (!Number.isSafeInteger(number) || number < 1 || item.prUrl !== expectedUrl ||
        !/^evolution-[a-f0-9]{16}$/.test(String(item.missionId || "")) ||
        (expectedHead && !/^[a-f0-9]{40}$/.test(expectedHead))) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "pr_identity_evidence_incomplete";
      continue;
    }
    let pr;
    try { pr = getPullRequest(number); }
    catch (error) {
      item.lastReconcileError = String(error?.message || "pr_lookup_failed").slice(0, 160);
      continue;
    }
    const observedHead = String(pr?.headRefOid || "").toLowerCase();
    if (!pr || pr.url !== expectedUrl || pr.baseRefName !== "main" ||
        pr.headRefName !== expectedBranch || !/^[a-f0-9]{40}$/.test(observedHead) ||
        (expectedHead && observedHead !== expectedHead)) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "pr_identity_or_head_sha_mismatch";
      continue;
    }
    if (!expectedHead) {
      expectedHead = observedHead;
      item.prHeadSha = observedHead;
      item.prHeadShaBackfilledAt = new Date().toISOString();
    }
    if (pr.mergedAt) {
      updateItem(queue, item, "completed", {
        mergedAt: pr.mergedAt, mergedHeadSha: expectedHead,
        reconciliationRequired: false, lastReconcileError: null,
        finishedAt: pr.mergedAt
      });
      reconciled.push({ missionId: item.missionId, status: "completed" });
    } else if (pr.state === "CLOSED") {
      updateItem(queue, item, "failed", {
        lastError: "pull_request_closed_without_merge",
        reconciliationRequired: false, lastReconcileError: null,
        finishedAt: new Date().toISOString()
      });
      reconciled.push({ missionId: item.missionId, status: "failed" });
    }
  }
  return reconciled;
}
export function reconcileQueuedPullRequestMissions(queue, { getPullRequestsByHead } = {}) {
  if (!queue || !Array.isArray(queue.missions) || typeof getPullRequestsByHead !== "function") {
    throw new Error("test_authoring_queued_pr_reconciliation_input_invalid");
  }
  const reconciled = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "queued") continue;
    if (!/^evolution-[a-f0-9]{16}$/.test(String(item.missionId || ""))) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_mission_identity_invalid";
      continue;
    }
    const branch = "intelligence/github-native-" + item.missionId.toLowerCase();
    let prs;
    try { prs = getPullRequestsByHead(branch); }
    catch (error) {
      item.lastReconcileError = String(error?.message || "queued_pr_lookup_failed").slice(0, 160);
      continue;
    }
    if (!Array.isArray(prs) || prs.length > 1) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_identity_conflict";
      continue;
    }
    if (prs.length === 0) continue;
    const pr = prs[0];
    const number = Number(pr?.number);
    const url = "https://github.com/" + REPO + "/pull/" + number;
    const head = String(pr?.headRefOid || "").toLowerCase();
    if (!Number.isSafeInteger(number) || number < 1 || pr.url !== url ||
        pr.baseRefName !== "main" || pr.headRefName !== branch ||
        !/^[a-f0-9]{40}$/.test(head)) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_identity_or_head_invalid";
      continue;
    }
    const status = pr.mergedAt ? "completed" : pr.state === "CLOSED" ? "failed" :
      pr.state === "OPEN" ? "awaiting_merge" : "";
    if (!status) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_state_unknown";
      continue;
    }
    updateItem(queue, item, status, {
      prUrl: url, prNumber: number, prHeadSha: head,
      recoveredExistingPrAt: new Date().toISOString(),
      reconciliationRequired: false, lastReconcileError: null,
      ...(status === "completed" ? { mergedAt: pr.mergedAt, mergedHeadSha: head, finishedAt: pr.mergedAt } : {}),
      ...(status === "failed" ? { lastError: "pull_request_closed_without_merge", finishedAt: new Date().toISOString() } : {})
    });
    reconciled.push({ missionId: item.missionId, status });
  }
  return reconciled;
}
export function assertActiveTestAuthoringLease(item, {runId="",baseSha,leaseToken,now=Date.now()}={}) {
  const startedAt = Date.parse(item?.leaseStartedAt || "");
  const expiresAt = Date.parse(item?.leaseExpiresAt || "");
  if (!item || item.status !== "leased" || typeof leaseToken !== "string" ||
      leaseToken.length < 20 || item.leaseToken !== leaseToken ||
      item.leaseRunId !== String(runId || "local").slice(0,80) ||
      item.baseSha !== baseSha || !Number.isFinite(startedAt) || !Number.isFinite(expiresAt) ||
      expiresAt <= startedAt || expiresAt <= now) {
    throw new Error("test_authoring_lease_fence_rejected");
  }
  return {missionId:item.missionId,leaseRunId:item.leaseRunId,expiresAt};
}
export function recoverExpiredTestAuthoringLeases(queue, { now = Date.now() } = {}) {
  if (!queue || !Array.isArray(queue.missions) || !Number.isFinite(now)) {
    throw new Error("test_authoring_lease_recovery_input_invalid");
  }
  const recoveredMissionIds = [];
  const activeMissionIds = [];
  const invalidLeaseMissionIds = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "leased") continue;
    const startedAt = Date.parse(item.leaseStartedAt || "");
    const expiresAt = Date.parse(item.leaseExpiresAt || "");
    const validLeaseEvidence = typeof item.leaseToken === "string" && item.leaseToken.length >= 20 &&
      typeof item.leaseRunId === "string" && item.leaseRunId.length > 0 &&
      Number.isFinite(startedAt) && Number.isFinite(expiresAt) && expiresAt > startedAt &&
      /^[a-f0-9]{40}$/.test(String(item.baseSha || ""));
    if (!validLeaseEvidence) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "lease_evidence_invalid";
      invalidLeaseMissionIds.push(item.missionId);
      continue;
    }
    if (expiresAt > now) {
      activeMissionIds.push(item.missionId);
      continue;
    }
    updateItem(queue, item, "queued", {
      recoveredLeaseAt: new Date(now).toISOString(),
      previousLeaseRunId: String(item.leaseRunId || "").slice(0, 80),
      leaseToken: null,
      leaseRunId: null,
      leaseExpiresAt: null,
      reconciliationRequired: false,
      lastReconcileError: null
    });
    recoveredMissionIds.push(item.missionId);
  }
  return { recoveredMissionIds, activeMissionIds, invalidLeaseMissionIds };
}
export function selectNextTestAuthoringMission(queue, baseSha, options = {}) {
  if (!queue || !Array.isArray(queue.missions) || !/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    throw new Error("test_authoring_selection_input_invalid");
  }
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const leaseRecovery = recoverExpiredTestAuthoringLeases(queue, { now });
  const staleMissionIds = [];
  for (const mission of queue.missions) {
    if (mission?.status !== "queued" || mission.baseSha === baseSha) continue;
    mission.status = "failed";
    mission.lastError = "stale_mission_base_sha";
    mission.updatedAt = new Date(now).toISOString();
    mission.finishedAt = mission.updatedAt;
    staleMissionIds.push(mission.missionId);
  }
  // A valid live lease serializes execution. A quarantined invalid lease cannot
  // pass the lease fence, so it must not block unrelated queued missions.
  const item = leaseRecovery.activeMissionIds.length
    ? null
    : queue.missions.find(mission => mission && mission.status === "queued" && mission.baseSha === baseSha) || null;
  if (staleMissionIds.length || leaseRecovery.recoveredMissionIds.length) queue.updatedAt = new Date(now).toISOString();
  return { item, staleMissionIds, leaseRecovery };
}
export async function executeNextTestAuthoringMission({queuePath="intelligence/github-native/test-authoring/queue.json",missionStatePath="",baseSha,runId="",reconcileOnly=false,claimOnly=false,resumeMissionId="",resumeLeaseToken=""}={}) {
  const queue=readQueue(queuePath);
  // Expired leases must become queued before PR reconciliation, otherwise a PR
  // created just before a runner crash can be missed and recreated on retry.
  const expiredLeaseRecovery = recoverExpiredTestAuthoringLeases(queue);
  const persistLifecycle = () => missionStatePath
    ? reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha:baseSha})
    : persistQueue(queuePath,queue);
  if (missionStatePath) {
    const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
    if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
      throw new Error("self_evolution_mission_state_invalid");
    }
    reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), baseSha);
    const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
    if (!consistency.valid) throw new Error(consistency.reason);
    // Persist queue first; if either write fails, fail closed before any mission can be claimed.
    persistTestAuthoringQueueAtomically(queuePath, queue);
    persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
  }
  const reconciledQueued = reconcileQueuedPullRequestMissions(queue, {
    getPullRequestsByHead: head => {
      const result = run("gh", ["pr", "list", "--repo", REPO, "--head", head, "--state", "all", "--json",
        "number,url,state,mergedAt,baseRefName,headRefName,headRefOid"], { allowFailure: true });
      if (result.status !== 0) throw new Error("queued_pr_lookup_unavailable");
      return JSON.parse(result.stdout || "[]");
    }
  });
  const reconciled = reconcileAwaitingMergeMissions(queue, {
    getPullRequest: number => {
      const result = run("gh", ["pr", "view", String(number), "--repo", REPO, "--json",
        "url,state,mergedAt,baseRefName,headRefName,headRefOid"], { allowFailure: true });
      if (result.status !== 0) throw new Error("pr_lookup_unavailable");
      return JSON.parse(result.stdout || "{}");
    }
  });
  if (reconcileOnly === true) {
    if (missionStatePath) {
      reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha:baseSha});
    } else {
      persistLifecycle();
    }
    return {success:true,skipped:true,reason:"pr_lifecycle_reconciliation_only",reconciled:[...reconciledQueued,...reconciled],expiredLeaseRecovery};
  }
  let item, staleMissionIds=[], leaseRecovery={activeMissionIds:[],invalidLeaseMissionIds:[],recoveredMissionIds:[]};
  if (resumeMissionId || resumeLeaseToken) {
    if (!/^evolution-[a-f0-9]{16}$/.test(String(resumeMissionId)) ||
        typeof resumeLeaseToken !== "string" || resumeLeaseToken.length < 20) {
      throw new Error("test_authoring_resume_lease_identity_invalid");
    }
    item = queue.missions.find(candidate => candidate?.missionId === resumeMissionId && candidate.status === "leased") || null;
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
  } else {
    if (claimOnly !== true) throw new Error("test_authoring_claim_checkpoint_required");
    ({item,staleMissionIds,leaseRecovery}=selectNextTestAuthoringMission(queue,baseSha));
  }
  if(!item) {
    persistLifecycle();
    const reason = leaseRecovery.invalidLeaseMissionIds.length ? "invalid_executor_lease_requires_review" :
      leaseRecovery.activeMissionIds.length ? "executor_lease_still_active" :
      staleMissionIds.length ? "stale_queued_missions_rejected" : "no_queued_test_authoring_mission";
    return {success:true,skipped:true,reason,staleMissionIds,leaseRecovery};
  }
  const startedAt=new Date().toISOString();
  let workspace="",tempRoot="",branchPushAttempted=false,prCreationAttempted=false;
  try {
    if (claimOnly === true) {
      const leaseNow = Date.now();
      const leaseToken = randomUUID();
      updateItem(queue,item,"leased",{
        leaseToken,
        leaseRunId:String(runId || "local").slice(0,80),
        leaseStartedAt:new Date(leaseNow).toISOString(),
        leaseExpiresAt:new Date(leaseNow + 35 * 60 * 1000).toISOString()
      });
      if (missionStatePath) {
        const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
        reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), baseSha);
        const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
        if (!consistency.valid) throw new Error(consistency.reason);
        persistTestAuthoringQueueAtomically(queuePath, queue);
        persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
      } else {
        persistLifecycle();
      }
      return {success:true,claimed:true,checkpointRequired:true,missionId:item.missionId,
        leaseToken,leaseRunId:item.leaseRunId,leaseExpiresAt:item.leaseExpiresAt,baseSha:item.baseSha};
    }
    if(!/^[a-f0-9]{40}$/.test(String(baseSha||""))||item.baseSha!==baseSha) throw new Error("stale_mission_base_sha");
    if(typeof item.missionId!=="string"||!/^evolution-[a-f0-9]{16}$/.test(item.missionId)) throw new Error("mission_id_invalid");
    if(!isAllowedTestAuthoringTarget(item.targetPath)) throw new Error("test_authoring_target_rejected");
    if(typeof item.objective!=="string"||item.objective.trim().length<12) throw new Error("mission_objective_invalid");
    const slug=item.missionId.toLowerCase().replace(/[^a-z0-9-]/g,"-").slice(0,48);
    const branch="intelligence/github-native-"+slug;
    const existingResult=run("gh",["pr","list","--repo",REPO,"--head",branch,"--state","all","--json",
      "number,url,state,mergedAt,baseRefName,headRefName,headRefOid"],{allowFailure:true});
    if(existingResult.status!==0) {
      const lookupError=new Error("test_authoring_existing_pr_lookup_unavailable");
      lookupError.code="test_authoring_existing_pr_lookup_unavailable";
      lookupError.deferred=true;
      throw lookupError;
    }
    let existingPullRequests;
    try { existingPullRequests=JSON.parse(existingResult.stdout||"[]"); }
    catch { throw new Error("test_authoring_existing_pr_response_invalid"); }
    if(!Array.isArray(existingPullRequests)||existingPullRequests.length>1) {
      const conflict=new Error("test_authoring_existing_pr_identity_conflict");
      conflict.code="test_authoring_existing_pr_identity_conflict";
      conflict.deferred=true;
      throw conflict;
    }
    if(existingPullRequests.length===1) {
      const existingPr=existingPullRequests[0];
      const head=String(existingPr.headRefOid||"").toLowerCase();
      const expectedUrl="https://github.com/"+REPO+"/pull/"+Number(existingPr.number);
      if(!Number.isSafeInteger(Number(existingPr.number))||Number(existingPr.number)<1||
          existingPr.url!==expectedUrl||existingPr.baseRefName!=="main"||
          existingPr.headRefName!==branch||!/^[a-f0-9]{40}$/.test(head)) {
        const conflict=new Error("test_authoring_existing_pr_identity_conflict");
        conflict.code="test_authoring_existing_pr_identity_conflict";
        conflict.deferred=true;
        throw conflict;
      }
      const existingStatus=existingPr.mergedAt?"completed":existingPr.state==="CLOSED"?"failed":
        existingPr.state==="OPEN"?"awaiting_merge":"";
      if(!existingStatus) {
        const conflict=new Error("test_authoring_existing_pr_state_unknown");
        conflict.code="test_authoring_existing_pr_state_unknown";
        conflict.deferred=true;
        throw conflict;
      }
      updateItem(queue,item,existingStatus,{
        prUrl:existingPr.url,prNumber:Number(existingPr.number),prHeadSha:head,baseSha,
        ...(existingStatus==="completed"?{mergedAt:existingPr.mergedAt,mergedHeadSha:head,finishedAt:existingPr.mergedAt}:{}),
        ...(existingStatus==="failed"?{lastError:"pull_request_closed_without_merge",finishedAt:new Date().toISOString()}:{}),
        recoveredExistingPrAt:new Date().toISOString()
      });
      persistLifecycle();
      return {success:true,recovered:true,missionId:item.missionId,
        ...(existingStatus==="awaiting_merge"?{prUrl:existingPr.url,prNumber:Number(existingPr.number)}:{}),
        status:existingStatus,runId:String(runId).slice(0,40)};
    }
    const remoteBranch=run("git",["ls-remote","--heads","origin","refs/heads/"+branch],{allowFailure:true});
    if(remoteBranch.status!==0) {
      const lookupError=new Error("test_authoring_existing_branch_lookup_unavailable");
      lookupError.code="test_authoring_existing_branch_lookup_unavailable";
      lookupError.deferred=true;
      throw lookupError;
    }
    if(String(remoteBranch.stdout||"").trim()) {
      const remoteLine=String(remoteBranch.stdout).trim().split(/\s+/);
      const advertisedHead=String(remoteLine[0]||"").toLowerCase();
      if(!/^[a-f0-9]{40}$/.test(advertisedHead)||remoteLine[1]!=="refs/heads/"+branch) {
        const orphaned=new Error("test_authoring_orphaned_branch_requires_review");
        orphaned.code="test_authoring_orphaned_branch_requires_review";
        orphaned.deferred=true;
        throw orphaned;
      }
      runDeferred("git",["fetch","--no-tags","origin","refs/heads/"+branch],{timeout:120000,code:"orphan_branch_fetch_deferred"});
      const branchHead=runDeferred("git",["rev-parse","FETCH_HEAD"],{code:"orphan_branch_head_read_deferred"}).stdout.trim().toLowerCase();
      if(branchHead!==advertisedHead) { const changed=new Error("orphan_branch_head_changed_during_fetch"); changed.code=changed.message; changed.deferred=true; throw changed; }
      const parentLine=runDeferred("git",["rev-list","--parents","-n","1",branchHead],{code:"orphan_branch_parent_read_deferred"}).stdout.trim().split(/\s+/);
      const parentShas=parentLine.slice(1);
      const changedPaths=runDeferred("git",["diff-tree","--no-commit-id","--name-only","-r",branchHead],{code:"orphan_branch_paths_read_deferred"}).stdout
        .split("\n").map(x=>x.trim()).filter(Boolean);
      const orphanDiff=runDeferred("git",["diff","--no-ext-diff","--unified=0",baseSha,branchHead,"--",item.targetPath],{code:"orphan_branch_diff_read_deferred"}).stdout;
      const verified=validateOrphanBranchEvidence({baseSha,targetPath:item.targetPath,branchHead,
        parentShas,changedPaths,diff:orphanDiff});
      if(!verified.ok) {
        const orphaned=new Error(verified.code);
        orphaned.code=verified.code;
        orphaned.deferred=true;
        throw orphaned;
      }
      tempRoot=mkdtempSync(join(tmpdir(),"mehran-orphan-recovery-"));
      workspace=join(tempRoot,"repo");
      runDeferred("git",["worktree","add","--detach",workspace,branchHead],{code:"orphan_branch_workspace_prepare_deferred"});
      const dockerArgs=[
        "run","--rm","--network","none","--read-only","--cap-drop","ALL",
        "--security-opt","no-new-privileges","--pids-limit","64","--memory","768m","--cpus","1",
        "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=64m",
        "--mount","type=bind,src="+workspace+",dst=/workspace,readonly",
        "--workdir","/workspace",IMAGE,"sh","-c",
        buildIsolatedTestCommand(item.targetPath)
      ];
      const testResult=run("docker",dockerArgs,{timeout:240000,allowFailure:true});
      const testEvidence=summarizeIntelligenceTestOutput({
        stdout:String(testResult.stdout||""),stderr:String(testResult.stderr||testResult.error?.message||""),
        exitCode:Number.isInteger(testResult.status)?testResult.status:1
      });
      if(!testEvidence.valid||!testEvidence.passed||!testEvidence.summary?.total) {
        const infrastructureFailure=isDockerInfrastructureFailure(testResult);
        const failed=new Error(infrastructureFailure
          ? "orphan_branch_docker_infrastructure_deferred"
          : "orphan_branch_isolated_tests_failed");
        failed.code=failed.message;
        failed.deferred=infrastructureFailure;
        failed.diagnostics=buildIsolatedTestDiagnostics({test:testResult,evidence:testEvidence});
        throw failed;
      }
      assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
      prCreationAttempted=true;
    const pr=run("gh",["pr","create","--repo",REPO,"--base","main","--head",branch,
        "--title","[INTELLIGENCE] Add regression coverage",
        "--body",[
          "## Recovered test-authoring proposal","",
          "- Mission: \`"+item.missionId+"\`","- Immutable base: \`"+baseSha+"\`",
          "- Verified orphan branch head: \`"+verified.headSha+"\`",
          "- Test target: \`"+item.targetPath+"\`","- Patch policy: single-parent, exact-base, additive-only test-file change",
          "- Isolated tests: "+testEvidence.summary.passed+" passed, "+testEvidence.summary.failed+" failed.",
          "- Existing remote branch was verified; it was not overwritten."
        ].join("\n")],{timeout:60000,allowFailure:true});
      if(pr.status!==0) {
        const deferred=new Error("orphan_recovery_pr_creation_deferred");
        deferred.code="orphan_recovery_pr_creation_deferred";
        deferred.deferred=true;
        throw deferred;
      }
      const url=String(pr.stdout||"").trim();
      if(!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/\d+$/.test(url))
        { const deferred=new Error("orphan_recovery_pr_url_invalid"); deferred.code=deferred.message; deferred.deferred=true; throw deferred; }
      assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
      updateItem(queue,item,"awaiting_merge",{
        prUrl:url,prNumber:Number(url.match(/\/(\d+)$/)?.[1]||0),prHeadSha:verified.headSha,baseSha,
        recoveredOrphanBranchAt:new Date().toISOString(),recoveredBranchEvidence:{
          parentSha:baseSha,changedPaths:[item.targetPath],additiveOnly:true,
          isolatedTests:{passed:testEvidence.summary.passed,failed:testEvidence.summary.failed}
        }
      });
      persistLifecycle();
      return {success:true,recovered:true,orphanBranch:true,missionId:item.missionId,
        prUrl:url,prNumber:item.prNumber,prHeadSha:verified.headSha,runId:String(runId).slice(0,40)};
    }
    const root=realpathSync(process.cwd()), source=safeSource(root,item.targetPath);
    const attempt=Number.isSafeInteger(item.attempts)?item.attempts:0;
    const generated=await generateGithubNativeAIProposal({
      baseSha,objective:item.objective,targetPaths:[item.targetPath],attempt,lane:"test_authoring"
    });
    if(!generated.ok) {
      const error=new Error(generated.code);
      error.code=generated.code;
      error.deferred=generated.deferred===true;
      if(generated.diagnostic && typeof generated.diagnostic==="object" && !Array.isArray(generated.diagnostic)) {
        error.diagnostics=generated.diagnostic;
      }
      throw error;
    }
    const proposal=generated.artifact;
    const patchedContent=buildTestContent({baseSha,targetPath:item.targetPath,summary:proposal.summary,diff:proposal.diff,source});
    tempRoot=mkdtempSync(join(tmpdir(),"mehran-test-authoring-"));
    workspace=join(tempRoot,"repo");
    run("git",["worktree","add","--detach",workspace,baseSha]);
    if(safeSource(workspace,item.targetPath)!==source) throw new Error("worktree_source_mismatch");
    writeFileSync(join(workspace,item.targetPath),patchedContent,source===null?{encoding:"utf8",flag:"wx"}:"utf8");
    const dockerArgs=[
      "run","--rm","--network","none","--read-only","--cap-drop","ALL",
      "--security-opt","no-new-privileges","--pids-limit","64","--memory","768m","--cpus","1",
      "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=64m",
      "--mount","type=bind,src="+workspace+",dst=/workspace,readonly",
      "--workdir","/workspace",IMAGE,"sh","-c",
      buildIsolatedTestCommand(item.targetPath)
    ];
    const test=run("docker",dockerArgs,{timeout:240000,allowFailure:true});
    const evidence=summarizeIntelligenceTestOutput({
      stdout:String(test.stdout||""),stderr:String(test.stderr||test.error?.message||""),
      exitCode:Number.isInteger(test.status)?test.status:1
    });
    const testDiagnostics=buildIsolatedTestDiagnostics({test,evidence});
    if(!evidence.valid||!evidence.passed||!evidence.summary?.total) {
      const infrastructureFailure=isDockerInfrastructureFailure(test);
      const failure=new Error(infrastructureFailure
        ? "docker_infrastructure_failure_deferred"
        : "isolated_test_suite_failed");
      failure.code=failure.message;
      failure.deferred=infrastructureFailure;
      failure.diagnostics=testDiagnostics;
      throw failure;
    }

    run("git",["switch","-c",branch],{cwd:workspace});
    run("git",["add","--",item.targetPath],{cwd:workspace});
    run("git",["-c","user.name=github-actions[bot]","-c","user.email=41898282+github-actions[bot]@users.noreply.github.com","commit","-m","INTELLIGENCE: add regression tests"],{cwd:workspace});
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    branchPushAttempted=true;
    run("git",["push","origin","HEAD:refs/heads/"+branch],{cwd:workspace,timeout:120000});
    const prHeadSha=run("git",["rev-parse","HEAD"],{cwd:workspace}).stdout.trim().toLowerCase();
    if(!/^[a-f0-9]{40}$/.test(prHeadSha)) throw new Error("test_authoring_pr_head_sha_invalid");
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    prCreationAttempted=true;
    const pr=run("gh",["pr","create","--repo",REPO,"--base","main","--head",branch,
      "--title","[INTELLIGENCE] Add regression coverage",
      "--body",[
        "## Automated test-authoring proposal","",
        "- Mission: `"+item.missionId+"`","- Immutable base: `"+baseSha+"`",
        "- Test target: `"+item.targetPath+"`","- Patch policy: additive-only test changes",
        "- Isolated Docker validation: "+evidence.summary.passed+" passed, 0 failed",
        "- Worker owns AI quota; no D1 used; Docker network disabled.",
        "- Auto-merge is disabled; independent exact-SHA verification and required checks remain mandatory."
      ].join("\n")],{timeout:60000,allowFailure:true});
    if(pr.status!==0) {
      const deferred=new Error("test_authoring_pr_creation_deferred");
      deferred.code=deferred.message;
      deferred.deferred=true;
      deferred.diagnostics=buildCommandFailureDiagnostics(pr);
      throw deferred;
    }
    const url=String(pr.stdout||"").trim();
    if(!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/\d+$/.test(url)) { const deferred=new Error("test_authoring_pr_url_invalid"); deferred.code=deferred.message; deferred.deferred=true; throw deferred; }
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    updateItem(queue,item,"awaiting_merge",{
      prUrl:url,prNumber:Number(url.match(/\/(\d+)$/)?.[1]||0),prHeadSha,baseSha,
      isolatedTests:{passed:evidence.summary.passed,failed:evidence.summary.failed},
      proposalSha256:generated.artifactSha256,finishedAt:new Date().toISOString()
    });
    persistLifecycle();
    return {success:true,missionId:item.missionId,prUrl:url,prNumber:item.prNumber,isolatedTests:item.isolatedTests,runId:String(runId).slice(0,40)};
  } catch(error) {
    if (claimOnly === true) {
      const rolledBack = rollbackUnpublishedTestAuthoringClaim(queue,item,{runId,leaseToken:item.leaseToken});
      if (rolledBack) {
        try {
          persistLifecycle();
        } catch (rollbackError) {
          throw new Error("test_authoring_claim_checkpoint_rollback_failed:"+
            String(rollbackError?.message||rollbackError).slice(0,160));
        }
      }
      throw error;
    }
    const failureState=classifyTestAuthoringFailure({error,branchPushAttempted,prCreationAttempted,itemStatus:item.status});
    const {deferred,preservePrState}=failureState;
    if(!preservePrState) {
      updateItem(queue,item,deferred?"queued":"failed",{
        attempts:Math.min(10000,(Number.isSafeInteger(item.attempts)?item.attempts:0)+(deferred?1:0)),
        lastError:String(error?.code||error?.message||"test_authoring_failed").slice(0,120),
        ...(error?.diagnostics?{lastDiagnostics:error.diagnostics}:{}),
        ...(deferred?{}:{finishedAt:new Date().toISOString()})
      });
    } else {
      item.lastPersistenceError=String(error?.code||error?.message||"queue_persistence_failed").slice(0,120);
    }
    persistLifecycle();
    return {success:false,deferred,missionId:item.missionId,error:String(error?.code||error?.message||"test_authoring_failed").slice(0,120),...(item.lastDiagnostics?{diagnostics:item.lastDiagnostics}:{})};
  } finally {
    // Cleanup is best-effort: it must never replace the execution/repair result.
    if(workspace) { try { run("git",["worktree","remove","--force",workspace],{allowFailure:true}); } catch {} }
    if(tempRoot) { try { rmSync(tempRoot,{recursive:true,force:true}); } catch {} }
  }
}
if(process.argv[1]?.endsWith("intelligence-test-authoring-executor.mjs")) {
  const baseSha=run("git",["rev-parse","HEAD"]).stdout.trim().toLowerCase();
  const result=await executeNextTestAuthoringMission({baseSha,runId:process.env.GITHUB_RUN_ID||"",
    missionStatePath:"intelligence/self-evolution/missions.json",
    reconcileOnly:process.env.MEHRAN_TEST_AUTHORING_RECONCILE_ONLY==="true",
    claimOnly:process.env.MEHRAN_TEST_AUTHORING_CLAIM_ONLY==="true",
    resumeMissionId:process.env.MEHRAN_TEST_AUTHORING_RESUME_MISSION_ID||"",
    resumeLeaseToken:process.env.MEHRAN_TEST_AUTHORING_RESUME_LEASE_TOKEN||""});
  console.log(JSON.stringify(result,null,2));
}
 /tmp/python-target.log; then target_status=1; fi; " +
      "cat /tmp/python-target.log; printf 'TAP version 13\\n1..1\\n'; " +
      "if [ \\"$target_status\\" -eq 0 ]; then printf 'ok 1 - Python unittest target\\n'; pass=1; fail=0; " +
      "else printf 'not ok 1 - Python unittest target\\n'; pass=0; fail=1; fi; " +
      "printf '# tests 1\\n# suites 0\\n# pass %s\\n# fail %s\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n# duration_ms 0\\n' \\"$pass\\" \\"$fail\\"; " +
      "exit \\"$target_status\\"";
  }
  return "node --test --test-reporter=tap " + JSON.stringify(targetPath) +
    " >/tmp/target-tests.tap; target_status=$?; if [ \"$target_status\" -ne 0 ]; then cat /tmp/target-tests.tap; exit \"$target_status\"; fi; node --test --test-reporter=tap";
}

export function isDockerInfrastructureFailure(result={}) {
  if (result.error || result.status === null || result.status === undefined || result.signal) return true;
  const output = String(result.stderr || result.stdout || "").toLowerCase();
  return /cannot connect to the docker daemon|docker daemon is not running|error during connect|failed to dial|pull access denied|manifest unknown|toomanyrequests|i\/o timeout|context deadline exceeded|temporary failure in name resolution|network is unreachable|connection reset by peer|tls handshake timeout|unexpected eof/.test(output);
}
function readQueue(path) {
  const value=JSON.parse(readFileSync(path,"utf8"));
  if(!value||value.schemaVersion!==1||!Array.isArray(value.missions)||value.missions.length>350||
    (value.history!==undefined&&(!Array.isArray(value.history)||value.history.length>250))) throw new Error("test_authoring_queue_invalid");
  const identityCheck = validateTestAuthoringQueueIdentityUniqueness(value);
  if (!identityCheck.valid) throw new Error(identityCheck.reason);
  compactTestAuthoringQueue(value);
  if(value.missions.length>100) throw new Error("test_authoring_active_queue_full");
  return value;
}
export function persistTestAuthoringQueueAtomically(path, queue) {
  compactTestAuthoringQueue(queue);
  if(queue.missions.length>100) throw new Error("test_authoring_active_queue_full");
  queue.updatedAt = new Date().toISOString();
  const tempDir=mkdtempSync(path+".tmp-");
  const tempFile=join(tempDir,"queue.json");
  try {
    writeFileSync(tempFile,JSON.stringify(queue,null,2)+"\n",{flag:"wx"});
    renameSync(tempFile,path);
  } finally {
    // A cleanup failure after rename must not turn a committed write into a false failure.
    try { rmSync(tempDir,{recursive:true,force:true}); } catch {}
  }
}
function persistQueue(path, queue) {
  return persistTestAuthoringQueueAtomically(path,queue);
}
function additiveOnly(diff) {
  const lines=String(diff||"").split("\n");
  return lines.some(x=>x.startsWith("@@")) && !lines.some(x=>x.startsWith("-")&&!x.startsWith("---"));
}
export function validateOrphanBranchEvidence({baseSha,targetPath,branchHead,parentShas,changedPaths,diff}={}) {
  if(!/^[a-f0-9]{40}$/.test(String(baseSha||"")) ||
      !/^[a-f0-9]{40}$/.test(String(branchHead||"").toLowerCase()) ||
      !isAllowedTestAuthoringTarget(targetPath) ||
      !Array.isArray(parentShas) || parentShas.length!==1 ||
      String(parentShas[0]).toLowerCase()!==baseSha ||
      !Array.isArray(changedPaths) || changedPaths.length!==1 || changedPaths[0]!==targetPath ||
      !additiveOnly(diff)) return {ok:false,code:"orphan_branch_evidence_rejected"};
  return {ok:true,headSha:String(branchHead).toLowerCase(),baseSha,targetPath};
}
function safeSource(root,path) {
  if(!isAllowedTestAuthoringTarget(path)) throw new Error("test_authoring_target_rejected");
  const base=realpathSync(root), file=join(root,path), parent=realpathSync(join(root,path.split("/").slice(0,-1).join("/")));
  if(!parent.startsWith(base+sep)) throw new Error("test_target_parent_outside_worktree");
  if(!existsSync(file)) return null;
  const real=realpathSync(file), stat=lstatSync(file);
  if(!real.startsWith(base+sep)||!stat.isFile()||stat.isSymbolicLink()) throw new Error("test_target_not_regular_file");
  const source=readFileSync(real,"utf8");
  if(Buffer.byteLength(source)>128*1024) throw new Error("test_target_too_large");
  return source;
}
const DIAGNOSTIC_TEXT_LIMIT = 700;
function redactDiagnosticText(value) {
  return String(value || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/\b(token|secret|password|authorization|api[_-]?key)(\s*[:=]\s*|\s+)[^\s,;]+/gi, "$1$2[REDACTED]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim();
}
function diagnosticExcerpt(value) {
  const text = redactDiagnosticText(value);
  if (text.length <= DIAGNOSTIC_TEXT_LIMIT * 2) return text;
  return text.slice(0, DIAGNOSTIC_TEXT_LIMIT) + " …[middle omitted]… " + text.slice(-DIAGNOSTIC_TEXT_LIMIT);
}
function diagnosticTail(value) {
  return redactDiagnosticText(value).slice(-DIAGNOSTIC_TEXT_LIMIT);
}
function diagnosticHead(value) {
  return redactDiagnosticText(value).slice(0, DIAGNOSTIC_TEXT_LIMIT);
}
export function buildIsolatedTestDiagnostics({test={},evidence={}}={}) {
  const spawnError=test.error ? {
    code:diagnosticTail(test.error.code || ""),
    syscall:diagnosticTail(test.error.syscall || ""),
    message:diagnosticTail(test.error.message || "")
  } : null;
  return {
    exitCode:Number.isInteger(test.status)?test.status:null,
    signal:diagnosticTail(test.signal || "") || null,
    spawnError,
    evidence:{
      valid:evidence.valid===true,
      passed:evidence.passed===true,
      summary:evidence.summary||null,
      failureClass:diagnosticTail(evidence.failureClass || evidence.code || (spawnError?"docker_spawn_error":"unknown")),
      failedTests:Array.isArray(evidence.failedTests)?evidence.failedTests.slice(0,8).map(x=>diagnosticTail(x)).filter(Boolean):[]
    },
    stdoutHead:diagnosticHead(test.stdout),
    stdoutTail:diagnosticTail(test.stdout),
    stderrHead:diagnosticHead(test.stderr),
    stderrTail:diagnosticTail(test.stderr),
    stdoutExcerpt:diagnosticExcerpt(test.stdout),
    stderrExcerpt:diagnosticExcerpt(test.stderr)
  };
}
export function buildCommandFailureDiagnostics(result={}) {
  return {
    exitCode:Number.isInteger(result.status)?result.status:null,
    signal:diagnosticTail(result.signal||"")||null,
    spawnError:result.error?{
      code:diagnosticTail(result.error.code||""),
      syscall:diagnosticTail(result.error.syscall||""),
      message:diagnosticTail(result.error.message||"")
    }:null,
    stdoutExcerpt:diagnosticExcerpt(result.stdout||""),
    stderrExcerpt:diagnosticExcerpt(result.stderr||"")
  };
}
export function normalizeDuplicateStaticImports(source) {
  const lines = String(source ?? "").split("\n");
  const seenByModule = new Map();
  const output = [];
  for (const line of lines) {
    const match = /^(\s*)import\s+(.+?)\s+from\s+([\"'])([^\"']+)\3\s*;?\s*$/.exec(line);
    if (!match) { output.push(line); continue; }
    const [, indent, clause, quote, moduleName] = match;
    const seen = seenByModule.get(moduleName) || new Set();
    seenByModule.set(moduleName, seen);
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < clause.length; i++) {
      if (clause[i] === "{") depth++;
      else if (clause[i] === "}") depth--;
      else if (clause[i] === "," && depth === 0) {
        parts.push(clause.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(clause.slice(start).trim());
    const kept = [];
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("{") && part.endsWith("}")) {
        const names = part.slice(1, -1).split(",").map(value => value.trim()).filter(Boolean);
        const unique = names.filter(name => {
          const pieces = name.split(/\s+as\s+/);
          const local = (pieces[1] || pieces[0]).trim();
          if (seen.has(local)) return false;
          seen.add(local);
          return true;
        });
        if (unique.length) kept.push("{ " + unique.join(", ") + " }");
        continue;
      }
      const namespace = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
      const local = namespace ? namespace[1] : /^([A-Za-z_$][\w$]*)$/.exec(part)?.[1];
      if (!local || seen.has(local)) continue;
      seen.add(local);
      kept.push(part);
    }
    if (kept.length) output.push(indent + "import " + kept.join(", ") + " from " + quote + moduleName + quote + ";");
  }
  return output.join("\n");
}

export function buildTestContent({baseSha,targetPath,summary,diff,source}) {
  if(!isAllowedTestAuthoringTarget(targetPath)) throw new Error("test_authoring_target_rejected");
  if(source!==null) {
    if(!additiveOnly(diff)) throw new Error("test_authoring_patch_must_be_additive");
    const result=applyValidatedPatchInMemory({baseSha,expectedBaseSha:baseSha,source,targetPath,summary,diff});
    if(!result.ok||typeof result.content!=="string") throw new Error("validated_test_patch_rejected:"+String(result.code||"unknown"));
    return result.content;
  }
  const checked=validateNewTestFileDiff({baseSha,targetPath,summary,diff});
  if(!checked.ok) throw new Error("new_test_patch_invalid:"+checked.code);
  return normalizeDuplicateStaticImports(checked.content);
}
export function classifyTestAuthoringFailure({error,prCreationAttempted=false,branchPushAttempted=false,itemStatus=""}={}) {
  const preservePrState=itemStatus==="awaiting_merge" || itemStatus==="completed";
  // A failed push response is ambiguous: the remote may have accepted the commit
  // before the connection failed. Keep the mission recoverable so the next run
  // can inspect the exact remote branch instead of terminally failing it.
  const deferred=error?.deferred===true || prCreationAttempted===true ||
    branchPushAttempted===true || itemStatus==="awaiting_merge";
  return {deferred,preservePrState,nextStatus:preservePrState?itemStatus:deferred?"queued":"failed"};
}
export function rollbackUnpublishedTestAuthoringClaim(queue,item,{runId="",leaseToken="",now=Date.now()}={}) {
  if (!queue || !Array.isArray(queue.missions) || !item ||
      !queue.missions.includes(item) || item.status !== "leased" ||
      typeof leaseToken !== "string" || leaseToken.length < 20 ||
      item.leaseToken !== leaseToken ||
      item.leaseRunId !== String(runId || "local").slice(0,80)) return false;
  updateItem(queue,item,"queued",{
    claimCheckpointRollbackAt:new Date(now).toISOString(),
    lastError:"claim_checkpoint_persistence_failed"
  });
  return true;
}
function updateItem(queue,item,status,extra={}) {
  item.status=status;
  item.updatedAt=new Date().toISOString();
  if (status !== "leased") {
    item.leaseToken = null;
    item.leaseRunId = null;
    item.leaseStartedAt = null;
    item.leaseExpiresAt = null;
  }
  Object.assign(item,extra);
  queue.updatedAt=item.updatedAt;
}
export function reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha}={}) {
  if (typeof queuePath !== "string" || !queuePath ||
      typeof missionStatePath !== "string" || !missionStatePath ||
      !queue || !Array.isArray(queue.missions)) {
    throw new Error("test_authoring_lifecycle_persistence_input_invalid");
  }
  const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
  if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
    throw new Error("self_evolution_mission_state_invalid");
  }
  const reconciliation = reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), currentBaseSha);
  const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
  if (!consistency.valid) throw new Error(consistency.reason);
  persistTestAuthoringQueueAtomically(queuePath, queue);
  persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
  return {reconciliation, consistency};
}
export function reconcileAwaitingMergeMissions(queue, { getPullRequest } = {}) {
  if (!queue || !Array.isArray(queue.missions) || typeof getPullRequest !== "function") {
    throw new Error("test_authoring_reconciliation_input_invalid");
  }
  const reconciled = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "awaiting_merge") continue;
    const number = Number(item.prNumber);
    let expectedHead = String(item.prHeadSha || "").toLowerCase();
    const expectedUrl = "https://github.com/" + REPO + "/pull/" + number;
    const expectedBranch = "intelligence/github-native-" +
      String(item.missionId || "").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    if (!Number.isSafeInteger(number) || number < 1 || item.prUrl !== expectedUrl ||
        !/^evolution-[a-f0-9]{16}$/.test(String(item.missionId || "")) ||
        (expectedHead && !/^[a-f0-9]{40}$/.test(expectedHead))) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "pr_identity_evidence_incomplete";
      continue;
    }
    let pr;
    try { pr = getPullRequest(number); }
    catch (error) {
      item.lastReconcileError = String(error?.message || "pr_lookup_failed").slice(0, 160);
      continue;
    }
    const observedHead = String(pr?.headRefOid || "").toLowerCase();
    if (!pr || pr.url !== expectedUrl || pr.baseRefName !== "main" ||
        pr.headRefName !== expectedBranch || !/^[a-f0-9]{40}$/.test(observedHead) ||
        (expectedHead && observedHead !== expectedHead)) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "pr_identity_or_head_sha_mismatch";
      continue;
    }
    if (!expectedHead) {
      expectedHead = observedHead;
      item.prHeadSha = observedHead;
      item.prHeadShaBackfilledAt = new Date().toISOString();
    }
    if (pr.mergedAt) {
      updateItem(queue, item, "completed", {
        mergedAt: pr.mergedAt, mergedHeadSha: expectedHead,
        reconciliationRequired: false, lastReconcileError: null,
        finishedAt: pr.mergedAt
      });
      reconciled.push({ missionId: item.missionId, status: "completed" });
    } else if (pr.state === "CLOSED") {
      updateItem(queue, item, "failed", {
        lastError: "pull_request_closed_without_merge",
        reconciliationRequired: false, lastReconcileError: null,
        finishedAt: new Date().toISOString()
      });
      reconciled.push({ missionId: item.missionId, status: "failed" });
    }
  }
  return reconciled;
}
export function reconcileQueuedPullRequestMissions(queue, { getPullRequestsByHead } = {}) {
  if (!queue || !Array.isArray(queue.missions) || typeof getPullRequestsByHead !== "function") {
    throw new Error("test_authoring_queued_pr_reconciliation_input_invalid");
  }
  const reconciled = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "queued") continue;
    if (!/^evolution-[a-f0-9]{16}$/.test(String(item.missionId || ""))) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_mission_identity_invalid";
      continue;
    }
    const branch = "intelligence/github-native-" + item.missionId.toLowerCase();
    let prs;
    try { prs = getPullRequestsByHead(branch); }
    catch (error) {
      item.lastReconcileError = String(error?.message || "queued_pr_lookup_failed").slice(0, 160);
      continue;
    }
    if (!Array.isArray(prs) || prs.length > 1) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_identity_conflict";
      continue;
    }
    if (prs.length === 0) continue;
    const pr = prs[0];
    const number = Number(pr?.number);
    const url = "https://github.com/" + REPO + "/pull/" + number;
    const head = String(pr?.headRefOid || "").toLowerCase();
    if (!Number.isSafeInteger(number) || number < 1 || pr.url !== url ||
        pr.baseRefName !== "main" || pr.headRefName !== branch ||
        !/^[a-f0-9]{40}$/.test(head)) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_identity_or_head_invalid";
      continue;
    }
    const status = pr.mergedAt ? "completed" : pr.state === "CLOSED" ? "failed" :
      pr.state === "OPEN" ? "awaiting_merge" : "";
    if (!status) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "queued_pr_state_unknown";
      continue;
    }
    updateItem(queue, item, status, {
      prUrl: url, prNumber: number, prHeadSha: head,
      recoveredExistingPrAt: new Date().toISOString(),
      reconciliationRequired: false, lastReconcileError: null,
      ...(status === "completed" ? { mergedAt: pr.mergedAt, mergedHeadSha: head, finishedAt: pr.mergedAt } : {}),
      ...(status === "failed" ? { lastError: "pull_request_closed_without_merge", finishedAt: new Date().toISOString() } : {})
    });
    reconciled.push({ missionId: item.missionId, status });
  }
  return reconciled;
}
export function assertActiveTestAuthoringLease(item, {runId="",baseSha,leaseToken,now=Date.now()}={}) {
  const startedAt = Date.parse(item?.leaseStartedAt || "");
  const expiresAt = Date.parse(item?.leaseExpiresAt || "");
  if (!item || item.status !== "leased" || typeof leaseToken !== "string" ||
      leaseToken.length < 20 || item.leaseToken !== leaseToken ||
      item.leaseRunId !== String(runId || "local").slice(0,80) ||
      item.baseSha !== baseSha || !Number.isFinite(startedAt) || !Number.isFinite(expiresAt) ||
      expiresAt <= startedAt || expiresAt <= now) {
    throw new Error("test_authoring_lease_fence_rejected");
  }
  return {missionId:item.missionId,leaseRunId:item.leaseRunId,expiresAt};
}
export function recoverExpiredTestAuthoringLeases(queue, { now = Date.now() } = {}) {
  if (!queue || !Array.isArray(queue.missions) || !Number.isFinite(now)) {
    throw new Error("test_authoring_lease_recovery_input_invalid");
  }
  const recoveredMissionIds = [];
  const activeMissionIds = [];
  const invalidLeaseMissionIds = [];
  for (const item of queue.missions) {
    if (!item || item.status !== "leased") continue;
    const startedAt = Date.parse(item.leaseStartedAt || "");
    const expiresAt = Date.parse(item.leaseExpiresAt || "");
    const validLeaseEvidence = typeof item.leaseToken === "string" && item.leaseToken.length >= 20 &&
      typeof item.leaseRunId === "string" && item.leaseRunId.length > 0 &&
      Number.isFinite(startedAt) && Number.isFinite(expiresAt) && expiresAt > startedAt &&
      /^[a-f0-9]{40}$/.test(String(item.baseSha || ""));
    if (!validLeaseEvidence) {
      item.reconciliationRequired = true;
      item.lastReconcileError = "lease_evidence_invalid";
      invalidLeaseMissionIds.push(item.missionId);
      continue;
    }
    if (expiresAt > now) {
      activeMissionIds.push(item.missionId);
      continue;
    }
    updateItem(queue, item, "queued", {
      recoveredLeaseAt: new Date(now).toISOString(),
      previousLeaseRunId: String(item.leaseRunId || "").slice(0, 80),
      leaseToken: null,
      leaseRunId: null,
      leaseExpiresAt: null,
      reconciliationRequired: false,
      lastReconcileError: null
    });
    recoveredMissionIds.push(item.missionId);
  }
  return { recoveredMissionIds, activeMissionIds, invalidLeaseMissionIds };
}
export function selectNextTestAuthoringMission(queue, baseSha, options = {}) {
  if (!queue || !Array.isArray(queue.missions) || !/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    throw new Error("test_authoring_selection_input_invalid");
  }
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const leaseRecovery = recoverExpiredTestAuthoringLeases(queue, { now });
  const staleMissionIds = [];
  for (const mission of queue.missions) {
    if (mission?.status !== "queued" || mission.baseSha === baseSha) continue;
    mission.status = "failed";
    mission.lastError = "stale_mission_base_sha";
    mission.updatedAt = new Date(now).toISOString();
    mission.finishedAt = mission.updatedAt;
    staleMissionIds.push(mission.missionId);
  }
  // A valid live lease serializes execution. A quarantined invalid lease cannot
  // pass the lease fence, so it must not block unrelated queued missions.
  const item = leaseRecovery.activeMissionIds.length
    ? null
    : queue.missions.find(mission => mission && mission.status === "queued" && mission.baseSha === baseSha) || null;
  if (staleMissionIds.length || leaseRecovery.recoveredMissionIds.length) queue.updatedAt = new Date(now).toISOString();
  return { item, staleMissionIds, leaseRecovery };
}
export async function executeNextTestAuthoringMission({queuePath="intelligence/github-native/test-authoring/queue.json",missionStatePath="",baseSha,runId="",reconcileOnly=false,claimOnly=false,resumeMissionId="",resumeLeaseToken=""}={}) {
  const queue=readQueue(queuePath);
  // Expired leases must become queued before PR reconciliation, otherwise a PR
  // created just before a runner crash can be missed and recreated on retry.
  const expiredLeaseRecovery = recoverExpiredTestAuthoringLeases(queue);
  const persistLifecycle = () => missionStatePath
    ? reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha:baseSha})
    : persistQueue(queuePath,queue);
  if (missionStatePath) {
    const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
    if (!missionState || missionState.schemaVersion !== 1 || !Array.isArray(missionState.missions)) {
      throw new Error("self_evolution_mission_state_invalid");
    }
    reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), baseSha);
    const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
    if (!consistency.valid) throw new Error(consistency.reason);
    // Persist queue first; if either write fails, fail closed before any mission can be claimed.
    persistTestAuthoringQueueAtomically(queuePath, queue);
    persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
  }
  const reconciledQueued = reconcileQueuedPullRequestMissions(queue, {
    getPullRequestsByHead: head => {
      const result = run("gh", ["pr", "list", "--repo", REPO, "--head", head, "--state", "all", "--json",
        "number,url,state,mergedAt,baseRefName,headRefName,headRefOid"], { allowFailure: true });
      if (result.status !== 0) throw new Error("queued_pr_lookup_unavailable");
      return JSON.parse(result.stdout || "[]");
    }
  });
  const reconciled = reconcileAwaitingMergeMissions(queue, {
    getPullRequest: number => {
      const result = run("gh", ["pr", "view", String(number), "--repo", REPO, "--json",
        "url,state,mergedAt,baseRefName,headRefName,headRefOid"], { allowFailure: true });
      if (result.status !== 0) throw new Error("pr_lookup_unavailable");
      return JSON.parse(result.stdout || "{}");
    }
  });
  if (reconcileOnly === true) {
    if (missionStatePath) {
      reconcileAndPersistMissionLifecycle({queuePath,missionStatePath,queue,currentBaseSha:baseSha});
    } else {
      persistLifecycle();
    }
    return {success:true,skipped:true,reason:"pr_lifecycle_reconciliation_only",reconciled:[...reconciledQueued,...reconciled],expiredLeaseRecovery};
  }
  let item, staleMissionIds=[], leaseRecovery={activeMissionIds:[],invalidLeaseMissionIds:[],recoveredMissionIds:[]};
  if (resumeMissionId || resumeLeaseToken) {
    if (!/^evolution-[a-f0-9]{16}$/.test(String(resumeMissionId)) ||
        typeof resumeLeaseToken !== "string" || resumeLeaseToken.length < 20) {
      throw new Error("test_authoring_resume_lease_identity_invalid");
    }
    item = queue.missions.find(candidate => candidate?.missionId === resumeMissionId && candidate.status === "leased") || null;
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
  } else {
    if (claimOnly !== true) throw new Error("test_authoring_claim_checkpoint_required");
    ({item,staleMissionIds,leaseRecovery}=selectNextTestAuthoringMission(queue,baseSha));
  }
  if(!item) {
    persistLifecycle();
    const reason = leaseRecovery.invalidLeaseMissionIds.length ? "invalid_executor_lease_requires_review" :
      leaseRecovery.activeMissionIds.length ? "executor_lease_still_active" :
      staleMissionIds.length ? "stale_queued_missions_rejected" : "no_queued_test_authoring_mission";
    return {success:true,skipped:true,reason,staleMissionIds,leaseRecovery};
  }
  const startedAt=new Date().toISOString();
  let workspace="",tempRoot="",branchPushAttempted=false,prCreationAttempted=false;
  try {
    if (claimOnly === true) {
      const leaseNow = Date.now();
      const leaseToken = randomUUID();
      updateItem(queue,item,"leased",{
        leaseToken,
        leaseRunId:String(runId || "local").slice(0,80),
        leaseStartedAt:new Date(leaseNow).toISOString(),
        leaseExpiresAt:new Date(leaseNow + 35 * 60 * 1000).toISOString()
      });
      if (missionStatePath) {
        const missionState = JSON.parse(readFileSync(missionStatePath, "utf8"));
        reconcileTestAuthoringMissionStatuses(missionState, queue, new Date().toISOString(), baseSha);
        const consistency = validateTestAuthoringCrossStoreState(missionState, queue);
        if (!consistency.valid) throw new Error(consistency.reason);
        persistTestAuthoringQueueAtomically(queuePath, queue);
        persistSelfEvolutionMissionStateAtomically(missionStatePath, missionState);
      } else {
        persistLifecycle();
      }
      return {success:true,claimed:true,checkpointRequired:true,missionId:item.missionId,
        leaseToken,leaseRunId:item.leaseRunId,leaseExpiresAt:item.leaseExpiresAt,baseSha:item.baseSha};
    }
    if(!/^[a-f0-9]{40}$/.test(String(baseSha||""))||item.baseSha!==baseSha) throw new Error("stale_mission_base_sha");
    if(typeof item.missionId!=="string"||!/^evolution-[a-f0-9]{16}$/.test(item.missionId)) throw new Error("mission_id_invalid");
    if(!isAllowedTestAuthoringTarget(item.targetPath)) throw new Error("test_authoring_target_rejected");
    if(typeof item.objective!=="string"||item.objective.trim().length<12) throw new Error("mission_objective_invalid");
    const slug=item.missionId.toLowerCase().replace(/[^a-z0-9-]/g,"-").slice(0,48);
    const branch="intelligence/github-native-"+slug;
    const existingResult=run("gh",["pr","list","--repo",REPO,"--head",branch,"--state","all","--json",
      "number,url,state,mergedAt,baseRefName,headRefName,headRefOid"],{allowFailure:true});
    if(existingResult.status!==0) {
      const lookupError=new Error("test_authoring_existing_pr_lookup_unavailable");
      lookupError.code="test_authoring_existing_pr_lookup_unavailable";
      lookupError.deferred=true;
      throw lookupError;
    }
    let existingPullRequests;
    try { existingPullRequests=JSON.parse(existingResult.stdout||"[]"); }
    catch { throw new Error("test_authoring_existing_pr_response_invalid"); }
    if(!Array.isArray(existingPullRequests)||existingPullRequests.length>1) {
      const conflict=new Error("test_authoring_existing_pr_identity_conflict");
      conflict.code="test_authoring_existing_pr_identity_conflict";
      conflict.deferred=true;
      throw conflict;
    }
    if(existingPullRequests.length===1) {
      const existingPr=existingPullRequests[0];
      const head=String(existingPr.headRefOid||"").toLowerCase();
      const expectedUrl="https://github.com/"+REPO+"/pull/"+Number(existingPr.number);
      if(!Number.isSafeInteger(Number(existingPr.number))||Number(existingPr.number)<1||
          existingPr.url!==expectedUrl||existingPr.baseRefName!=="main"||
          existingPr.headRefName!==branch||!/^[a-f0-9]{40}$/.test(head)) {
        const conflict=new Error("test_authoring_existing_pr_identity_conflict");
        conflict.code="test_authoring_existing_pr_identity_conflict";
        conflict.deferred=true;
        throw conflict;
      }
      const existingStatus=existingPr.mergedAt?"completed":existingPr.state==="CLOSED"?"failed":
        existingPr.state==="OPEN"?"awaiting_merge":"";
      if(!existingStatus) {
        const conflict=new Error("test_authoring_existing_pr_state_unknown");
        conflict.code="test_authoring_existing_pr_state_unknown";
        conflict.deferred=true;
        throw conflict;
      }
      updateItem(queue,item,existingStatus,{
        prUrl:existingPr.url,prNumber:Number(existingPr.number),prHeadSha:head,baseSha,
        ...(existingStatus==="completed"?{mergedAt:existingPr.mergedAt,mergedHeadSha:head,finishedAt:existingPr.mergedAt}:{}),
        ...(existingStatus==="failed"?{lastError:"pull_request_closed_without_merge",finishedAt:new Date().toISOString()}:{}),
        recoveredExistingPrAt:new Date().toISOString()
      });
      persistLifecycle();
      return {success:true,recovered:true,missionId:item.missionId,
        ...(existingStatus==="awaiting_merge"?{prUrl:existingPr.url,prNumber:Number(existingPr.number)}:{}),
        status:existingStatus,runId:String(runId).slice(0,40)};
    }
    const remoteBranch=run("git",["ls-remote","--heads","origin","refs/heads/"+branch],{allowFailure:true});
    if(remoteBranch.status!==0) {
      const lookupError=new Error("test_authoring_existing_branch_lookup_unavailable");
      lookupError.code="test_authoring_existing_branch_lookup_unavailable";
      lookupError.deferred=true;
      throw lookupError;
    }
    if(String(remoteBranch.stdout||"").trim()) {
      const remoteLine=String(remoteBranch.stdout).trim().split(/\s+/);
      const advertisedHead=String(remoteLine[0]||"").toLowerCase();
      if(!/^[a-f0-9]{40}$/.test(advertisedHead)||remoteLine[1]!=="refs/heads/"+branch) {
        const orphaned=new Error("test_authoring_orphaned_branch_requires_review");
        orphaned.code="test_authoring_orphaned_branch_requires_review";
        orphaned.deferred=true;
        throw orphaned;
      }
      runDeferred("git",["fetch","--no-tags","origin","refs/heads/"+branch],{timeout:120000,code:"orphan_branch_fetch_deferred"});
      const branchHead=runDeferred("git",["rev-parse","FETCH_HEAD"],{code:"orphan_branch_head_read_deferred"}).stdout.trim().toLowerCase();
      if(branchHead!==advertisedHead) { const changed=new Error("orphan_branch_head_changed_during_fetch"); changed.code=changed.message; changed.deferred=true; throw changed; }
      const parentLine=runDeferred("git",["rev-list","--parents","-n","1",branchHead],{code:"orphan_branch_parent_read_deferred"}).stdout.trim().split(/\s+/);
      const parentShas=parentLine.slice(1);
      const changedPaths=runDeferred("git",["diff-tree","--no-commit-id","--name-only","-r",branchHead],{code:"orphan_branch_paths_read_deferred"}).stdout
        .split("\n").map(x=>x.trim()).filter(Boolean);
      const orphanDiff=runDeferred("git",["diff","--no-ext-diff","--unified=0",baseSha,branchHead,"--",item.targetPath],{code:"orphan_branch_diff_read_deferred"}).stdout;
      const verified=validateOrphanBranchEvidence({baseSha,targetPath:item.targetPath,branchHead,
        parentShas,changedPaths,diff:orphanDiff});
      if(!verified.ok) {
        const orphaned=new Error(verified.code);
        orphaned.code=verified.code;
        orphaned.deferred=true;
        throw orphaned;
      }
      tempRoot=mkdtempSync(join(tmpdir(),"mehran-orphan-recovery-"));
      workspace=join(tempRoot,"repo");
      runDeferred("git",["worktree","add","--detach",workspace,branchHead],{code:"orphan_branch_workspace_prepare_deferred"});
      const dockerArgs=[
        "run","--rm","--network","none","--read-only","--cap-drop","ALL",
        "--security-opt","no-new-privileges","--pids-limit","64","--memory","768m","--cpus","1",
        "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=64m",
        "--mount","type=bind,src="+workspace+",dst=/workspace,readonly",
        "--workdir","/workspace",IMAGE,"sh","-c",
        buildIsolatedTestCommand(item.targetPath)
      ];
      const testResult=run("docker",dockerArgs,{timeout:240000,allowFailure:true});
      const testEvidence=summarizeIntelligenceTestOutput({
        stdout:String(testResult.stdout||""),stderr:String(testResult.stderr||testResult.error?.message||""),
        exitCode:Number.isInteger(testResult.status)?testResult.status:1
      });
      if(!testEvidence.valid||!testEvidence.passed||!testEvidence.summary?.total) {
        const infrastructureFailure=isDockerInfrastructureFailure(testResult);
        const failed=new Error(infrastructureFailure
          ? "orphan_branch_docker_infrastructure_deferred"
          : "orphan_branch_isolated_tests_failed");
        failed.code=failed.message;
        failed.deferred=infrastructureFailure;
        failed.diagnostics=buildIsolatedTestDiagnostics({test:testResult,evidence:testEvidence});
        throw failed;
      }
      assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
      prCreationAttempted=true;
    const pr=run("gh",["pr","create","--repo",REPO,"--base","main","--head",branch,
        "--title","[INTELLIGENCE] Add regression coverage",
        "--body",[
          "## Recovered test-authoring proposal","",
          "- Mission: \`"+item.missionId+"\`","- Immutable base: \`"+baseSha+"\`",
          "- Verified orphan branch head: \`"+verified.headSha+"\`",
          "- Test target: \`"+item.targetPath+"\`","- Patch policy: single-parent, exact-base, additive-only test-file change",
          "- Isolated tests: "+testEvidence.summary.passed+" passed, "+testEvidence.summary.failed+" failed.",
          "- Existing remote branch was verified; it was not overwritten."
        ].join("\n")],{timeout:60000,allowFailure:true});
      if(pr.status!==0) {
        const deferred=new Error("orphan_recovery_pr_creation_deferred");
        deferred.code="orphan_recovery_pr_creation_deferred";
        deferred.deferred=true;
        throw deferred;
      }
      const url=String(pr.stdout||"").trim();
      if(!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/\d+$/.test(url))
        { const deferred=new Error("orphan_recovery_pr_url_invalid"); deferred.code=deferred.message; deferred.deferred=true; throw deferred; }
      assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
      updateItem(queue,item,"awaiting_merge",{
        prUrl:url,prNumber:Number(url.match(/\/(\d+)$/)?.[1]||0),prHeadSha:verified.headSha,baseSha,
        recoveredOrphanBranchAt:new Date().toISOString(),recoveredBranchEvidence:{
          parentSha:baseSha,changedPaths:[item.targetPath],additiveOnly:true,
          isolatedTests:{passed:testEvidence.summary.passed,failed:testEvidence.summary.failed}
        }
      });
      persistLifecycle();
      return {success:true,recovered:true,orphanBranch:true,missionId:item.missionId,
        prUrl:url,prNumber:item.prNumber,prHeadSha:verified.headSha,runId:String(runId).slice(0,40)};
    }
    const root=realpathSync(process.cwd()), source=safeSource(root,item.targetPath);
    const attempt=Number.isSafeInteger(item.attempts)?item.attempts:0;
    const generated=await generateGithubNativeAIProposal({
      baseSha,objective:item.objective,targetPaths:[item.targetPath],attempt,lane:"test_authoring"
    });
    if(!generated.ok) {
      const error=new Error(generated.code);
      error.code=generated.code;
      error.deferred=generated.deferred===true;
      if(generated.diagnostic && typeof generated.diagnostic==="object" && !Array.isArray(generated.diagnostic)) {
        error.diagnostics=generated.diagnostic;
      }
      throw error;
    }
    const proposal=generated.artifact;
    const patchedContent=buildTestContent({baseSha,targetPath:item.targetPath,summary:proposal.summary,diff:proposal.diff,source});
    tempRoot=mkdtempSync(join(tmpdir(),"mehran-test-authoring-"));
    workspace=join(tempRoot,"repo");
    run("git",["worktree","add","--detach",workspace,baseSha]);
    if(safeSource(workspace,item.targetPath)!==source) throw new Error("worktree_source_mismatch");
    writeFileSync(join(workspace,item.targetPath),patchedContent,source===null?{encoding:"utf8",flag:"wx"}:"utf8");
    const dockerArgs=[
      "run","--rm","--network","none","--read-only","--cap-drop","ALL",
      "--security-opt","no-new-privileges","--pids-limit","64","--memory","768m","--cpus","1",
      "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=64m",
      "--mount","type=bind,src="+workspace+",dst=/workspace,readonly",
      "--workdir","/workspace",IMAGE,"sh","-c",
      buildIsolatedTestCommand(item.targetPath)
    ];
    const test=run("docker",dockerArgs,{timeout:240000,allowFailure:true});
    const evidence=summarizeIntelligenceTestOutput({
      stdout:String(test.stdout||""),stderr:String(test.stderr||test.error?.message||""),
      exitCode:Number.isInteger(test.status)?test.status:1
    });
    const testDiagnostics=buildIsolatedTestDiagnostics({test,evidence});
    if(!evidence.valid||!evidence.passed||!evidence.summary?.total) {
      const infrastructureFailure=isDockerInfrastructureFailure(test);
      const failure=new Error(infrastructureFailure
        ? "docker_infrastructure_failure_deferred"
        : "isolated_test_suite_failed");
      failure.code=failure.message;
      failure.deferred=infrastructureFailure;
      failure.diagnostics=testDiagnostics;
      throw failure;
    }

    run("git",["switch","-c",branch],{cwd:workspace});
    run("git",["add","--",item.targetPath],{cwd:workspace});
    run("git",["-c","user.name=github-actions[bot]","-c","user.email=41898282+github-actions[bot]@users.noreply.github.com","commit","-m","INTELLIGENCE: add regression tests"],{cwd:workspace});
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    branchPushAttempted=true;
    run("git",["push","origin","HEAD:refs/heads/"+branch],{cwd:workspace,timeout:120000});
    const prHeadSha=run("git",["rev-parse","HEAD"],{cwd:workspace}).stdout.trim().toLowerCase();
    if(!/^[a-f0-9]{40}$/.test(prHeadSha)) throw new Error("test_authoring_pr_head_sha_invalid");
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    prCreationAttempted=true;
    const pr=run("gh",["pr","create","--repo",REPO,"--base","main","--head",branch,
      "--title","[INTELLIGENCE] Add regression coverage",
      "--body",[
        "## Automated test-authoring proposal","",
        "- Mission: `"+item.missionId+"`","- Immutable base: `"+baseSha+"`",
        "- Test target: `"+item.targetPath+"`","- Patch policy: additive-only test changes",
        "- Isolated Docker validation: "+evidence.summary.passed+" passed, 0 failed",
        "- Worker owns AI quota; no D1 used; Docker network disabled.",
        "- Auto-merge is disabled; independent exact-SHA verification and required checks remain mandatory."
      ].join("\n")],{timeout:60000,allowFailure:true});
    if(pr.status!==0) {
      const deferred=new Error("test_authoring_pr_creation_deferred");
      deferred.code=deferred.message;
      deferred.deferred=true;
      deferred.diagnostics=buildCommandFailureDiagnostics(pr);
      throw deferred;
    }
    const url=String(pr.stdout||"").trim();
    if(!/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/\d+$/.test(url)) { const deferred=new Error("test_authoring_pr_url_invalid"); deferred.code=deferred.message; deferred.deferred=true; throw deferred; }
    assertActiveTestAuthoringLease(item,{runId,baseSha,leaseToken:resumeLeaseToken});
    updateItem(queue,item,"awaiting_merge",{
      prUrl:url,prNumber:Number(url.match(/\/(\d+)$/)?.[1]||0),prHeadSha,baseSha,
      isolatedTests:{passed:evidence.summary.passed,failed:evidence.summary.failed},
      proposalSha256:generated.artifactSha256,finishedAt:new Date().toISOString()
    });
    persistLifecycle();
    return {success:true,missionId:item.missionId,prUrl:url,prNumber:item.prNumber,isolatedTests:item.isolatedTests,runId:String(runId).slice(0,40)};
  } catch(error) {
    if (claimOnly === true) {
      const rolledBack = rollbackUnpublishedTestAuthoringClaim(queue,item,{runId,leaseToken:item.leaseToken});
      if (rolledBack) {
        try {
          persistLifecycle();
        } catch (rollbackError) {
          throw new Error("test_authoring_claim_checkpoint_rollback_failed:"+
            String(rollbackError?.message||rollbackError).slice(0,160));
        }
      }
      throw error;
    }
    const failureState=classifyTestAuthoringFailure({error,branchPushAttempted,prCreationAttempted,itemStatus:item.status});
    const {deferred,preservePrState}=failureState;
    if(!preservePrState) {
      updateItem(queue,item,deferred?"queued":"failed",{
        attempts:Math.min(10000,(Number.isSafeInteger(item.attempts)?item.attempts:0)+(deferred?1:0)),
        lastError:String(error?.code||error?.message||"test_authoring_failed").slice(0,120),
        ...(error?.diagnostics?{lastDiagnostics:error.diagnostics}:{}),
        ...(deferred?{}:{finishedAt:new Date().toISOString()})
      });
    } else {
      item.lastPersistenceError=String(error?.code||error?.message||"queue_persistence_failed").slice(0,120);
    }
    persistLifecycle();
    return {success:false,deferred,missionId:item.missionId,error:String(error?.code||error?.message||"test_authoring_failed").slice(0,120),...(item.lastDiagnostics?{diagnostics:item.lastDiagnostics}:{})};
  } finally {
    // Cleanup is best-effort: it must never replace the execution/repair result.
    if(workspace) { try { run("git",["worktree","remove","--force",workspace],{allowFailure:true}); } catch {} }
    if(tempRoot) { try { rmSync(tempRoot,{recursive:true,force:true}); } catch {} }
  }
}
if(process.argv[1]?.endsWith("intelligence-test-authoring-executor.mjs")) {
  const baseSha=run("git",["rev-parse","HEAD"]).stdout.trim().toLowerCase();
  const result=await executeNextTestAuthoringMission({baseSha,runId:process.env.GITHUB_RUN_ID||"",
    missionStatePath:"intelligence/self-evolution/missions.json",
    reconcileOnly:process.env.MEHRAN_TEST_AUTHORING_RECONCILE_ONLY==="true",
    claimOnly:process.env.MEHRAN_TEST_AUTHORING_CLAIM_ONLY==="true",
    resumeMissionId:process.env.MEHRAN_TEST_AUTHORING_RESUME_MISSION_ID||"",
    resumeLeaseToken:process.env.MEHRAN_TEST_AUTHORING_RESUME_LEASE_TOKEN||""});
  console.log(JSON.stringify(result,null,2));
}
