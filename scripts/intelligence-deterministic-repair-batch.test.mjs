import test from "node:test";
import assert from "node:assert/strict";
import { buildDeterministicRepairBatch } from "./intelligence-deterministic-repair-batch.mjs";

const baseSha = "d".repeat(40);
const ruleId = "remove-standalone-debugger-v1";

test("builds one validated deterministic proposal for every file in a 2-file batch", () => {
  const result = buildDeterministicRepairBatch({
    ruleId,
    baseSha,
    files: [
      { targetPath: "scripts/one.mjs", source: "debugger;\nexport const one = 1;\n" },
      { targetPath: "scripts/two.mjs", source: "debugger;\nexport const two = 2;\n" }
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, "deterministic_no_ai_atomic_batch");
  assert.equal(result.baseSha, baseSha);
  assert.equal(result.ruleId, ruleId);
  assert.equal(result.files.length, 2);
  for (const file of result.files) {
    assert.equal(typeof file.diff, "string");
    assert.equal(typeof file.summary, "string");
    assert.match(file.diff, /^--- a\/scripts\//);
  }
});

test("accepts expanded multi-file batches", () => {
  const files = Array.from({ length: 8 }, (_, index) => ({
    targetPath: `scripts/module-${index}.mjs`,
    source: "debugger;\nexport const value = true;\n"
  }));
  const result = buildDeterministicRepairBatch({ ruleId, baseSha, files });
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 8);
});

test("rejects batches smaller than two or beyond the aggregate-safe file ceiling", () => {
  assert.deepEqual(
    buildDeterministicRepairBatch({ ruleId, baseSha, files: [] }),
    { ok: false, code: "invalid_batch_file_count" }
  );
  assert.equal(
    buildDeterministicRepairBatch({
      ruleId, baseSha,
      files: [{ targetPath: "scripts/one.mjs", source: "debugger;\n" }]
    }).code,
    "invalid_batch_file_count"
  );
  assert.equal(
    buildDeterministicRepairBatch({
      ruleId, baseSha,
      files: Array.from({ length: 241 }, (_, index) => ({
        targetPath: `scripts/${index}.mjs`, source: "debugger;\n"
      }))
    }).code,
    "invalid_batch_file_count"
  );
});

test("rejects malformed and duplicate file entries before producing a batch", () => {
  assert.equal(
    buildDeterministicRepairBatch({ ruleId, baseSha, files: [null, {}] }).code,
    "invalid_or_duplicate_batch_target"
  );
  assert.equal(
    buildDeterministicRepairBatch({
      ruleId, baseSha,
      files: [
        { targetPath: "scripts/same.mjs", source: "debugger;\n" },
        { targetPath: "scripts/same.mjs", source: "debugger;\n" }
      ]
    }).code,
    "invalid_or_duplicate_batch_target"
  );
});

test("fails atomically when any file has no unique matching repair", () => {
  const result = buildDeterministicRepairBatch({
    ruleId,
    baseSha,
    files: [
      { targetPath: "scripts/valid.mjs", source: "debugger;\n" },
      { targetPath: "scripts/no-match.mjs", source: "export const safe = true;\n" }
    ]
  });
  assert.deepEqual(result, {
    ok: false,
    code: "deterministic_pattern_not_found",
    targetPath: "scripts/no-match.mjs"
  });
});

test("propagates invalid rule, base SHA, and disallowed path failures", () => {
  const file = { targetPath: "scripts/one.mjs", source: "debugger;\n" };
  assert.equal(buildDeterministicRepairBatch({ ruleId: "unknown", baseSha, files: [file, { ...file, targetPath: "scripts/two.mjs" }] }).code, "unknown_deterministic_rule");
  assert.equal(buildDeterministicRepairBatch({ ruleId, baseSha: "bad", files: [file, { ...file, targetPath: "scripts/two.mjs" }] }).code, "invalid_base_sha");
  assert.equal(buildDeterministicRepairBatch({
    ruleId, baseSha,
    files: [
      { targetPath: ".github/workflows/unsafe.yml", source: "debugger;\n" },
      { targetPath: "scripts/two.mjs", source: "debugger;\n" }
    ]
  }).code, "path_not_allowed");
});
