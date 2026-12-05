import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { verifyIntelligenceResultCheckpoint } from "./intelligence-checkpoint.mjs";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const runnerSource = readFileSync(new URL("../.github/workflows/mehran-intelligence-runner.yml", import.meta.url), "utf8");

function sqlAfter(marker) {
  const index = workerSource.indexOf(marker);
  assert.notEqual(index, -1, "Missing Worker SQL: " + marker);
  const tick = String.fromCharCode(96);
  const start = workerSource.lastIndexOf(tick, index);
  const end = workerSource.indexOf(tick, index);
  assert.ok(start >= 0 && end > start, "Missing SQL template: " + marker);
  return workerSource.slice(start + 1, end);
}

function quotedStringAt(source, start) {
  assert.equal(source[start], '"');
  let escaped = false;
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (escaped) escaped = false;
    else if (char === "\\") escaped = true;
    else if (char === '"') return JSON.parse(source.slice(start, index + 1));
  }
  throw new Error("Unterminated SQL string.");
}

function sqlLiteralAfter(marker) {
  const index = workerSource.indexOf(marker);
  assert.notEqual(index, -1, "Missing Worker statement: " + marker);
  return quotedStringAt(workerSource, workerSource.lastIndexOf('"', index));
}

function dynamicInSqlAfter(marker) {
  const index = workerSource.indexOf(marker);
  assert.notEqual(index, -1, "Missing dynamic Worker statement: " + marker);
  const prepareStart = workerSource.lastIndexOf("env.DB.prepare(", index);
  const bindStart = workerSource.indexOf(").bind(", index);
  assert.ok(prepareStart >= 0 && bindStart > index, "Missing bounded dynamic IN statement");
  const expression = workerSource.slice(prepareStart + "env.DB.prepare(".length, bindStart);
  const literals = [...expression.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(match => JSON.parse('"' + match[1] + '"'));
  assert.ok(literals.length >= 2, "Expected SQL prefix and suffix around bounded placeholders");
  return literals.join("?");
}

function createDatabase() {
  const db = new DatabaseSync(":memory:");
  for (const marker of [
    "CREATE TABLE IF NOT EXISTS intelligence_work_packages(",
    "CREATE TABLE IF NOT EXISTS intelligence_tasks(",
    "CREATE TABLE IF NOT EXISTS intelligence_task_dependencies(",
    "CREATE TABLE IF NOT EXISTS intelligence_task_events(",
    "CREATE TABLE IF NOT EXISTS intelligence_notification_outbox(",
    "CREATE TABLE IF NOT EXISTS intelligence_task_quarantine("
  ]) db.exec(sqlAfter(marker));
  for (const migration of [
    "ALTER TABLE intelligence_tasks ADD COLUMN work_package_id TEXT",
    "ALTER TABLE intelligence_tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE intelligence_tasks ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3",
    "ALTER TABLE intelligence_tasks ADD COLUMN next_attempt_at TEXT",
    "ALTER TABLE intelligence_tasks ADD COLUMN checkpoint_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE intelligence_tasks ADD COLUMN last_error_code TEXT NOT NULL DEFAULT ''"
  ]) db.exec(migration);
  return db;
}

function insertPackage(db) {
  db.prepare("INSERT INTO intelligence_work_packages(id,idempotency_key,request_hash,title,objective,scope_json,priority,status,created_by) VALUES(?,?,?,?,?,?,?,'queued',?)")
    .run("pkg-crash", "crash-recovery-key", "a".repeat(64), "Crash recovery test", "Resume without duplicate execution",
      JSON.stringify({ allowedActions: ["service_health_report"] }), "normal", "crash-recovery-test");
}

function insertTask(db, id, attempts, checkpoint) {
  db.prepare("INSERT INTO intelligence_tasks(id,title,description,assigned_to,priority,status,requires_approval,created_by,action_type,action_payload,agent_claimed_at,agent_claim_token_hash,work_package_id,attempts,max_attempts,checkpoint_json) VALUES(?,?,?,'mehran_intelligence','normal','in_progress',0,?,'service_health_report','{}',datetime('now','-20 minutes'),?, 'pkg-crash',?,3,?)")
    .run(id, id, "Crash recovery fixture", "crash-recovery-test", "old-claim-hash", attempts, JSON.stringify(checkpoint));
}

test("a runner crash after durable result checkpoint is reclaimed and resumed without executing the action twice", () => {
  const db = createDatabase();
  try {
    insertPackage(db);
    const result = JSON.stringify({ type: "service_health_report", worker: "online", database: true });
    const checkpoint = {
      phase: "result_ready",
      actionType: "service_health_report",
      status: "completed",
      result,
      resultSha256: createHash("sha256").update(result).digest("hex"),
      preparedAt: new Date().toISOString()
    };
    insertTask(db, "crash-after-checkpoint", 1, checkpoint);

    const recoverExpiredClaimsSql = dynamicInSqlAfter("last_error_code='claim_expired_retry'");
    db.prepare(recoverExpiredClaimsSql).run("crash-after-checkpoint");

    const recovered = db.prepare("SELECT status,attempts,agent_claim_token_hash,checkpoint_json FROM intelligence_tasks WHERE id=?")
      .get("crash-after-checkpoint");
    assert.equal(recovered.status, "accepted");
    assert.equal(recovered.attempts, 1, "claim recovery itself must not consume an execution attempt");
    assert.equal(recovered.agent_claim_token_hash, "");
    assert.deepEqual(JSON.parse(recovered.checkpoint_json), checkpoint, "the durable result checkpoint must survive claim expiry");

    const candidate = db.prepare("SELECT id,status FROM intelligence_tasks WHERE id=? AND status IN ('queued','accepted','retry_wait') AND requires_approval=0 AND assigned_to IN ('mehran_intelligence','shared') AND action_type IN ('repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests','propose_code_patch') AND attempts < max_attempts")
      .get("crash-after-checkpoint");
    assert.equal(candidate.status, "accepted");

    const claimHash = "new-claim-hash";
    const claimed = db.prepare("UPDATE intelligence_tasks SET status='in_progress',attempts=COALESCE(attempts,0)+1,agent_claimed_at=CURRENT_TIMESTAMP,agent_claim_token_hash=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('queued','accepted','retry_wait') AND requires_approval=0")
      .run(claimHash, candidate.id);
    assert.equal(Number(claimed.changes), 1);

    const task = db.prepare("SELECT action_type,checkpoint_json,status,attempts FROM intelligence_tasks WHERE id=?").get(candidate.id);
    const savedCheckpoint = JSON.parse(task.checkpoint_json);
    const integrity = verifyIntelligenceResultCheckpoint(savedCheckpoint, { maxResultChars: 3000 });
    const resumedFromCheckpoint = savedCheckpoint.phase === "result_ready" &&
      savedCheckpoint.actionType === task.action_type &&
      typeof savedCheckpoint.result === "string" &&
      savedCheckpoint.result.length > 0 &&
      savedCheckpoint.result.length <= 3000 &&
      integrity.valid &&
      ["completed", "blocked"].includes(savedCheckpoint.status);
    assert.equal(resumedFromCheckpoint, true);
    let executorInvocations = 1; // one invocation occurred before the simulated process crash
    if (!resumedFromCheckpoint) executorInvocations++;
    assert.equal(executorInvocations, 1, "valid result checkpoint must bypass action execution on resume");

    const updateSql = sqlLiteralAfter("UPDATE intelligence_tasks SET status=?,result_text=?,agent_claimed_at=NULL,agent_claim_token_hash='',next_attempt_at=?,last_error_code=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='in_progress'");
    const committed = db.prepare(updateSql).run("completed", savedCheckpoint.result, null, "", candidate.id, claimHash);
    assert.equal(Number(committed.changes), 1);
    const final = db.prepare("SELECT status,result_text,checkpoint_json,attempts FROM intelligence_tasks WHERE id=?").get(candidate.id);
    assert.equal(final.status, "completed");
    assert.equal(final.result_text, result);
    assert.equal(final.attempts, 2);
    assert.deepEqual(JSON.parse(final.checkpoint_json), checkpoint);
  } finally {
    db.close();
  }
});

test("expired claims at the attempt limit are blocked instead of being reclaimed forever", () => {
  const db = createDatabase();
  try {
    insertPackage(db);
    insertTask(db, "exhausted-claim", 3, { phase: "working" });
    const recoverExhaustedSql = dynamicInSqlAfter("last_error_code='claim_expired_max_attempts'");
    db.prepare(recoverExhaustedSql).run("exhausted-claim");
    const row = db.prepare("SELECT status,attempts,last_error_code,agent_claim_token_hash FROM intelligence_tasks WHERE id=?")
      .get("exhausted-claim");
    assert.equal(row.status, "blocked");
    assert.equal(row.attempts, 3);
    assert.equal(row.last_error_code, "claim_expired_max_attempts");
    assert.equal(row.agent_claim_token_hash, "");
  } finally {
    db.close();
  }
});

test("the production runner retains the durable-checkpoint replay guard and package finalization rediscovery", () => {
  assert.match(runnerSource, /verifyIntelligenceResultCheckpoint\(savedCheckpoint, \{ maxResultChars: 3000 \}\)/);
  assert.match(runnerSource, /savedCheckpoint\.phase === "result_ready"[\s\S]{0,800}resumedFromCheckpoint = true/);
  assert.match(runnerSource, /if \(!resumedFromCheckpoint\) \{\s*const executionResult = await execute\(task\)/);
  assert.match(runnerSource, /Re-discover terminal packages on every tick so a crash after task-result/);
  assert.match(runnerSource, /pending-finalization/);
});
