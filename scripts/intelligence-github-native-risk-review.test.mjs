import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOperationalRiskReviewRecords, persistOperationalRiskReviewRecords } from "./intelligence-github-native-risk-review.mjs";

test("builds stable human-review records with exact diagnostic SHA provenance", () => {
  const baseSha = "a".repeat(40);
  const records = buildOperationalRiskReviewRecords({
    baseSha,
    observedAt: "2026-12-18T10:00:00.000Z",
    operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc", confirmedD1Use: false, detail: "Binding remains configured." },
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc", detail: "Duplicate is ignored." },
      { code: "unsafe", path: "../outside" }
    ]
  });
  assert.equal(records.length, 1);
  assert.match(records[0].id, /^risk-[a-f0-9]{32}$/);
  assert.equal(records[0].status, "review_required");
  assert.equal(records[0].latest_base_sha, baseSha);
  assert.equal(records[0].evidence[0].confirmed_d1_use, false);
});

test("persists review records idempotently and preserves human disposition", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-review-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "state", "review_required");
    const baseSha = "b".repeat(40);
    writeFileSync(reportPath, JSON.stringify({
      baseSha,
      diagnostics: { operationalRisks: [
        { code: "legacy_worker_automatic_ai_enabled_in_config", path: "wrangler.jsonc", detail: "Automatic AI flag enabled." }
      ] }
    }));
    const first = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot, now: "2026-12-18T10:00:00.000Z" });
    assert.equal(first.recorded, 1);
    const file = join(stateRoot, first.records[0].id + ".json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.status = "acknowledged";
    record.reviewed_at = "2026-12-18T10:01:00.000Z";
    writeFileSync(file, JSON.stringify(record, null, 2));
    const second = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot, now: "2026-12-18T10:02:00.000Z" });
    const updated = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(second.recorded, 1);
    assert.equal(updated.status, "acknowledged");
    assert.equal(updated.reviewed_at, "2026-12-18T10:01:00.000Z");
    assert.equal(updated.occurrences, 1);
    assert.equal(updated.evidence.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects malformed SHA and malformed risk collections", () => {
  assert.throws(() => buildOperationalRiskReviewRecords({ baseSha: "bad", operationalRisks: [] }), /invalid_diagnostic_base_sha/);
  assert.throws(() => buildOperationalRiskReviewRecords({ baseSha: "c".repeat(40), operationalRisks: {} }), /operational_risks_must_be_array/);
});

test("refuses a symlinked durable review-state directory", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-review-symlink-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const target = join(root, "target");
    const linkedState = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({
      baseSha: "d".repeat(40),
      diagnostics: { operationalRisks: [
        { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
      ] }
    }));
    import("node:fs").then(({ mkdirSync }) => mkdirSync(target));
    symlinkSync(target, linkedState, "dir");
    assert.throws(
      () => persistOperationalRiskReviewRecords({ reportPath, root: linkedState }),
      /unsafe_review_state_directory/
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});
