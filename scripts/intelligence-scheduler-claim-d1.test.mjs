import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const marker = "UPDATE intelligence_tasks SET status='in_progress',attempts=CASE WHEN work_package_id";
const markerIndex = worker.indexOf(marker);
assert.notEqual(markerIndex, -1, "scheduled task-claim UPDATE must exist");
const sqlStart = worker.lastIndexOf('"', markerIndex);
const sqlEnd = worker.indexOf('"', markerIndex);
assert.ok(sqlStart >= 0 && sqlEnd > markerIndex, "scheduled task-claim SQL must be a quoted SQL string");
const claimSql = worker.slice(sqlStart + 1, sqlEnd);

test("scheduled task-claim SQL is valid, binds the authorized package/action, and respects dependencies", () => {
  assert.ok(worker.includes("resolveIntelligenceAuthorizedTaskIds(env, candidateRows.results || [])"),
    "scheduled package candidates must be authorized in bounded JavaScript");
  assert.ok(worker.includes("resolveIntelligenceAuthorizedTaskIds(env, staleClaimRows.results || [])"),
    "expired package claims must be authorized in bounded JavaScript");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE intelligence_work_packages (id TEXT PRIMARY KEY, scope_json TEXT);
      CREATE TABLE intelligence_tasks (
        id TEXT PRIMARY KEY, status TEXT, attempts INTEGER, agent_claimed_at TEXT,
        agent_claim_token_hash TEXT, updated_at TEXT, requires_approval INTEGER,
        assigned_to TEXT, action_type TEXT, work_package_id TEXT
      );
      CREATE TABLE intelligence_task_dependencies (task_id TEXT, depends_on_task_id TEXT);
      INSERT INTO intelligence_work_packages(id,scope_json)
        VALUES ('pkg-ready','{"allowedActions":["repository_quality_check"]}'),
               ('pkg-blocked','{"allowedActions":["repository_quality_check"]}');
      INSERT INTO intelligence_tasks(id,status,attempts,requires_approval,assigned_to,action_type,work_package_id)
        VALUES ('task-ready','queued',0,0,'mehran_intelligence','repository_quality_check','pkg-ready'),
               ('task-blocked','queued',0,0,'mehran_intelligence','repository_quality_check','pkg-blocked'),
               ('dependency','blocked',0,0,'mehran_intelligence','repository_quality_check','pkg-blocked');
      INSERT INTO intelligence_task_dependencies(task_id,depends_on_task_id)
        VALUES ('task-blocked','dependency');
    `);

    const claim = db.prepare(claimSql);
    const ready = claim.run("claim-hash-ready", "task-ready", "queued", "pkg-ready", "repository_quality_check");
    assert.equal(Number(ready.changes), 1);
    const claimed = db.prepare("SELECT status,attempts,agent_claim_token_hash FROM intelligence_tasks WHERE id='task-ready'").get();
    assert.equal(claimed.status, "in_progress");
    assert.equal(claimed.attempts, 1);
    assert.equal(claimed.agent_claim_token_hash, "claim-hash-ready");

    const blocked = claim.run("claim-hash-blocked", "task-blocked", "queued", "pkg-blocked", "repository_quality_check");
    assert.equal(Number(blocked.changes), 0, "a task with an incomplete dependency must not be claimed");
    assert.equal(db.prepare("SELECT status FROM intelligence_tasks WHERE id='task-blocked'").get().status, "queued");
  } finally {
    db.close();
  }
});
