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
        sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs",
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
        sourcePath: "scripts/sample.mjs", targetPath: "scripts/sample.test.mjs",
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
