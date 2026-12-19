import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOperationalRiskDisposition, buildOperationalRiskReviewRecords, listOperationalRiskReviews, persistOperationalRiskReviewRecords } from "./intelligence-github-native-risk-review.mjs";

test("builds stable human-review records with exact diagnostic SHA provenance", () => {
  const baseSha = "a".repeat(40);
  const records = buildOperationalRiskReviewRecords({
    baseSha,
    observedAt: "2026-12-18T10:00:00.000Z",
    operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc", confirmedD1Use: false, detail: "Binding remains configured." },
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc", detail: "Duplicate is ignored." },
      { code: "legacy_worker_scheduled_handler_d1_dependency", path: "worker.js",
        confirmedD1Use: false, schedulingDisabled: true, triggerActivationUnknown: true,
        schedule: ["*/5 * * * *"], handlerModes: [{ cron: "*/5 * * * *", handlerMode: "five_minute_scheduler" }],
        detail: "Guard disables the legacy scheduled handler." },
      { code: "unsafe", path: "../outside" }
    ]
  });
  assert.equal(records.length, 2);
  assert.match(records[0].id, /^risk-[a-f0-9]{32}$/);
  assert.equal(records[0].status, "review_required");
  assert.equal(records[0].latest_base_sha, baseSha);
  assert.equal(records[0].evidence[0].confirmed_d1_use, false);
  const schedulerRisk = records.find(record => record.risk_code === "legacy_worker_scheduled_handler_d1_dependency");
  assert.equal(schedulerRisk.evidence[0].scheduling_disabled, true);
  assert.equal(schedulerRisk.evidence[0].trigger_activation_unknown, true);
  assert.deepEqual(schedulerRisk.evidence[0].schedule, ["*/5 * * * *"]);
  assert.deepEqual(schedulerRisk.evidence[0].handler_modes, [
    { cron: "*/5 * * * *", handler_mode: "five_minute_scheduler" }
  ]);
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
    const linkedState = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({
      baseSha: "d".repeat(40),
      diagnostics: { operationalRisks: [
        { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
      ] }
    }));
    symlinkSync(join(root, "missing-target"), linkedState, "dir");
    assert.throws(
      () => persistOperationalRiskReviewRecords({ reportPath, root: linkedState }),
      /unsafe_review_state_directory/
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("records human dispositions with an append-only audit trail", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-disposition-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({ baseSha: "e".repeat(40), diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    const created = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot, now: "2026-12-18T11:00:00.000Z" });
    const id = created.records[0].id;
    const ack = applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "acknowledged", reviewer: "human-reviewer", expectedBaseSha: "e".repeat(40), rationale: "Reviewed the retained binding configuration.", reviewedAt: "2026-12-18T11:05:00.000Z" });
    assert.equal(ack.status, "acknowledged");
    const accepted = applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "accepted_risk", reviewer: "human-reviewer", expectedBaseSha: "e".repeat(40), rationale: "Keep it temporarily while migration is scheduled.", reviewedAt: "2026-12-18T11:10:00.000Z" });
    assert.equal(accepted.status, "accepted_risk");
    const saved = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(saved.review_history.length, 2);
    assert.equal(saved.review_history[0].from, "review_required");
    assert.equal(saved.review_history[1].from, "acknowledged");
    assert.equal(saved.status, "accepted_risk");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects invalid disposition transitions and missing rationale", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-transition-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({ baseSha: "f".repeat(40), diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    const created = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot });
    const id = created.records[0].id;
    assert.throws(() => applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "resolved", reviewer: "reviewer", expectedBaseSha: "f".repeat(40), rationale: "Resolved without review." }), /invalid_review_status_transition/);
    assert.throws(() => applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "acknowledged", reviewer: "reviewer", expectedBaseSha: "f".repeat(40), rationale: "short" }), /review_rationale_required/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("reopens a resolved risk when it is observed on a new base SHA", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-reopen-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    const writeReport = (baseSha) => writeFileSync(reportPath, JSON.stringify({ baseSha, diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    writeReport("1".repeat(40));
    const created = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot, now: "2026-12-18T12:00:00.000Z" });
    const id = created.records[0].id;
    applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "acknowledged", reviewer: "reviewer", expectedBaseSha: "1".repeat(40), rationale: "Reviewed the configuration and its current use." });
    applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "resolved", reviewer: "reviewer", expectedBaseSha: "1".repeat(40), rationale: "The legacy binding was removed from the deployment configuration." });
    writeReport("2".repeat(40));
    persistOperationalRiskReviewRecords({ reportPath, root: stateRoot, now: "2026-12-18T12:10:00.000Z" });
    const reopened = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(reopened.status, "review_required");
    assert.equal(reopened.occurrences, 2);
    assert.equal(reopened.review_history.length, 2);
    assert.equal(reopened.reopened_reason, "risk_observed_again_on_new_base_sha");
    assert.throws(() => applyOperationalRiskDisposition({ root: stateRoot, riskId: id, decision: "acknowledged", reviewer: "reviewer", expectedBaseSha: "1".repeat(40), rationale: "This decision was based on an outdated diagnostic." }), /stale_review_record_base_sha/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("lists only validated risk review records", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-list-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({ baseSha: "a".repeat(40), diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    persistOperationalRiskReviewRecords({ reportPath, root: stateRoot });
    const listed = listOperationalRiskReviews({ root: stateRoot });
    assert.equal(listed.success, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.records[0].status, "review_required");
    assert.equal(listed.records[0].source_path, "wrangler.jsonc");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("persists the attested administrator UID in the durable review audit", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-review-admin-uid-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({ baseSha: "a".repeat(40), diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    const created = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot });
    const reviewer = "admin-" + "u".repeat(128);
    const result = applyOperationalRiskDisposition({
      root: stateRoot, riskId: created.records[0].id, decision: "acknowledged",
      reviewer, expectedBaseSha: "a".repeat(40),
      rationale: "Reviewed by the authenticated administrator identity."
    });
    const saved = JSON.parse(readFileSync(join(stateRoot, created.records[0].id + ".json"), "utf8"));
    assert.equal(result.reviewed_by, reviewer);
    assert.equal(saved.reviewed_by, reviewer);
    assert.equal(saved.review_history.at(-1).reviewer, reviewer);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test("rejects a replayed signed attestation nonce", () => {
  const root = mkdtempSync(join(tmpdir(), "mehran-risk-replay-"));
  try {
    const reportPath = join(root, "diagnostics.json");
    const stateRoot = join(root, "review_required");
    writeFileSync(reportPath, JSON.stringify({ baseSha: "b".repeat(40), diagnostics: { operationalRisks: [
      { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" }
    ] } }));
    const created = persistOperationalRiskReviewRecords({ reportPath, root: stateRoot });
    const args = {
      root: stateRoot, riskId: created.records[0].id, decision: "acknowledged",
      reviewer: "admin-authenticated-uid", expectedBaseSha: "b".repeat(40),
      rationale: "Reviewed the retained binding configuration.",
      attestationNonce: "123e4567-e89b-12d3-a456-426614174000"
    };
    applyOperationalRiskDisposition(args);
    assert.throws(() => applyOperationalRiskDisposition(args), /risk_review_attestation_replayed/);
    const saved = JSON.parse(readFileSync(join(stateRoot, created.records[0].id + ".json"), "utf8"));
    assert.equal(saved.review_history.length, 1);
    assert.equal(saved.review_history[0].attestation_nonce, args.attestationNonce);
    assert.deepEqual(saved.used_attestation_nonces, [args.attestationNonce]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
