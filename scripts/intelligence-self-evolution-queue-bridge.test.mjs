import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueNextSelfEvolutionTestMission } from "./intelligence-self-evolution-queue-bridge.mjs";

test("queues one allowlisted AI test-authoring mission and deduplicates by backlog id", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-bridge-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment", digest: "assessment-digest",
      backlog: [{
        id: "test_coverage_0123456789ab", priority: "high", capability: "repair",
        sourcePath: "scripts/example.mjs", sourceHasExports: true, targetPath: "scripts/example.test.mjs",
        evidence: "missing paired test", objective: "Add focused tests for scripts/example.mjs."
      }]
    };
    const baseSha = "a".repeat(40);
    const first = enqueueNextSelfEvolutionTestMission({ assessment, baseSha });
    assert.equal(first.queued, true);
    assert.equal(first.backlog_id, "test_coverage_0123456789ab");
    assert.equal(readdirSync("intelligence/github-native/queue").length, 1);
    const name = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", name), "utf8"));
    assert.equal(saved.mode, "bounded_test_authoring");
    assert.equal(saved.base_sha, baseSha);
    const second = enqueueNextSelfEvolutionTestMission({ assessment, baseSha });
    assert.equal(second.queued, false);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("queues deterministic Python static-contract test authoring without AI quota", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-python-static-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      digest: "python-static-contract-assessment",
      backlog: [{
        id: "test_coverage_123456789abc",
        priority: "high",
        capability: "music_and_studio",
        sourcePath: "ai-singer/phoneme_timing.py",
        targetPath: "ai-singer/test_phoneme_timing.py",
        sourceHasExports: false,
        deterministicPythonStaticContract: true,
        evidence: "simple Python module has no substantive paired test",
        objective: "Add deterministic AST-based static contract tests for ai-singer/phoneme_timing.py."
      }]
    };
    const baseSha = "d".repeat(40);
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha });
    assert.equal(result.queued, true);
    assert.equal(result.target_path, "ai-singer/test_phoneme_timing.py");
    const name = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", name), "utf8"));
    assert.equal(saved.ai_required, false);
    assert.equal(saved.d1_required, false);
    assert.equal(saved.authoring_mode, "deterministic_no_ai_static_contract");
    assert.equal(saved.scope.source_target_path, "ai-singer/phoneme_timing.py");
    assert.equal(saved.scope.test_target_path, "ai-singer/test_phoneme_timing.py");
    assert.equal(saved.scope.deterministic_python_static_contract, true);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("queues static source-contract tests for allowlisted modules without exports", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-static-contract-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment", digest: "static-contract-assessment",
      backlog: [{
        id: "test_coverage_aaaaaaaaaaaa", priority: "medium", capability: "orchestration",
        sourcePath: "scripts/intelligence-css-create-file-validator.mjs",
        sourceHasExports: false,
        deterministicStaticSourceContract: true,
        targetPath: "scripts/intelligence-css-create-file-validator.test.mjs",
        evidence: "CLI module has no paired test",
        objective: "Add focused static source-contract tests for the CLI module."
      }]
    };
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(result.queued, true);
    assert.equal(result.target_path, "scripts/intelligence-css-create-file-validator.test.mjs");
    const name = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", name), "utf8"));
    assert.equal(saved.ai_required, false);
    assert.equal(saved.d1_required, false);
    assert.equal(saved.authoring_mode, "deterministic_no_ai_static_source_contract");
    assert.equal(saved.mode, "bounded_test_authoring");
    assert.equal(saved.scope.source_target_path, "scripts/intelligence-css-create-file-validator.mjs");
    assert.equal(saved.scope.test_target_path, "scripts/intelligence-css-create-file-validator.test.mjs");
    assert.equal(saved.scope.deterministic_static_source_contract, true);
    assert.equal(saved.scope.source_has_exports, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues allowlisted test-authoring missions from ai-singer and engine roots", () => {
  const previous = process.cwd();
  for (const [sourcePath, targetPath] of [
    ["ai-singer/voice-model.py", "ai-singer/test_voice_model.py"],
    ["engine/audio-core.py", "engine/test_audio_core.py"]
  ]) {
    const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-approved-root-"));
    try {
      process.chdir(root);
      for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
        mkdirSync("intelligence/github-native/" + dir, { recursive: true });
      }
      const result = enqueueNextSelfEvolutionTestMission({
        assessment: {
          mode: "read_only_self_evolution_assessment",
          backlog: [{
            id: "test_coverage_" + (sourcePath.startsWith("ai-singer/") ? "aaaaaaaaaaaa" : "bbbbbbbbbbbb"),
            priority: "medium",
            sourcePath,
            sourceHasExports: false,
            targetPath,
            objective: "Add focused tests for " + sourcePath + "."
          }]
        },
        baseSha: "d".repeat(40)
      });
      assert.equal(result.queued, true, sourcePath);
      assert.equal(result.target_path, targetPath);
      const name = readdirSync("intelligence/github-native/queue")[0];
      const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", name), "utf8"));
      assert.equal(saved.scope.source_target_path, sourcePath);
      assert.equal(saved.scope.test_target_path, targetPath);
    } finally {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("does not enqueue candidates without an approved test path", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-invalid-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const result = enqueueNextSelfEvolutionTestMission({
      assessment: { mode: "read_only_self_evolution_assessment", backlog: [{ id: "test_coverage_aaaaaaaaaaaa", sourcePath: "worker.js", targetPath: "worker.test.mjs" }] },
      baseSha: "b".repeat(40)
    });
    assert.equal(result.queued, false);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 0);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("replans a failed mission only when its immutable base became stale", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-stale-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/stale.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456", outcome: { error: "stale_mission_base_sha" }
    }));
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(result.queued, true);
    assert.equal(result.backlog_id, "test_coverage_abcdef123456");
    assert.equal(readdirSync("intelligence/github-native/queue").length, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("replans a mission retired by the old repair runner only after main advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-retired-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/retired.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), status: "failed",
      outcome: { error: "legacy_test_authoring_lane_retired" }
    }));
    const sameBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) });
    assert.equal(sameBase.queued, false, "do not duplicate the failed mission on the same immutable base");
    const advancedBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(advancedBase.queued, true);
    assert.equal(advancedBase.backlog_id, backlogId);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(saved.mode, "bounded_test_authoring");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries one transient AI failure only after the base SHA changes", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-transient-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    const mission = {
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      ai_request_attempt: 0,
      outcome: { error: "ai_model_request_failed" }
    };
    writeFileSync("intelligence/github-native/failed/transient.json", JSON.stringify(mission));
    const sameBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) });
    assert.equal(sameBase.queued, false);
    const changedBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changedBase.queued, true);
    const savedName = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", savedName), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.base_sha, "b".repeat(40));
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("retries a generated test contract failure once after the immutable base advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-contract-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/contract.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456", base_sha: "a".repeat(40),
      ai_request_attempt: 0, outcome: { error: "generated_test_contract_invalid" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.base_sha, "b".repeat(40));
    writeFileSync("intelligence/github-native/failed/contract-retry.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456", base_sha: "b".repeat(40),
      ai_request_attempt: 1, outcome: { error: "generated_test_contract_invalid" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("does not retry quota, authentication, or invalid-output failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-no-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    for (const [index, error] of ["ai_provider_daily_quota", "ai_provider_authentication_failed", "ai_model_output_invalid"].entries()) {
      writeFileSync("intelligence/github-native/failed/" + index + ".json", JSON.stringify({
        backlog_id: assessment.backlog[0].id, base_sha: "a".repeat(40), outcome: { error }
      }));
    }
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(result.queued, false);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 0);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("does not exceed one transient retry for a backlog candidate", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-retry-cap-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    for (const [index, base] of ["a", "b"].entries()) {
      writeFileSync("intelligence/github-native/failed/" + index + ".json", JSON.stringify({
        backlog_id: assessment.backlog[0].id, base_sha: base.repeat(40),
        ai_request_attempt: index,
        outcome: { error: "ai_model_request_failed" }
      }));
    }
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(result.queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries legacy model_request_failed records only after the base SHA changes", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-legacy-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/legacy.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      outcome: { error: "model_request_failed" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const changed = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changed.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("replans legacy stale_base_sha records only when their base SHA changed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-legacy-stale-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/legacy-stale.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      outcome: { error: "stale_base_sha" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, true);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries an isolated generated-test failure once after the base SHA advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-isolated-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/isolated.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      ai_request_attempt: 0,
      outcome: {
        error: "isolated_new_test_not_verified_pass:assertion",
        failure_evidence: { failureClass: "assertion", summary: { total: 1, passed: 0, failed: 1 } }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const changed = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changed.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.base_sha, "b".repeat(40));
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("a stale queued test-authoring mission does not block a fresh mission for the current base", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-stale-queued-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment", digest: "fresh-assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/queue/stale.json", JSON.stringify({
      id: "evolution-stale", backlog_id: "test_coverage_abcdef123456",
      mode: "bounded_test_authoring", status: "queued", base_sha: "a".repeat(40),
      scope: { lane: "test_authoring" }
    }));
    const currentBase = "b".repeat(40);
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: currentBase });
    assert.equal(result.queued, true);
    const missions = readdirSync("intelligence/github-native/queue").map(name =>
      JSON.parse(readFileSync(join("intelligence/github-native/queue", name), "utf8")));
    assert.equal(missions.length, 2, "stale history is preserved beside the fresh mission");
    assert.equal(missions.filter(mission => mission.base_sha === currentBase).length, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("retries a rejected new-test diff only after the generator base advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-diff-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/rejected-diff.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456", base_sha: "a".repeat(40),
      outcome: { error: "new_test_file_must_be_additive_from_line_one" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const changed = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changed.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries a malformed model JSON response once only after the base SHA advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-json-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/invalid-json.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      ai_request_attempt: 0,
      outcome: { error: "model_output_not_json" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const changed = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changed.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false,
      "the single transient retry must not be exceeded");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues static source-contract tests for protected non-exporting modules without modifying source", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-readonly-source-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const result = enqueueNextSelfEvolutionTestMission({
      assessment: { mode: "read_only_self_evolution_assessment", backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/intelligence-agent.mjs", sourceHasExports: true,
        targetPath: "scripts/intelligence-agent.test.mjs",
        objective: "Add static source-contract tests without importing or executing the protected source module."
      }] },
      baseSha: "d".repeat(40)
    });
    assert.equal(result.queued, true);
    assert.equal(result.target_path, "scripts/intelligence-agent.test.mjs");
    assert.equal(result.eligibility, undefined);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 1);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_required, true);
    assert.equal(saved.scope.source_target_path, "scripts/intelligence-agent.mjs");
    assert.equal(saved.scope.test_target_path, "scripts/intelligence-agent.test.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries an isolated suite-verification failure once after the base SHA advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-suite-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_abcdef123456", priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: true, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/isolated-suite.json", JSON.stringify({
      backlog_id: "test_coverage_abcdef123456",
      base_sha: "a".repeat(40),
      ai_request_attempt: 0,
      outcome: { error: "isolated_test_suite_not_verified_pass:assertion" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const changed = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(changed.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false,
      "the single transient retry must not be exceeded");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("requeues the known bounded-response unclassified failure once for the new correction path", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-correction-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_b5fda36150df", priority: "medium",
        sourcePath: "scripts/intelligence-bounded-response.mjs", sourceHasExports: true,
        targetPath: "scripts/intelligence-bounded-response.test.mjs",
        objective: "Add focused tests for the bounded response module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/old-unclassified.json", JSON.stringify({
      backlog_id: "test_coverage_b5fda36150df",
      base_sha: "a".repeat(40),
      ai_request_attempt: 1,
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      },
      outcome: {
        error: 'isolated_new_test_not_verified_pass:{"exitCode":1,"valid":true,"passed":false,"summary":{"total":1,"suites":0,"passed":0,"failed":1},"failureClass":"test_failure_unclassified"}'
      }
    }));
    // The real state also contains an older transient provider failure for this
    // backlog item. Its attempt=0 must not override the independent correction
    // recovery after the later attempt=1 test failure.
    writeFileSync("intelligence/github-native/failed/older-provider-failure.json", JSON.stringify({
      backlog_id: "test_coverage_b5fda36150df",
      base_sha: "9".repeat(40),
      ai_request_attempt: 0,
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      },
      outcome: { error: "model_request_failed" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    assert.equal(recovered.backlog_id, "test_coverage_b5fda36150df");
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, false,
      "the recovered mission must not duplicate on the same base");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("recovers a stale queued bounded-response mission through its separate correction budget", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-stale-correction-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_b5fda36150df", priority: "medium",
        sourcePath: "scripts/intelligence-bounded-response.mjs", sourceHasExports: true,
        targetPath: "scripts/intelligence-bounded-response.test.mjs",
        objective: "Add focused tests for the bounded response module."
      }]
    };
    writeFileSync("intelligence/github-native/queue/stale-bounded-response.json", JSON.stringify({
      id: "evolution-stale-bounded-response", backlog_id: "test_coverage_b5fda36150df",
      mode: "bounded_test_authoring", status: "queued", base_sha: "a".repeat(40),
      ai_request_attempt: 2,
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    assert.equal(recovered.backlog_id, "test_coverage_b5fda36150df");
    const savedFiles = readdirSync("intelligence/github-native/queue").filter(name => name !== "stale-bounded-response.json");
    assert.equal(savedFiles.length, 1);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", savedFiles[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1, "the separate correction budget starts a single new correction request");
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, false,
      "the recovered correction mission must not duplicate on the same base");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("does not use bounded-response correction recovery for unrelated or already-corrected failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-correction-recovery-denied-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: "test_coverage_b5fda36150df", priority: "medium",
        sourcePath: "scripts/intelligence-bounded-response.mjs", sourceHasExports: true,
        targetPath: "scripts/intelligence-bounded-response.test.mjs",
        objective: "Add focused tests for the bounded response module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/already-corrected.json", JSON.stringify({
      backlog_id: "test_coverage_b5fda36150df", base_sha: "a".repeat(40), ai_request_attempt: 1,
      ai_correction_used: true, ai_correction_version: "failure-evidence-v4",
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      },
      outcome: { error: 'isolated_new_test_not_verified_pass:{"failureClass":"test_failure_unclassified"}' }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries a model output format failure once after raw diff fallback is deployed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-model-format-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/model-format.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 3,
      ai_correction_used: false,
      outcome: {
        error: "model_output_not_json",
        provider_diagnostic: { stage: "model_response_format_retry", code: "model_output_not_json" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 4);
    assert.equal(saved.base_sha, "b".repeat(40));
    rmSync("intelligence/github-native/queue", { recursive: true, force: true });
    mkdirSync("intelligence/github-native/queue", { recursive: true });
    writeFileSync("intelligence/github-native/failed/model-format-retry.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "b".repeat(40), ai_request_attempt: 4,
      ai_correction_used: false,
      outcome: {
        error: "model_output_not_json",
        provider_diagnostic: { stage: "model_response_format_retry", code: "model_output_not_json" }
      }
    }));
    const finalRetry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(finalRetry.queued, true);
    const finalSaved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue").sort().at(-1)), "utf8"));
    assert.equal(finalSaved.ai_request_attempt, 5);
    rmSync("intelligence/github-native/queue", { recursive: true, force: true });
    mkdirSync("intelligence/github-native/queue", { recursive: true });
    writeFileSync("intelligence/github-native/failed/model-format-final.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "c".repeat(40), ai_request_attempt: 5,
      ai_correction_used: false,
      outcome: {
        error: "model_output_not_json",
        provider_diagnostic: { stage: "model_response_format_retry", code: "model_output_not_json" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "d".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries a static source-read contract failure once after deterministic contract enforcement", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-static-contract-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/static-contract.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 2,
      ai_correction_used: false,
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: { stage: "generated_test_contract", reason: "static_source_read_contract_required" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 3);
    assert.equal(saved.base_sha, "b".repeat(40));
    writeFileSync("intelligence/github-native/failed/static-contract-retry.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "b".repeat(40), ai_request_attempt: 3,
      ai_correction_used: false,
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: { stage: "generated_test_contract", reason: "static_source_read_contract_required" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries a model diff newline encoding failure once after normalization is deployed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-diff-encoding-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/diff-encoding.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 1,
      ai_correction_used: false, outcome: { error: "model_diff_encoding_invalid" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 2);
    assert.equal(saved.base_sha, "b".repeat(40));
    writeFileSync("intelligence/github-native/failed/diff-encoding-retry.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "b".repeat(40), ai_request_attempt: 2,
      ai_correction_used: false, outcome: { error: "model_diff_encoding_invalid" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("requeues an uncorrected syntax failure once after the immutable base advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-syntax-correction-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/syntax.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 1,
      ai_correction_used: false,
      outcome: {
        error: "isolated_new_test_not_verified_pass:syntax",
        failure_evidence: { failureClass: "syntax" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.base_sha, "b".repeat(40));
    writeFileSync("intelligence/github-native/failed/syntax-corrected.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "b".repeat(40), ai_request_attempt: 2,
      ai_correction_used: true, ai_correction_version: "failure-evidence-v4",
      outcome: {
        error: "isolated_new_test_not_verified_pass:syntax",
        failure_evidence: { failureClass: "syntax" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("recovers a bounded-response mission once when the correction evidence policy advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-correction-version-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_b5fda36150df";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      digest: "failure-evidence-v2-assessment",
      backlog: [{
        id: backlogId, priority: "medium", capability: "general",
        sourcePath: "scripts/intelligence-bounded-response.mjs",
        sourceHasExports: true,
        targetPath: "scripts/intelligence-bounded-response.test.mjs",
        objective: "Add focused tests for the bounded response helper."
      }]
    };
    writeFileSync("intelligence/github-native/failed/legacy-correction.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 2,
      ai_correction_used: true, mode: "bounded_test_authoring",
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      },
      outcome: { error: "isolated_new_test_not_verified_pass:assertion" }
    }));
    const currentBase = "b".repeat(40);
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: currentBase });
    assert.equal(result.queued, true);
    assert.equal(result.backlog_id, backlogId);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, currentBase);
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("does not repeat a bounded-response correction already used under the current evidence policy", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-correction-cap-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_b5fda36150df";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "medium",
        sourcePath: "scripts/intelligence-bounded-response.mjs",
        sourceHasExports: true,
        targetPath: "scripts/intelligence-bounded-response.test.mjs",
        objective: "Add focused tests for the bounded response helper."
      }]
    };
    writeFileSync("intelligence/github-native/failed/current-correction.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 2,
      ai_correction_used: true, ai_correction_version: "failure-evidence-v4",
      mode: "bounded_test_authoring",
      scope: {
        source_target_path: "scripts/intelligence-bounded-response.mjs",
        test_target_path: "scripts/intelligence-bounded-response.test.mjs"
      },
      outcome: { error: "isolated_new_test_not_verified_pass:assertion" }
    }));
    const result = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(result.queued, false);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 0);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("recovers syntax failures from the reconciled mission ledger exactly once", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-ledger-syntax-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    mkdirSync("intelligence/self-evolution", { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    const ledger = { schemaVersion: 1, missions: [{
      id: "evolution-prior-syntax", backlogId, baseSha: "a".repeat(40), status: "failed",
      queueLastError: "isolated_test_suite_failed",
      queueLastDiagnostics: { evidence: { failureClass: "syntax" } }
    }] };
    writeFileSync("intelligence/self-evolution/missions.json", JSON.stringify(ledger));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_correction_used, false);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.ai_syntax_correction_used, false);
    assert.equal(saved.ai_assertion_correction_used, false);
    assert.equal(saved.base_sha, "b".repeat(40));
    ledger.missions.push({
      id: saved.id, backlogId, baseSha: "b".repeat(40), status: "failed",
      ai_correction_used: true,
      queueLastError: "isolated_test_suite_failed",
      queueLastDiagnostics: { evidence: { failureClass: "syntax" } }
    });
    writeFileSync("intelligence/self-evolution/missions.json", JSON.stringify(ledger));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("reopens only the assertion correction budget after a syntax-corrected mission fails assertions", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-assertion-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    mkdirSync("intelligence/self-evolution", { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/intelligence-css-create-file-validator.mjs",
        sourceHasExports: false,
        targetPath: "scripts/intelligence-css-create-file-validator.test.mjs",
        objective: "Add focused tests for the CSS validator CLI."
      }]
    };
    writeFileSync("intelligence/self-evolution/missions.json", JSON.stringify({
      schemaVersion: 1,
      missions: [{
        id: "evolution-prior-syntax", backlogId, baseSha: "a".repeat(40), status: "failed",
        queueLastError: "isolated_test_suite_failed",
        queueLastDiagnostics: { evidence: { failureClass: "syntax" } }
      }]
    }));
    writeFileSync("intelligence/github-native/failed/syntax-corrected-assertion-failed.json", JSON.stringify({
      backlog_id: backlogId,
      base_sha: "b".repeat(40),
      ai_request_attempt: 1,
      ai_correction_used: true,
      ai_correction_version: "failure-evidence-v4",
      mode: "bounded_test_authoring",
      scope: {
        source_target_path: "scripts/intelligence-css-create-file-validator.mjs",
        test_target_path: "scripts/intelligence-css-create-file-validator.test.mjs"
      },
      outcome: {
        error: "isolated_new_test_not_verified_pass:assertion",
        failure_evidence: { failureClass: "assertion" }
      }
    }));
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.backlog_id, backlogId);
    assert.equal(saved.ai_correction_used, false);
    assert.equal(saved.ai_syntax_correction_used, false);
    assert.equal(saved.ai_assertion_correction_used, false);
    assert.equal(saved.base_sha, "c".repeat(40));

    const queuedPath = join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]);
    rmSync(queuedPath);
    writeFileSync("intelligence/github-native/failed/assertion-correction-consumed.json", JSON.stringify({
      backlog_id: backlogId,
      base_sha: "c".repeat(40),
      ai_correction_used: true,
      ai_correction_version: "failure-evidence-v4",
      ai_syntax_correction_used: true,
      ai_assertion_correction_used: true,
      outcome: {
        error: "isolated_new_test_not_verified_pass:assertion",
        failure_evidence: { failureClass: "assertion" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "d".repeat(40) }).queued, false);
    assert.equal(readdirSync("intelligence/github-native/queue").length, 0);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("prioritizes the one-shot syntax correction over exhausted generic model-output retries", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-syntax-priority-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    mkdirSync("intelligence/self-evolution", { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false,
        targetPath: "scripts/sample.test.mjs",
        objective: "Add focused static source-contract tests for the sample module."
      }]
    };
    writeFileSync("intelligence/self-evolution/missions.json", JSON.stringify({
      schemaVersion: 1,
      missions: [{
        id: "evolution-syntax-failure", backlogId, baseSha: "a".repeat(40), status: "failed",
        queueLastError: "isolated_test_suite_failed",
        queueLastDiagnostics: { evidence: { failureClass: "syntax" } }
      }]
    }));
    writeFileSync("intelligence/github-native/failed/exhausted-model-output.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "b".repeat(40), ai_request_attempt: 5,
      outcome: { error: "model_output_not_json" }
    }));
    const retry = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(retry.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.backlog_id, backlogId);
    assert.equal(saved.ai_correction_used, false);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.ai_syntax_correction_used, false);
    assert.equal(saved.ai_assertion_correction_used, false);
    assert.equal(saved.base_sha, "c".repeat(40));
    assert.equal(saved.ai_request_attempt, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("recovers one invalid Node.js test-import contract on a newer base and never loops", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-node-import-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high",
        sourcePath: "scripts/sample.mjs", sourceHasExports: false, targetPath: "scripts/sample.test.mjs",
        objective: "Add static source-contract tests for the sample CLI module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/invalid-import.json", JSON.stringify({
      backlog_id: backlogId, base_sha: "a".repeat(40), ai_request_attempt: 1,
      ai_correction_used: true, ai_correction_version: "failure-evidence-v4",
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: { reason: "node_test_import_missing_or_invalid" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false);
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.ai_request_attempt, 2);
    assert.equal(saved.ai_node_test_import_recovery_used, true);
    assert.equal(saved.ai_correction_used, false);
    assert.equal(saved.ai_syntax_correction_used, false);
    assert.equal(saved.ai_assertion_correction_used, false);
    const queuedName = readdirSync("intelligence/github-native/queue")[0];
    rmSync(join("intelligence/github-native/queue", queuedName));
    writeFileSync("intelligence/github-native/failed/recovery-failed.json", JSON.stringify({
      ...saved, status: "failed",
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: { reason: "node_test_import_missing_or_invalid" }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false,
      "a failed recovery must not create a second import-contract recovery");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("retries an old Python generated-test contract failure once after the corrective generator is deployed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-python-contract-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "medium",
        sourcePath: "scripts/import-recorded-instruments.py",
        sourceHasExports: false,
        targetPath: "scripts/test_import_recorded_instruments.py",
        objective: "Add focused tests for scripts/import-recorded-instruments.py."
      }]
    };
    const failedMission = {
      backlog_id: backlogId,
      base_sha: "a".repeat(40),
      ai_request_attempt: 1,
      ai_correction_version: "failure-evidence-v2",
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: {
          stage: "generated_test_contract",
          reason: "python_behavioral_test_required"
        }
      }
    };
    writeFileSync("intelligence/github-native/failed/python-contract.json", JSON.stringify(failedMission));

    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false,
      "never retry a Python contract failure on the same immutable base");
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    const savedName = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", savedName), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(saved.ai_request_attempt, 2);
    assert.equal(saved.ai_python_test_contract_recovery_used, true);

    rmSync(join("intelligence/github-native/queue", savedName));
    writeFileSync("intelligence/github-native/failed/python-contract-recovery.json", JSON.stringify({
      ...saved,
      status: "failed",
      outcome: {
        error: "generated_test_contract_invalid",
        provider_diagnostic: {
          stage: "generated_test_contract",
          reason: "python_behavioral_test_required"
        }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) }).queued, false,
      "a failed Python contract recovery must not create a second recovery");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("retries a durable Python source-mapping failure once after the Worker fix is deployed", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-worker-fix-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    mkdirSync("intelligence/self-evolution", { recursive: true });
    const backlogId = "test_coverage_abcdef123456";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "medium",
        sourcePath: "scripts/import-vocalset.py",
        sourceHasExports: false,
        targetPath: "scripts/test_import_vocalset.py",
        objective: "Add focused tests for scripts/import-vocalset.py."
      }]
    };
    const failedMission = {
      id: "evolution-0123456789abcdef",
      backlogId,
      status: "failed",
      baseSha: "a".repeat(40),
      queueLastError: "test_authoring_source_mapping_invalid",
      queueAttempts: 0,
      ai_request_attempt: 1
    };
    writeFileSync(
      "intelligence/self-evolution/missions.json",
      JSON.stringify({ schemaVersion: 1, missions: [failedMission] })
    );
    writeFileSync(
      "intelligence/github-native/failed/python-source-mapping.json",
      JSON.stringify({
        backlog_id: backlogId,
        base_sha: "a".repeat(40),
        ai_request_attempt: 1,
        outcome: { error: "test_authoring_source_mapping_invalid" }
      })
    );

    const sameBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) });
    assert.equal(sameBase.queued, false, "never retry against the same immutable base");

    const fixedBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(fixedBase.queued, true);
    const savedName = readdirSync("intelligence/github-native/queue")[0];
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", savedName), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(saved.ai_request_attempt, 1);

    writeFileSync(
      "intelligence/self-evolution/missions.json",
      JSON.stringify({ schemaVersion: 1, missions: [{
        ...failedMission, baseSha: "b".repeat(40), queueAttempts: 1, ai_request_attempt: 2
      }] })
    );
    rmSync(join("intelligence/github-native/queue", savedName), { force: true });
    const exhausted = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "c".repeat(40) });
    assert.equal(exhausted.queued, false, "never exceed the one-retry cap");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("a newer-base one-shot retry supersedes an older PR-permission failure for the same backlog", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-pr-permission-retry-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    mkdirSync("intelligence/self-evolution", { recursive: true });
    const backlogId = "test_coverage_4247fff93303";
    const oldBase = "a".repeat(40);
    const currentBase = "b".repeat(40);
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "medium",
        sourcePath: "scripts/import-vocalset.py", sourceHasExports: false,
        targetPath: "scripts/test_import_vocalset.py",
        objective: "Add focused static source-contract tests for scripts/import-vocalset.py."
      }]
    };
    writeFileSync("intelligence/self-evolution/missions.json", JSON.stringify({
      schemaVersion: 1,
      missions: [{
        id: "evolution-source-map-failed", backlogId, status: "failed",
        baseSha: oldBase, queueLastError: "test_authoring_source_mapping_invalid",
        queueAttempts: 0, ai_request_attempt: 1
      }]
    }));
    writeFileSync("intelligence/github-native/failed/pr-create-failed.json", JSON.stringify({
      backlog_id: backlogId, base_sha: oldBase, ai_request_attempt: 1,
      outcome: { error: "pull request create failed: GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)" }
    }));

    const sameBase = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: oldBase });
    assert.equal(sameBase.queued, false, "do not retry the same immutable base");

    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: currentBase });
    assert.equal(recovered.queued, true);
    assert.equal(recovered.backlog_id, backlogId);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue", readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, currentBase);
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.mode, "bounded_test_authoring");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("requeues one failed assert.notOk test-authoring mission after the correction contract advances", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-node-assert-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const backlogId = "test_coverage_eb4369678ee2";
    const sourcePath = "scripts/intelligence-test-failure-policy.mjs";
    const targetPath = "scripts/intelligence-test-failure-policy.test.mjs";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high", sourcePath, sourceHasExports: true,
        targetPath, objective: "Add focused tests for the observed public contracts."
      }]
    };
    writeFileSync("intelligence/github-native/failed/assert-notok.json", JSON.stringify({
      id: "evolution-assert-notok",
      backlog_id: backlogId,
      base_sha: "a".repeat(40),
      ai_request_attempt: 1,
      ai_correction_version: "failure-evidence-v2",
      mode: "bounded_test_authoring",
      scope: { source_target_path: sourcePath, test_target_path: targetPath },
      outcome: {
        error: "isolated_new_test_not_verified_pass:type_error",
        failure_evidence: {
          failureClass: "type_error",
          stdoutTail: "TypeError: assert.notOk is not a function"
        }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false,
      "do not retry on the same immutable base");
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    assert.equal(recovered.backlog_id, backlogId);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue",
      readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.ai_correction_used, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not requeue unrelated Node TypeErrors as assertion API corrections", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-node-typeerror-guard-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const backlogId = "test_coverage_abcdef123456";
    const sourcePath = "scripts/sample.mjs";
    const targetPath = "scripts/sample.test.mjs";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high", sourcePath, sourceHasExports: true,
        targetPath, objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/unrelated-typeerror.json", JSON.stringify({
      backlog_id: backlogId,
      base_sha: "a".repeat(40),
      ai_request_attempt: 1,
      ai_correction_version: "failure-evidence-v2",
      outcome: {
        error: "isolated_new_test_not_verified_pass:type_error",
        failure_evidence: {
          failureClass: "type_error",
          stdoutTail: "TypeError: unrelated runtime failure"
        }
      }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("requeues one v3 test-authoring correction blocked by the duplicated prompt contract", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-prompt-budget-recovery-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const backlogId = "test_coverage_eb4369678ee2";
    const sourcePath = "scripts/intelligence-test-failure-policy.mjs";
    const targetPath = "scripts/intelligence-test-failure-policy.test.mjs";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high", sourcePath, sourceHasExports: true,
        targetPath, objective: "Add focused tests for the observed public contracts."
      }]
    };
    writeFileSync("intelligence/github-native/failed/prompt-budget-v3.json", JSON.stringify({
      id: "evolution-prompt-budget-v3",
      backlog_id: backlogId,
      base_sha: "a".repeat(40),
      ai_request_attempt: 2,
      ai_correction_version: "failure-evidence-v3",
      ai_correction_used: true,
      ai_assertion_correction_used: true,
      mode: "bounded_test_authoring",
      scope: {
        lane: "test_authoring",
        source_target_path: sourcePath,
        test_target_path: targetPath
      },
      outcome: { error: "ai_patch_request_out_of_scope" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "a".repeat(40) }).queued, false,
      "do not retry on the same immutable base");
    const recovered = enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) });
    assert.equal(recovered.queued, true);
    assert.equal(recovered.backlog_id, backlogId);
    const saved = JSON.parse(readFileSync(join("intelligence/github-native/queue",
      readdirSync("intelligence/github-native/queue")[0]), "utf8"));
    assert.equal(saved.base_sha, "b".repeat(40));
    assert.equal(saved.ai_request_attempt, 1);
    assert.equal(saved.ai_correction_version, "failure-evidence-v4");
    assert.equal(saved.ai_correction_used, false);
    assert.equal(saved.ai_assertion_correction_used, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not requeue unrelated out-of-scope AI failures as test-authoring prompt corrections", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-self-evolution-out-of-scope-guard-"));
  try {
    process.chdir(root);
    for (const dir of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync("intelligence/github-native/" + dir, { recursive: true });
    }
    const backlogId = "test_coverage_abcdef123456";
    const sourcePath = "scripts/sample.mjs";
    const targetPath = "scripts/sample.test.mjs";
    const assessment = {
      mode: "read_only_self_evolution_assessment",
      backlog: [{
        id: backlogId, priority: "high", sourcePath, sourceHasExports: true,
        targetPath, objective: "Add focused tests for the sample module."
      }]
    };
    writeFileSync("intelligence/github-native/failed/unrelated-out-of-scope.json", JSON.stringify({
      backlog_id: backlogId,
      base_sha: "a".repeat(40),
      ai_request_attempt: 2,
      ai_correction_version: "failure-evidence-v3",
      ai_correction_used: true,
      ai_assertion_correction_used: true,
      mode: "bounded_repair",
      scope: { lane: "repair" },
      outcome: { error: "ai_patch_request_out_of_scope" }
    }));
    assert.equal(enqueueNextSelfEvolutionTestMission({ assessment, baseSha: "b".repeat(40) }).queued, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
