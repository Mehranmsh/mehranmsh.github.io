import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOperationalRiskDisposition, applyRootCauseReviewDisposition, persistRootCauseCandidateVerificationResult, buildOperationalRiskReviewRecords, listOperationalRiskReviews, persistOperationalRiskReviewRecords } from "./intelligence-github-native-risk-review.mjs";
import { isAllowedGithubNativeRepairTarget, isBoundedGithubNativeRepairMission, shouldUseGithubNativeRepairAI } from "./intelligence-github-native-repair-runner.mjs";
import { createGithubNativeTask } from "./intelligence-github-native-task-queue.mjs";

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

test("root-cause review passes baseline failure evidence to the verifier and records causal outcome separately", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-causal-review-"));
  const oldRiskRoot = process.env.MEHRAN_RISK_REVIEW_ROOT;
  try {
    process.chdir(root);
    const stateRoot = join(root, "review_required");
    mkdirSync(stateRoot, { recursive: true });
    const id = "root-cause-" + "a".repeat(40);
    const baseSha = "b".repeat(40);
    const sourceSha256 = "c".repeat(64);
    const failureEvidence = {
      schemaVersion: 1, failureClass: "assertion", total: 2, failed: 1,
      signatureSha256: "d".repeat(64),
      frames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }]
    };
    const record = {
      schema_version: 1, id, status: "review_required",
      source: "github_native_root_cause_analysis", base_sha: baseSha,
      failure_code: "repository_tests_failed", test_target_path: "scripts/runtime.test.mjs",
      failure_evidence: failureEvidence,
      analysis: {
        classification: "source_defect", confidence: 0.95,
        candidate_targets: [{ path: "scripts/runtime.mjs", source_sha256: sourceSha256, evidence_lines: [42] }]
      },
      candidate_verifications: [{
        path: "scripts/runtime.mjs", outcome: "source_hash_and_line_provenance_verified",
        source_sha256: sourceSha256, evidence_lines: [42]
      }],
      patch_authorized: false, scope: { allowed_actions: [] }
    };
    writeFileSync(join(stateRoot, id + ".json"), JSON.stringify(record));
    const disposition = applyRootCauseReviewDisposition({
      root: stateRoot, rootCauseId: id, decision: "source_defect_confirmed",
      reviewer: "owner-reviewer", expectedBaseSha: baseSha,
      candidatePath: "scripts/runtime.mjs",
      rationale: "The exact candidate provenance and historical failure were reviewed.",
      attestationNonce: "123e4567-e89b-12d3-a456-426614174000"
    });
    const taskPath = join(root, "intelligence/github-native/tasks/queued", disposition.verification_task.id + ".json");
    const task = JSON.parse(readFileSync(taskPath, "utf8"));
    assert.deepEqual(task.payload.baselineFailureEvidence, failureEvidence);
    const causalVerification = {
      status: "causal_link_supported",
      reason: "same_failure_signature_reproduced_through_candidate_evidence_lines",
      signatureSha256: failureEvidence.signatureSha256,
      baselineCandidateFrames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }],
      replayCandidateFrames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }],
      semanticDefectConfirmed: false, patchAuthorized: false
    };
    const unverifiedHandoff = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: true,
      evidence: {
        verified: true, baseSha, rootCauseId: id,
        candidatePath: "scripts/runtime.mjs", testTargetPath: "scripts/runtime.test.mjs",
        verification: { status: "candidate_provenance_verified_test_failure_reproduced",
          sourceSha256, lineCount: 60, validUtf8: true },
        testVerification: { status: "test_failure_reproduced", checks: [
          { total: 2, passed: 1, failed: 1, failureClass: "assertion" }
        ] },
        causalVerification, sourceProvenanceVerified: false, testFailureStillReproduced: true
      }
    });
    assert.equal(unverifiedHandoff.repair_handoff.status, "not_eligible");
    const handoff = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: true,
      evidence: {
        verified: true, baseSha, rootCauseId: id,
        candidatePath: "scripts/runtime.mjs", testTargetPath: "scripts/runtime.test.mjs",
        verification: { status: "candidate_provenance_verified_test_failure_reproduced",
          sourceSha256, lineCount: 60, validUtf8: true },
        testVerification: { status: "test_failure_reproduced", checks: [
          { total: 2, passed: 1, failed: 1, failureClass: "assertion" }
        ] },
        causalVerification, sourceProvenanceVerified: true, testFailureStillReproduced: true
      }
    });
    const saved = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(saved.candidate_causal_verification.status, "causal_link_supported");
    assert.equal(saved.candidate_task_verification.causal_link_supported, true);
    assert.equal(saved.semantic_defect_confirmed, true);
    assert.equal(handoff.repair_handoff.status, "queued");
    assert.equal(saved.repair_handoff.mission_id, handoff.repair_handoff.mission_id);
    const repairMission = JSON.parse(readFileSync(saved.repair_handoff.queue_path, "utf8"));
    assert.equal(repairMission.mode, "bounded_app_repair");
    assert.equal(repairMission.scope.patch_target_path, "scripts/runtime.mjs");
    assert.deepEqual(repairMission.diagnostic_verification.targets, [{
      target_path: "scripts/runtime.mjs",
      finding_code: "root_cause_confirmed_source_defect",
      source_sha256: sourceSha256
    }]);
    assert.equal(isBoundedGithubNativeRepairMission(repairMission), true);
    assert.equal(isAllowedGithubNativeRepairTarget("scripts/runtime.mjs", "root_cause_confirmed_source_defect"), true);
    assert.equal(shouldUseGithubNativeRepairAI({ mission: repairMission }), true);
    assert.equal(repairMission.scope.ai_patch_allowed, true);
    assert.equal(repairMission.ai_required, true);
    assert.equal(repairMission.d1_required, false);
    assert.ok(repairMission.run_id.length <= 40);
    assert.ok(repairMission.scope.forbidden.includes("merge"));
    assert.ok(repairMission.scope.forbidden.includes("deployment"));
    assert.match(repairMission.objective, /scripts\/runtime\.test\.mjs/);
    const repeated = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: true,
      evidence: {
        verified: true, baseSha, rootCauseId: id,
        candidatePath: "scripts/runtime.mjs", testTargetPath: "scripts/runtime.test.mjs",
        verification: { status: "candidate_provenance_verified_test_failure_reproduced",
          sourceSha256, lineCount: 60, validUtf8: true },
        sourceProvenanceVerified: true,
        testVerification: { status: "test_failure_reproduced", checks: [
          { total: 2, passed: 1, failed: 1, failureClass: "assertion" }
        ] },
        causalVerification, testFailureStillReproduced: true
      }
    });
    assert.equal(repeated.repair_handoff.mission_id, handoff.repair_handoff.mission_id);
    assert.equal(saved.patch_authorized, false);
    assert.deepEqual(saved.scope.allowed_actions, []);
    const listed = listOperationalRiskReviews({ root: stateRoot });
    assert.equal(listed.records[0].candidate_causal_verification.status, "causal_link_supported");
  } finally {
    process.chdir(previous);
    if (oldRiskRoot === undefined) delete process.env.MEHRAN_RISK_REVIEW_ROOT;
    else process.env.MEHRAN_RISK_REVIEW_ROOT = oldRiskRoot;
    rmSync(root, { recursive: true, force: true });
  }
});


test("automatic same-SHA verification queues an AI-only repair proposal after exact causal replay", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-automatic-root-cause-handoff-"));
  const oldRiskRoot = process.env.MEHRAN_RISK_REVIEW_ROOT;
  try {
    process.chdir(root);
    const stateRoot = join(root, "review_required");
    mkdirSync(stateRoot, { recursive: true });
    const id = "root-cause-" + "f".repeat(40);
    const baseSha = "a".repeat(40);
    const sourceSha256 = "b".repeat(64);
    const failureEvidence = {
      schemaVersion: 1, failureClass: "assertion", total: 2, failed: 1,
      signatureSha256: "c".repeat(64),
      frames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }]
    };
    const record = {
      schema_version: 1, id, status: "automatic_verification_pending",
      source: "github_native_root_cause_analysis", base_sha: baseSha,
      failure_code: "repository_tests_failed", test_target_path: "scripts/runtime.test.mjs",
      failure_evidence: failureEvidence,
      automatic_candidate_path: "scripts/runtime.mjs",
      automatic_candidate_paths: ["scripts/runtime.mjs", "scripts/secondary-runtime.ts"],
      verification_task_id: "root-cause-verify-automatic",
      verification_tasks: [
        { candidate_path: "scripts/runtime.mjs", task_id: "root-cause-verify-automatic", status: "queued" },
        { candidate_path: "scripts/secondary-runtime.ts", task_id: "root-cause-verify-secondary", status: "queued" }
      ],
      analysis: {
        classification: "source_defect", confidence: 0.95,
        candidate_targets: [
          { path: "scripts/runtime.mjs", source_sha256: sourceSha256, evidence_lines: [42] },
          { path: "scripts/secondary-runtime.ts", source_sha256: "e".repeat(64), evidence_lines: [17] }
        ]
      },
      patch_authorized: false, scope: { allowed_actions: [] }
    };
    writeFileSync(join(stateRoot, id + ".json"), JSON.stringify(record));
    const task = createGithubNativeTask({
      id: record.verification_task_id,
      idempotency_key: "automatic-root-cause-verification-test",
      title: "Verify automatic root-cause candidate",
      objective: "Verify exact source provenance and reproduce the original test failure without changing source.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: id, candidatePath: "scripts/runtime.mjs",
        sourceSha256, evidenceLines: [42],
        testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "repository_tests_failed",
        baselineFailureEvidence: failureEvidence
      },
      base_sha: baseSha, max_attempts: 1
    });
    const evidence = {
      verified: true, baseSha, rootCauseId: id,
      candidatePath: "scripts/runtime.mjs", testTargetPath: "scripts/runtime.test.mjs",
      verification: {
        status: "candidate_provenance_verified_test_failure_reproduced",
        sourceSha256, lineCount: 60, validUtf8: true
      },
      sourceProvenanceVerified: true,
      testVerification: { status: "test_failure_reproduced", checks: [
        { total: 2, passed: 1, failed: 1, failureClass: "assertion" }
      ] },
      testFailureStillReproduced: true,
      causalVerification: {
        status: "causal_link_supported",
        reason: "same failure signature reproduced through candidate evidence lines",
        signatureSha256: failureEvidence.signatureSha256,
        baselineCandidateFrames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }],
        replayCandidateFrames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }]
      }
    };
    const result = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: true, evidence
    });
    const saved = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(result.repair_handoff.status, "queued");
    assert.equal(saved.status, "automatic_repair_queued");
    assert.equal(saved.semantic_defect_confirmed, true);
    assert.equal(saved.patch_authorized, false);
    assert.deepEqual(saved.scope.allowed_actions, []);
    const mission = JSON.parse(readFileSync(saved.repair_handoff.queue_path, "utf8"));
    assert.equal(mission.mode, "bounded_app_repair");
    assert.equal(mission.scope.patch_target_path, "scripts/runtime.mjs");
    assert.equal(mission.ai_required, true);
    assert.equal(mission.d1_required, false);
    assert.ok(mission.scope.forbidden.includes("merge"));
    assert.ok(mission.scope.forbidden.includes("deployment"));
    const repeated = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: true, evidence
    });
    assert.equal(repeated.repair_handoff.mission_id, result.repair_handoff.mission_id);
    const secondTask = createGithubNativeTask({
      id: "root-cause-verify-secondary",
      idempotency_key: "automatic-root-cause-verification-secondary",
      title: "Verify second automatic root-cause candidate",
      objective: "Verify the second candidate provenance and reproduce the original test failure without changing source.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: id, candidatePath: "scripts/secondary-runtime.ts",
        sourceSha256: "e".repeat(64), evidenceLines: [17],
        testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "repository_tests_failed",
        baselineFailureEvidence: failureEvidence
      },
      base_sha: baseSha, max_attempts: 1
    });
    const secondEvidence = {
      ...evidence, candidatePath: "scripts/secondary-runtime.ts",
      verification: { ...evidence.verification, sourceSha256: "e".repeat(64) }
    };
    const secondResult = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task: secondTask, success: true, evidence: secondEvidence
    });
    const afterSecond = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(secondResult.repair_handoff.status, "queued");
    assert.ok(afterSecond.candidate_repair_handoffs["scripts/runtime.mjs"].mission_id);
    assert.ok(afterSecond.candidate_repair_handoffs["scripts/secondary-runtime.ts"].mission_id);
    assert.equal(afterSecond.candidate_task_verifications["scripts/secondary-runtime.ts"].task_id,
      secondTask.id);
    assert.equal(afterSecond.verification_tasks.find(item => item.task_id === task.id).status, "completed");
    assert.equal(afterSecond.verification_tasks.find(item => item.task_id === secondTask.id).status, "completed");
  } finally {
    process.chdir(previous);
    if (oldRiskRoot === undefined) delete process.env.MEHRAN_RISK_REVIEW_ROOT;
    else process.env.MEHRAN_RISK_REVIEW_ROOT = oldRiskRoot;
    rmSync(root, { recursive: true, force: true });
  }
});


test("failed final automatic candidate verification closes the pending state into manual review", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-root-cause-finished-review-"));
  try {
    process.chdir(root);
    const stateRoot = join(root, "review_required");
    mkdirSync(stateRoot, { recursive: true });
    const id = "root-cause-" + "9".repeat(40);
    const baseSha = "a".repeat(40);
    const sourceSha256 = "b".repeat(64);
    const failureEvidence = {
      schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
      signatureSha256: "c".repeat(64),
      frames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }]
    };
    const task = createGithubNativeTask({
      id: "root-cause-verify-final-failure",
      idempotency_key: "root-cause-verify-final-failure-key",
      title: "Verify final root-cause candidate",
      objective: "Verify source provenance and reproduce the exact failing test.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: id, candidatePath: "scripts/runtime.mjs", sourceSha256,
        evidenceLines: [42], testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "repository_tests_failed"
      },
      base_sha: baseSha, max_attempts: 1
    });
    writeFileSync(join(stateRoot, id + ".json"), JSON.stringify({
      schema_version: 1, id, status: "automatic_verification_pending",
      mode: "automatic_read_only_verification",
      source: "github_native_root_cause_analysis", base_sha: baseSha,
      failure_code: "repository_tests_failed", test_target_path: "scripts/runtime.test.mjs",
      failure_evidence: failureEvidence,
      automatic_candidate_path: "scripts/runtime.mjs",
      automatic_candidate_paths: ["scripts/runtime.mjs"],
      verification_task_id: task.id,
      verification_tasks: [{ candidate_path: "scripts/runtime.mjs", task_id: task.id, status: "queued" }],
      automatic_verification: { status: "queued", candidates: [
        { candidate_path: "scripts/runtime.mjs", task_id: task.id, status: "queued" }
      ] },
      analysis: { classification: "source_defect", confidence: 0.95,
        candidate_targets: [{ path: "scripts/runtime.mjs", source_sha256: sourceSha256, evidence_lines: [42] }] },
      patch_authorized: false, scope: { allowed_actions: [] }
    }));
    const result = persistRootCauseCandidateVerificationResult({
      root: stateRoot, task, success: false,
      evidence: {
        verified: true, baseSha, rootCauseId: id,
        candidatePath: "scripts/runtime.mjs", testTargetPath: "scripts/runtime.test.mjs",
        verification: { status: "candidate_source_hash_mismatch", sourceSha256: "d".repeat(64), lineCount: 60, validUtf8: true },
        testVerification: { status: "inconclusive", checks: [] },
        causalVerification: { status: "inconclusive", reason: "source_provenance_failed" },
        sourceProvenanceVerified: false, testFailureStillReproduced: false
      }
    });
    const saved = JSON.parse(readFileSync(join(stateRoot, id + ".json"), "utf8"));
    assert.equal(result.success, true);
    assert.equal(saved.status, "review_required");
    assert.equal(saved.mode, "manual_review");
    assert.equal(saved.automatic_verification.status, "completed");
    assert.equal(saved.automatic_verification.candidates[0].status, "failed");
    assert.equal(saved.verification_tasks[0].status, "failed");
    assert.equal(saved.patch_authorized, false);
    assert.deepEqual(saved.scope.allowed_actions, []);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});
