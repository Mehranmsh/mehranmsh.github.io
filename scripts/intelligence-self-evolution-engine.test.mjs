import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIntelligenceSelfEvolutionAssessment, testTargetPathForSource } from "./intelligence-self-evolution-engine.mjs";

test("self-evolution assessment inventories capabilities and detects uncovered modules", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    for (const path of [
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs",
      "scripts/intelligence-new-capability.mjs",
      "scripts/intelligence-agent.mjs",
      "scripts/test-intelligence-helper.mjs",
      "scripts/test-staging-ui.py",
      "scripts/intelligence-covered.mjs",
      "scripts/intelligence-covered.test.mjs",
      "scripts/example-module.py",
      "scripts/test_example_module.py",
      "scripts/aggregate-contract.test.mjs",
      ".github/workflows/intelligence-github-native-pr-verifier.yml",
      ".github/workflows/intelligence-github-native-bounded-repair.yml",
      ".github/workflows/intelligence-github-native.yml"
    ]) {
      const absolute = join(root, path);
      mkdirSync(join(absolute, ".."), { recursive: true });
      writeFileSync(absolute, path.endsWith(".yml")
        ? 'on:\n  schedule:\n    - cron: "' + (path.endsWith("bounded-repair.yml") ? "47 * * * *" : "20 * * * *") + '"\n'
        : path.endsWith("intelligence-covered.test.mjs")
          ? 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { covered } from "./intelligence-covered.mjs";\ntest("covers paired module", () => assert.ok(covered));\n'
        : path.endsWith("aggregate-contract.test.mjs")
          ? 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { covered } from "./intelligence-covered.mjs";\ntest("covers imported module", () => assert.ok(covered));\n'
          : path.endsWith("example-module.py")
          ? "def ready():\n    return True\n"
        : path.endsWith("test_example_module.py")
          ? "def test_example_module():\n    assert True\n"
        : path.endsWith("intelligence-agent.mjs")
          ? "async function main() {}\nmain();\n"
          : "export const ready = true;\n");
    }
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    assert.equal(report.mode, "read_only_self_evolution_assessment");
    assert.equal(report.summary.missingCoreComponents, 0);
    assert.equal(report.backlog.some(item => item.id === "hourly_repair_schedule"), false, "the active 47-minute repair schedule must not be reported missing");
    assert.equal(report.summary.sourceFiles, 7);
    assert.ok(report.capabilities.orchestration >= 1);
    assert.ok(report.backlog.some(item => item.evidence.includes("scripts/intelligence-new-capability.mjs")));
    assert.ok(report.backlog.some(item => item.targetPath === "scripts/intelligence-new-capability.test.mjs" && item.sourceHasExports === true));
    assert.ok(report.backlog.some(item => item.sourcePath === "scripts/intelligence-agent.mjs" && item.sourceHasExports === false && item.deterministicStaticSourceContract === true));
    assert.equal(report.backlog.some(item => item.sourcePath === "scripts/intelligence-covered.mjs"), false);
    assert.equal(report.backlog.some(item => item.sourcePath === "scripts/example-module.py"), false);
    assert.equal(report.backlog.some(item => item.sourcePath.startsWith("scripts/test-")), false);
    assert.equal(report.guardrails.sourceMutation, false);
    assert.equal(report.guardrails.secretAccess, false);
    assert.equal(report.missionPlan.mode, "self_evolution_mission_plan");
    assert.equal(report.missionPlan.guardrails.maxMissionsPerPlan, 1);
    assert.equal(report.missionPlan.guardrails.automaticExecution, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("self-evolution assessment scans ai-singer and engine and plans paired tests", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-python-roots-"));
  try {
    for (const directory of ["scripts", "ai-singer", "engine", ".github/workflows"]) mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, "scripts/intelligence-github-native-tick.mjs"), "export {};\n");
    writeFileSync(join(root, "ai-singer/voice-model.py"), "def transcribe(audio):\n    return audio\n");
    writeFileSync(join(root, "engine/audio-core.py"), "def mix(samples):\n    return samples\n");
    writeFileSync(join(root, "ai-singer/covered.py"), "def ready():\n    return True\n");
    writeFileSync(join(root, "ai-singer/test_covered.py"), "from .covered import ready\ndef test_covered():\n    assert ready() is True\n");
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    assert.ok(report.summary.sourceFiles >= 3);
    assert.ok(report.backlog.some(item => item.sourcePath === "ai-singer/voice-model.py" && item.targetPath === "ai-singer/test_voice_model.py"));
    assert.ok(report.backlog.some(item => item.sourcePath === "engine/audio-core.py" && item.targetPath === "engine/test_audio_core.py"));
    assert.equal(report.backlog.some(item => item.sourcePath === "ai-singer/covered.py"), false);
    assert.equal(report.summary.uncoveredTestableModules, report.summary.uncoveredScriptModules);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("self-evolution assessment reports missing schedules and required components", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-gaps-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/intelligence-github-native-tick.mjs"), "export {};\n");
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    assert.ok(report.summary.missingCoreComponents > 0);
    assert.ok(report.backlog.some(item => item.id === "hourly_diagnosis_schedule"));
    assert.ok(report.backlog.some(item => item.id === "hourly_repair_schedule"));
    assert.equal(report.missionPlan.status, "planned_not_executed");
    assert.equal(report.missionPlan.selected.executable, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("intentional autonomy pause is not reported as a missing diagnosis or repair schedule", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-paused-schedules-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    for (const path of [
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs",
      ".github/workflows/intelligence-github-native-pr-verifier.yml"
    ]) writeFileSync(join(root, path), "export {};\n");
    writeFileSync(join(root, ".github/workflows/intelligence-github-native.yml"),
      "# INTELLIGENCE_AUTONOMY_PAUSED: intentionally disabled during subsystem completion\non:\n  workflow_dispatch:\n");
    writeFileSync(join(root, ".github/workflows/intelligence-github-native-bounded-repair.yml"),
      "# INTELLIGENCE_AUTONOMY_PAUSED: intentionally disabled during subsystem completion\non:\n  workflow_dispatch:\n");
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    assert.equal(report.backlog.some(item => item.id === "hourly_diagnosis_schedule"), false);
    assert.equal(report.backlog.some(item => item.id === "hourly_repair_schedule"), false);
    writeFileSync(join(root, ".github/workflows/intelligence-github-native.yml"),
      "# INTELLIGENCE_AUTONOMY_PAUSED: intentionally disabled during subsystem completion\non:\n  schedule:\n    - cron: \"*/15 * * * *\"\n");
    const changedCronReport = buildIntelligenceSelfEvolutionAssessment({ root });
    assert.equal(changedCronReport.backlog.some(item => item.id === "hourly_diagnosis_schedule"), true,
      "an explicit pause marker must not hide a changed cron when a schedule is present");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("empty and import-only test files do not count as substantive coverage", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-empty-tests-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    for (const path of [
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs",
      "scripts/empty-paired.mjs",
      "scripts/import-only-covered.mjs",
      "scripts/valid-covered.mjs",
      "scripts/empty-paired.test.mjs",
      "scripts/import-only-aggregate.test.mjs",
      "scripts/valid-covered.test.mjs",
      ".github/workflows/intelligence-github-native-pr-verifier.yml",
      ".github/workflows/intelligence-github-native-bounded-repair.yml",
      ".github/workflows/intelligence-github-native.yml"
    ]) {
      const absolute = join(root, path);
      mkdirSync(join(absolute, ".."), { recursive: true });
      let content = "export const ready = true;\n";
      if (path.endsWith(".yml")) content = 'on:\n  schedule:\n    - cron: "' + (path.endsWith("bounded-repair.yml") ? "47 * * * *" : "20 * * * *") + '"\n';
      if (path.endsWith("empty-paired.test.mjs")) content = "";
      if (path.endsWith("import-only-aggregate.test.mjs")) content = 'import { ready } from "./import-only-covered.mjs";\n';
      if (path.endsWith("valid-covered.test.mjs")) content = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { ready } from "./valid-covered.mjs";\ntest("checks ready", () => assert.equal(ready, true));\n';
      writeFileSync(absolute, content);
    }
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    const uncovered = new Set(report.backlog.map(item => item.sourcePath));
    assert.ok(uncovered.has("scripts/empty-paired.mjs"));
    assert.ok(uncovered.has("scripts/import-only-covered.mjs"));
    assert.equal(uncovered.has("scripts/valid-covered.mjs"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("maps Node source gaps to a separate test-authoring target", () => {
  assert.equal(testTargetPathForSource("scripts/example.mjs"), "scripts/example.test.mjs");
  assert.equal(testTargetPathForSource("scripts/example.js"), "scripts/example.test.js");
  assert.equal(testTargetPathForSource("scripts/example.cjs"), "scripts/example.test.cjs");
  assert.equal(testTargetPathForSource("scripts/example.py"), "scripts/test_example.py");
  assert.equal(testTargetPathForSource("scripts/import-additional-instruments.py"), "scripts/test_import_additional_instruments.py");
  assert.equal(testTargetPathForSource("ai-singer/voice-model.py"), "ai-singer/test_voice_model.py");
  assert.equal(testTargetPathForSource("engine/audio-core.py"), "engine/test_audio_core.py");
  assert.equal(testTargetPathForSource("ai-singer/voice-model.mjs"), "ai-singer/voice-model.test.mjs");
  assert.equal(testTargetPathForSource("src/example.mjs"), null);
});


test("self-evolution backlog does not silently starve uncovered modules beyond the former 20/40 item caps", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-large-backlog-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    for (const path of [
      "scripts/intelligence-github-native-tick.mjs",
      "scripts/intelligence-github-native-queue.mjs",
      "scripts/intelligence-github-native-repair-runner.mjs"
    ]) writeFileSync(join(root, path), "export {};\n");
    for (let index = 0; index < 55; index++) {
      writeFileSync(join(root, "scripts", `module-${String(index).padStart(3, "0")}.mjs`), "export const ready = true;\n");
    }
    const report = buildIntelligenceSelfEvolutionAssessment({ root });
    const candidates = report.backlog.filter(item => item.id.startsWith("test_coverage_"));
    const generatedModules = candidates.filter(item => /^scripts\/module-\d{3}\.mjs$/.test(item.sourcePath));
    assert.equal(generatedModules.length, 55);
    assert.equal(report.summary.uncoveredScriptModules, candidates.length);
    assert.equal(new Set(candidates.map(item => item.sourcePath)).size, candidates.length);
    assert.ok(generatedModules.some(item => item.sourcePath === "scripts/module-054.mjs"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
