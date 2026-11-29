import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const helperStart = source.indexOf("async function createScheduledDeterministicRoutinePackage");
const helperEnd = source.indexOf("\nexport default {", helperStart);
const helper = helperStart >= 0 && helperEnd > helperStart ? source.slice(helperStart, helperEnd) : "";
const scheduledStart = source.indexOf("async scheduled(controller, env, ctx)");
const fetchStart = source.indexOf("async fetch(request, env)", scheduledStart);
const scheduled = scheduledStart >= 0 && fetchStart > scheduledStart
  ? source.slice(scheduledStart, fetchStart)
  : "";

test("Worker-owned routine generation is deterministic, bounded, and idempotent", () => {
  assert.ok(helper, "scheduled deterministic generator helper must exist");
  assert.match(helper, /buildDeterministicRoutinePlan\(mission, \{ baseSha \}\)/);
  assert.match(helper, /createDeterministicRoutinePackage\(/);
  assert.match(helper, /mission-generator:/);
  assert.match(helper, /aiInferenceUsed: false/);
  assert.match(helper, /service_health_report/);
  assert.match(helper, /repository_quality_check/);
  assert.match(helper, /source_security_audit/);
  assert.match(helper, /inspect_repository/);
  assert.match(helper, /run_repository_tests/);
  assert.doesNotMatch(helper, /MEHRAN_ORCHESTRATOR_TOKEN|MEHRAN_AGENT_TOKEN|Authorization|runIntelligenceAI/);
});

test("Only the five-minute Worker cron creates routine packages at UTC quarter-hour boundaries", () => {
  assert.ok(scheduled, "Worker scheduled handler must exist");
  assert.match(scheduled, /controller\?\.cron === "\*\/5 \* \* \* \*"/);
  assert.match(scheduled, /scheduledDate\.getUTCMinutes\(\) % 15 === 0/);
  assert.match(scheduled, /createScheduledDeterministicRoutinePackage\(env, controller\.scheduledTime\)/);
  assert.match(scheduled, /catch \(generationError\)/);
});

test("routine generation failures do not abort the regular scheduler tick", () => {
  assert.match(scheduled, /INTELLIGENCE_SCHEDULED_MISSION_GENERATION_SKIPPED/);
  assert.match(scheduled, /Recover abandoned package claims/);
});
