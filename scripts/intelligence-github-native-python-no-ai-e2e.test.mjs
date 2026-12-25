import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIntelligenceSelfEvolutionAssessment } from "./intelligence-self-evolution-engine.mjs";
import { planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";
import { recordSelfEvolutionMissionPlan, readSelfEvolutionMissionState } from "./intelligence-self-evolution-mission-store.mjs";
import { enqueueNextTestAuthoringMission } from "./intelligence-test-authoring-queue-bridge.mjs";
import { buildIsolatedTestCommand, buildTestAuthoringPatch, selectNextTestAuthoringMission } from "./intelligence-test-authoring-executor.mjs";

test("Python static-contract mission flows from detection through durable queue to the real no-AI generator", async () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-python-no-ai-e2e-"));
  const baseSha = "a".repeat(40);
  const statePath = join(root, "missions.json");
  const queuePath = join(root, "queue.json");
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "example.py"), [
      '"""Small module for deterministic contract generation."""',
      "",
      "def add_one(value):",
      "    return value + 1",
      "",
      "class ExampleService:",
      "    pass",
      ""
    ].join("\n"), "utf8");

    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    const candidate = report.backlog.find(item => item.sourcePath === "scripts/example.py");
    assert.ok(candidate, "the read-only assessment should discover the uncovered Python source");
    assert.equal(candidate.deterministicPythonStaticContract, true);
    assert.equal(candidate.targetPath, "scripts/test_example.py");

    const plan = planNextSelfEvolutionMission([candidate], { baseSha });
    assert.equal(plan.selected.lane, "deterministic_python_static_contract");
    assert.equal(plan.selected.requiresAI, false);
    assert.equal(plan.selected.executable, false);

    const assessment = { digest: "b".repeat(64), missionPlan: plan };
    assert.equal(recordSelfEvolutionMissionPlan({ assessment, statePath }).recorded, true);
    const missionState = readSelfEvolutionMissionState(statePath);
    assert.equal(missionState.missions[0].status, "awaiting_execution");
    assert.equal(missionState.missions[0].requiresAI, false);

    const queued = enqueueNextTestAuthoringMission({ missionState, queuePath, currentBaseSha: baseSha });
    assert.equal(queued.enqueued, true);
    const queue = JSON.parse(readFileSync(queuePath, "utf8"));
    assert.equal(queue.missions.length, 1);
    assert.equal(queue.missions[0].lane, "deterministic_python_static_contract");
    assert.equal(queue.missions[0].requiresAI, false);

    const selected = selectNextTestAuthoringMission(queue, baseSha, { now: Date.parse("2026-12-25T17:00:00.000Z") });
    assert.ok(selected.item);
    assert.equal(selected.item.missionId, plan.selected.id);

    let aiCalls = 0;
    const patch = await buildTestAuthoringPatch({
      root, baseSha, item: selected.item,
      generateAIProposal: async () => {
        aiCalls++;
        return { ok: false, code: "unexpected_ai_fallback" };
      }
    });
    assert.equal(aiCalls, 0, "the deterministic Python lane must never call Workers AI");
    assert.equal(patch.aiRequired, false);
    assert.equal(patch.authoringMode, "deterministic_no_ai");
    assert.match(patch.content, /EXPECTED_PUBLIC_DECLARATIONS/);
    assert.match(patch.content, /ast\.parse/);
    assert.match(buildIsolatedTestCommand("scripts/test_example.py"), /python3/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
