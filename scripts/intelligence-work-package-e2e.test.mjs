import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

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
  throw new Error("Unterminated SQL string in Worker source.");
}

const packageSchema = sqlAfter("CREATE TABLE IF NOT EXISTS intelligence_work_packages(");
const taskSchema = sqlAfter("CREATE TABLE IF NOT EXISTS intelligence_tasks(");
const dependencySchema = sqlAfter("CREATE TABLE IF NOT EXISTS intelligence_task_dependencies(");
const eventSchema = sqlAfter("CREATE TABLE IF NOT EXISTS intelligence_task_events(");
const outboxSchema = sqlAfter("CREATE TABLE IF NOT EXISTS intelligence_notification_outbox(");

const candidateMarker = "const candidateRows = await env.DB.prepare(";
const candidateMarkerIndex = workerSource.indexOf(candidateMarker);
assert.notEqual(candidateMarkerIndex, -1, "Worker scheduled task selector must exist.");
const candidateSqlStart = workerSource.indexOf('"', candidateMarkerIndex + candidateMarker.length);
const candidateSql = quotedStringAt(workerSource, candidateSqlStart);

function createDatabase(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(packageSchema);
  db.exec(taskSchema);
  db.exec(dependencySchema);
  db.exec(eventSchema);
  db.exec(outboxSchema);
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

function insertPackage(db, id = "pkg-stage7", idempotencyKey = "stage7-idempotency-001") {
  db.prepare(
    "INSERT INTO intelligence_work_packages(id,idempotency_key,request_hash,title,objective,scope_json,priority,status,created_by) VALUES(?,?,?,?,?,?,?,'queued',?)"
  ).run(
    id, idempotencyKey, "a".repeat(64), "Stage 7 isolated package",
    "Verify durable task orchestration", JSON.stringify({
      allowedActions: ["service_health_report", "repository_quality_check"]
    }), "normal", "stage7-test"
  );
}

function insertTask(db, { id, status = "queued", action = "repository_quality_check", approval = 0, createdAt = "2026-11-29 08:00:00" }) {
  db.prepare(
    "INSERT INTO intelligence_tasks(id,title,description,assigned_to,priority,status,requires_approval,created_by,action_type,action_payload,work_package_id,attempts,max_attempts,created_at) VALUES(?,?,?,'mehran_intelligence','normal',?,?,? ,?,'{}','pkg-stage7',0,3,?)"
  ).run(id, id, "Isolated stage 7 task", status, approval, "stage7-test", action, createdAt);
}

function nextCandidate(db) {
  return db.prepare(candidateSql).get() || null;
}

test("stage 7 uses the exact Worker selector and preserves independent progress behind dependencies", () => {
  assert.match(candidateSql, /t\.requires_approval=0/);
  assert.match(candidateSql, /NOT EXISTS \(SELECT 1 FROM intelligence_task_dependencies/);

  const db = createDatabase();
  try {
    insertPackage(db);
    insertTask(db, { id: "parent", action: "service_health_report", createdAt: "2026-11-29 08:00:00" });
    insertTask(db, { id: "independent", createdAt: "2026-11-29 08:01:00" });
    insertTask(db, { id: "dependent", createdAt: "2026-11-29 08:02:00" });
    insertTask(db, { id: "approval-gated", approval: 1, createdAt: "2026-11-29 08:03:00" });
    db.prepare("INSERT INTO intelligence_task_dependencies(task_id,depends_on_task_id) VALUES('dependent','parent')").run();

    assert.equal(nextCandidate(db).id, "parent", "the ready prerequisite is claimable first");
    db.prepare("UPDATE intelligence_tasks SET status='completed' WHERE id='parent'").run();
    assert.equal(nextCandidate(db).id, "independent", "independent work remains eligible");
    db.prepare("UPDATE intelligence_tasks SET status='in_progress' WHERE id='independent'").run();
    assert.equal(nextCandidate(db).id, "dependent", "dependent work becomes eligible only after its prerequisite completes");
    db.prepare("UPDATE intelligence_tasks SET status='in_progress' WHERE id='dependent'").run();
    assert.equal(nextCandidate(db), null, "approval-gated work is never claimed by the autonomous scheduler");
  } finally {
    db.close();
  }
});

test("a failed prerequisite blocks only its dependent task, not unrelated queued work", () => {
  const db = createDatabase();
  try {
    insertPackage(db);
    insertTask(db, { id: "failed-parent", action: "service_health_report", status: "failed" });
    insertTask(db, { id: "unrelated-ready", createdAt: "2026-11-29 08:01:00" });
    insertTask(db, { id: "must-wait", createdAt: "2026-11-29 08:02:00" });
    db.prepare("INSERT INTO intelligence_task_dependencies(task_id,depends_on_task_id) VALUES('must-wait','failed-parent')").run();

    assert.equal(nextCandidate(db).id, "unrelated-ready");
    db.prepare("UPDATE intelligence_tasks SET status='in_progress' WHERE id='unrelated-ready'").run();
    assert.equal(nextCandidate(db), null, "the failed prerequisite cannot release its dependent task");
    assert.equal(db.prepare("SELECT status FROM intelligence_tasks WHERE id='must-wait'").get().status, "queued");
  } finally {
    db.close();
  }
});

test("package, task, dependency, and audit state survive a database restart", () => {
  const directory = mkdtempSync(join(tmpdir(), "mehran-stage7-"));
  const path = join(directory, "intelligence.sqlite");
  try {
    let db = createDatabase(path);
    insertPackage(db);
    insertTask(db, { id: "restart-parent", action: "service_health_report" });
    insertTask(db, { id: "restart-child" });
    db.prepare("INSERT INTO intelligence_task_dependencies(task_id,depends_on_task_id) VALUES('restart-child','restart-parent')").run();
    db.prepare("INSERT INTO intelligence_task_events(id,work_package_id,task_id,event_type,actor,details_json) VALUES('event-stage7','pkg-stage7','restart-parent','task_created','stage7-test','{}')").run();
    db.close();

    db = new DatabaseSync(path);
    try {
      assert.equal(db.prepare("SELECT status FROM intelligence_work_packages WHERE id='pkg-stage7'").get().status, "queued");
      assert.equal(db.prepare("SELECT COUNT(*) AS total FROM intelligence_tasks WHERE work_package_id='pkg-stage7'").get().total, 2);
      assert.equal(db.prepare("SELECT depends_on_task_id FROM intelligence_task_dependencies WHERE task_id='restart-child'").get().depends_on_task_id, "restart-parent");
      assert.equal(db.prepare("SELECT event_type FROM intelligence_task_events WHERE id='event-stage7'").get().event_type, "task_created");
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("idempotency keys and notification event channels reject duplicate side effects", () => {
  const db = createDatabase();
  try {
    insertPackage(db);
    const duplicate = db.prepare(
      "INSERT OR IGNORE INTO intelligence_work_packages(id,idempotency_key,request_hash,title,objective,scope_json,priority,status,created_by) VALUES(?,?,?,?,?,?,?,'queued',?)"
    ).run("pkg-duplicate", "stage7-idempotency-001", "a".repeat(64), "duplicate", "duplicate",
      JSON.stringify({ allowedActions: ["service_health_report"] }), "normal", "stage7-test");
    assert.equal(Number(duplicate.changes), 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM intelligence_work_packages WHERE idempotency_key='stage7-idempotency-001'").get().total, 1);

    const enqueue = db.prepare(
      "INSERT OR IGNORE INTO intelligence_notification_outbox(id,event_id,channel,payload_json,status) VALUES(?,?,?,'{}','pending')"
    );
    assert.equal(Number(enqueue.run("outbox-one", "event-same", "owner_private").changes), 1);
    assert.equal(Number(enqueue.run("outbox-two", "event-same", "owner_private").changes), 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM intelligence_notification_outbox WHERE event_id='event-same' AND channel='owner_private'").get().total, 1);
  } finally {
    db.close();
  }
});


test("persisted new work-package tasks start without results and verify only after their own execution", async () => {
  const { buildIntelligenceAcceptanceCriteria, verifyIntelligenceObjective } =
    await import("./intelligence-objective-verification.mjs");
  const marker = "INSERT INTO intelligence_tasks(id,title,description,assigned_to,priority,status,requires_approval,result_text,created_by,action_type,action_payload,work_package_id,max_attempts)";
  const markerIndex = workerSource.indexOf(marker);
  assert.notEqual(markerIndex, -1, "Worker package creation must persist a fresh task row.");
  const sqlStart = workerSource.lastIndexOf('"', markerIndex);
  const insertSql = quotedStringAt(workerSource, sqlStart);

  const db = createDatabase();
  try {
    insertPackage(db, "pkg-objective", "objective-idempotency-001");
    db.prepare(insertSql).run(
      "pkg-objective:health",
      "Verify Worker health",
      "Read the Worker health endpoint",
      "normal",
      "service_health_report",
      JSON.stringify({ sourceTaskId: "health" }),
      "pkg-objective"
    );

    const fresh = db.prepare("SELECT * FROM intelligence_tasks WHERE id=?").get("pkg-objective:health");
    assert.equal(fresh.status, "queued");
    assert.equal(fresh.result_text, "");
    assert.equal(JSON.parse(fresh.action_payload).sourceTaskId, "health");

    const planned = [{ taskId: "health", actionType: "service_health_report" }];
    const criteria = buildIntelligenceAcceptanceCriteria(planned);
    assert.equal(criteria.valid, true);
    assert.equal(verifyIntelligenceObjective(criteria.criteria, [fresh]).verified, false);

    const report = {
      type: "service_health_report",
      generatedAt: "2026-12-03T00:00:00.000Z",
      worker: "online",
      database: true
    };
    db.prepare("UPDATE intelligence_tasks SET status='completed',result_text=? WHERE id=?")
      .run(JSON.stringify(report), fresh.id);
    const completed = db.prepare("SELECT * FROM intelligence_tasks WHERE id=?").get(fresh.id);
    const verified = verifyIntelligenceObjective(criteria.criteria, [completed]);
    assert.equal(verified.verified, true);
    assert.equal(verified.reason, "all_acceptance_criteria_verified");
    assert.equal(verified.passed, 1);
    assert.equal(verified.total, 1);
  } finally {
    db.close();
  }
});


test("package finalization stays fail-closed until scoped task evidence verifies the objective", async () => {
  const { buildIntelligenceAcceptanceCriteria, verifyIntelligenceObjective } =
    await import("./intelligence-objective-verification.mjs");
  const marker = "async function refreshIntelligenceWorkPackageSnapshot(env, packageId)";
  const start = workerSource.indexOf(marker);
  assert.notEqual(start, -1, "Worker package snapshot finalizer must exist.");
  const bodyStart = workerSource.indexOf("{", start);
  let depth = 0;
  let end = -1;
  let inString = "";
  let escaped = false;
  for (let index = bodyStart; index < workerSource.length; index++) {
    const char = workerSource[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\\\") escaped = true;
      else if (char === inString) inString = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      inString = char;
      continue;
    }
    if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      end = index + 1;
      break;
    }
  }
  assert.ok(end > bodyStart, "Worker package finalizer body must be extractable.");
  const finalizer = workerSource.slice(bodyStart, end);
  assert.match(finalizer, /WHERE work_package_id=\?/);
  assert.match(finalizer, /verifyIntelligenceObjective\(packageScope\.acceptanceCriteria, tasks\)/);
  assert.match(finalizer, /objectiveComplete = allRequiredCompleted && optionalPendingTasks\.length === 0 && objectiveVerification\.verified/);
  assert.match(finalizer, /const status = objectiveComplete \? "completed"/);
  assert.match(finalizer, /persistIntelligencePackageReport\(env, packageId, report\)/);

  const planned = [{ taskId: "health", actionType: "service_health_report" }];
  const criteria = buildIntelligenceAcceptanceCriteria(planned);
  assert.equal(criteria.valid, true);
  const taskQueryMarker = 'const taskResult = await env.DB.prepare("SELECT id,status,action_type,action_payload,result_text FROM intelligence_tasks WHERE work_package_id=? ORDER BY created_at ASC,id ASC")';
  const taskQueryIndex = workerSource.indexOf(taskQueryMarker, start);
  assert.notEqual(taskQueryIndex, -1, "finalizer must load evidence only from the current package");
  const taskSqlStart = workerSource.indexOf('"', taskQueryIndex + 'const taskResult = await env.DB.prepare('.length);
  const taskSql = quotedStringAt(workerSource, taskSqlStart);

  const db = createDatabase();
  try {
    insertPackage(db, "current-package", "current-package-key");
    insertPackage(db, "another-package", "another-package-key");
    const insertMarker = "INSERT INTO intelligence_tasks(id,title,description,assigned_to,priority,status,requires_approval,result_text,created_by,action_type,action_payload,work_package_id,max_attempts)";
    const insertIndex = workerSource.indexOf(insertMarker);
    const insertStart = workerSource.lastIndexOf('"', insertIndex);
    const insertSql = quotedStringAt(workerSource, insertStart);
    const report = JSON.stringify({ type: "service_health_report", worker: "online", database: true });
    for (const [packageId, status, resultText] of [
      ["current-package", "queued", ""],
      ["another-package", "completed", report]
    ]) {
      db.prepare(insertSql).run(
        packageId + ":health", "Verify Worker health", "Read Worker health",
        "normal", "service_health_report",
        JSON.stringify({ sourceTaskId: "health" }), packageId
      );
      db.prepare("UPDATE intelligence_tasks SET status=?,result_text=? WHERE id=?")
        .run(status, resultText, packageId + ":health");
    }
    const scopedTasks = db.prepare(taskSql).all("current-package");
    assert.equal(scopedTasks.length, 1);
    assert.equal(scopedTasks[0].id, "current-package:health");
    assert.equal(verifyIntelligenceObjective(criteria.criteria, scopedTasks).verified, false,
      "a completed task from another package must not enter this package's evidence set");

    db.prepare("UPDATE intelligence_tasks SET status='completed',result_text=? WHERE id='current-package:health'").run(report);
    const ownEvidence = db.prepare(taskSql).all("current-package");
    assert.equal(verifyIntelligenceObjective(criteria.criteria, ownEvidence).verified, true);
  } finally {
    db.close();
  }
});
