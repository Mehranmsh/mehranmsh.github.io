import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const match = workerSource.match(
  /const claimed = await env\.DB\.prepare\(\s*"([^"]+)"\s*\)\.bind\(/
);
assert.ok(match, "scheduled runner must retain its atomic claim statement");
const claimSql = match[1];
const claimStatement = workerSource.slice(match.index, match.index + 1000);
assert.ok(claimStatement.includes(".bind(claimTokenHash,candidate.id,candidate.status,candidate.work_package_id ?? null,candidate.action_type)"),
  "scheduled runner must bind the validated package and action into the compare-and-set");
assert.ok(workerSource.includes("resolveIntelligenceAuthorizedTaskIds(env, candidateRows.results || [])"),
  "scheduled candidates must pass bounded JavaScript package-scope authorization before the SQL claim");
assert.match(workerSource, /async function resolveIntelligenceAuthorizedTaskIds\(env, taskRows\)/);
assert.match(workerSource, /work_package_id IS \? AND action_type=\?/);
assert.doesNotMatch(workerSource, /json_each\(/);

test("scheduled runner claim SQL parses and fences the validated package/action and ready dependencies", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE intelligence_tasks (id TEXT PRIMARY KEY,status TEXT NOT NULL,work_package_id TEXT,attempts INTEGER DEFAULT 0,agent_claimed_at TEXT,agent_claim_token_hash TEXT,updated_at TEXT,requires_approval INTEGER DEFAULT 0,assigned_to TEXT NOT NULL,action_type TEXT NOT NULL); CREATE TABLE intelligence_work_packages (id TEXT PRIMARY KEY,scope_json TEXT NOT NULL); CREATE TABLE intelligence_task_dependencies (task_id TEXT NOT NULL,depends_on_task_id TEXT NOT NULL);");
    db.prepare("INSERT INTO intelligence_work_packages(id,scope_json) VALUES(?,?)")
      .run("pkg-allowed", JSON.stringify({ allowedActions: ["service_health_report"] }));
    db.prepare("INSERT INTO intelligence_work_packages(id,scope_json) VALUES(?,?)")
      .run("pkg-denied", JSON.stringify({ allowedActions: ["repository_quality_check"] }));

    const insert = db.prepare("INSERT INTO intelligence_tasks (id,status,work_package_id,attempts,requires_approval,assigned_to,action_type) VALUES(?, 'queued', ?, 0, ?, 'mehran_intelligence', ?)");
    insert.run("allowed-ready", "pkg-allowed", 0, "service_health_report");
    insert.run("cas-check", "pkg-allowed", 0, "service_health_report");
    insert.run("scope-denied", "pkg-denied", 0, "service_health_report");
    insert.run("approval-gated", "pkg-allowed", 1, "service_health_report");
    insert.run("blocked-by-dependency", "pkg-allowed", 0, "service_health_report");
    insert.run("unfinished-parent", null, 0, "project_status_report");
    db.prepare("UPDATE intelligence_tasks SET status='in_progress' WHERE id='unfinished-parent'").run();
    db.prepare("INSERT INTO intelligence_task_dependencies(task_id,depends_on_task_id) VALUES(?,?)")
      .run("blocked-by-dependency", "unfinished-parent");

    const claim = db.prepare(claimSql);
    const allowed = claim.run("claim-hash", "allowed-ready", "queued", "pkg-allowed", "service_health_report");
    assert.equal(Number(allowed.changes), 1, "authorized ready task must be claimed");
    const claimed = db.prepare("SELECT status,attempts,agent_claim_token_hash FROM intelligence_tasks WHERE id=?")
      .get("allowed-ready");
    assert.equal(claimed.status, "in_progress");
    assert.equal(claimed.attempts, 1);
    assert.equal(claimed.agent_claim_token_hash, "claim-hash");

    for (const id of ["scope-denied", "approval-gated", "blocked-by-dependency"]) {
      const row = db.prepare("SELECT status,attempts FROM intelligence_tasks WHERE id=?").get(id);
      const packageId = id === "scope-denied" ? "pkg-allowed" : "pkg-allowed";
      const result = claim.run("must-not-claim", id, row.status, packageId, "service_health_report");
      assert.equal(Number(result.changes), 0, id + " must remain unclaimed");
      assert.equal(db.prepare("SELECT status FROM intelligence_tasks WHERE id=?").get(id).status, "queued");
    }
    const mismatchedPackage = claim.run("must-not-claim", "cas-check", "queued", "pkg-denied", "service_health_report");
    assert.equal(Number(mismatchedPackage.changes), 0, "the compare-and-set must bind the exact validated package");
    const mismatchedAction = claim.run("must-not-claim", "cas-check", "queued", "pkg-allowed", "repository_quality_check");
    assert.equal(Number(mismatchedAction.changes), 0, "the compare-and-set must bind the exact validated action");
  } finally {
    db.close();
  }
});
