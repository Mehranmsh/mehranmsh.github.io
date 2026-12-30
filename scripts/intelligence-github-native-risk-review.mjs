/**
 * Persist operational risks as durable human-review records.
 *
 * This lane never repairs or executes a risk. It records exact diagnostic
 * provenance on the GitHub-native state branch for later human disposition.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import { isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";
import { createGithubNativeTask, enqueueGithubNativeTask } from "./intelligence-github-native-task-queue.mjs";
import { buildGithubNativeSelfRepairMission, enqueueGithubNativeMission, listGithubNativeMissions } from "./intelligence-github-native-queue.mjs";
import { validateRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";

const SHA = /^[a-f0-9]{40}$/;
const CODE = /^[a-z0-9_:-]{1,100}$/;
const REVIEW_STATUSES = new Set(["review_required", "automatic_verification_pending", "automatic_repair_queued", "acknowledged", "accepted_risk", "mitigated", "dismissed", "resolved", "source_defect_confirmed", "candidate_rejected", "needs_more_evidence"]);

function stableRiskId(code, path) {
  return "risk-" + createHash("sha256").update(code + "\n" + path).digest("hex").slice(0, 32);
}

export function buildOperationalRiskReviewRecords({ baseSha, operationalRisks = [], observedAt = new Date().toISOString() } = {}) {
  if (!SHA.test(String(baseSha || ""))) throw new TypeError("invalid_diagnostic_base_sha");
  if (!Array.isArray(operationalRisks)) throw new TypeError("operational_risks_must_be_array");
  if (!Number.isFinite(Date.parse(observedAt))) throw new TypeError("invalid_observed_at");
  const records = [];
  const seen = new Set();
  for (const risk of operationalRisks) {
    const code = risk?.code;
    const path = risk?.path;
    if (!CODE.test(String(code || "")) || typeof path !== "string" || !path.trim() || path.length > 240 || path.startsWith("/") || path.split(/[\\/]/).includes("..")) continue;
    const id = stableRiskId(code, path);
    if (seen.has(id)) continue;
    seen.add(id);
    records.push({
      schema_version: 1,
      id,
      status: "review_required",
      risk_code: code,
      source_path: path,
      first_seen_at: observedAt,
      last_seen_at: observedAt,
      occurrences: 1,
      latest_base_sha: baseSha,
      evidence: [{
        base_sha: baseSha,
        observed_at: observedAt,
        confirmed_d1_use: risk.confirmedD1Use === true,
        scheduling_disabled: risk.schedulingDisabled === true,
        trigger_activation_unknown: risk.triggerActivationUnknown === true,
        schedule: Array.isArray(risk.schedule)
          ? risk.schedule.filter(value => typeof value === "string").slice(0, 16).map(value => value.slice(0, 80))
          : [],
        handler_modes: Array.isArray(risk.handlerModes)
          ? risk.handlerModes.filter(value => value && typeof value === "object" && !Array.isArray(value)).slice(0, 16).map(value => ({
              cron: String(value.cron || "").slice(0, 80),
              handler_mode: String(value.handlerMode || "").slice(0, 80)
            }))
          : [],
        detail: String(risk.detail || "").slice(0, 500)
      }]
    });
  }
  return records;
}

function ensureSafeDirectory(directory) {
  const absolute = resolve(directory);
  const parts = relative(resolve(sep), absolute).split(sep).filter(Boolean);
  let current = resolve(sep);
  for (const part of parts) {
    current = join(current, part);
    let stat = null;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      mkdirSync(current);
    }
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      throw new Error("unsafe_review_state_directory");
    }
  }
}

const DISPOSITION_RULES = Object.freeze({
  acknowledged: { from: ["review_required"] },
  accepted_risk: { from: ["review_required", "acknowledged"] },
  mitigated: { from: ["review_required", "acknowledged"] },
  dismissed: { from: ["review_required", "acknowledged"] },
  resolved: { from: ["acknowledged", "accepted_risk", "mitigated"] }
});

export function applyOperationalRiskDisposition({ root = "intelligence/github-native/review_required", riskId, decision, reviewer, expectedBaseSha, rationale, attestationNonce, reviewedAt = new Date().toISOString() } = {}) {
  if (typeof riskId !== "string" || !/^risk-[a-f0-9]{32}$/.test(riskId)) throw new TypeError("invalid_risk_id");
  if (typeof reviewer !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,133}$/.test(reviewer)) throw new TypeError("invalid_reviewer");
  if (!SHA.test(String(expectedBaseSha || ""))) throw new TypeError("expected_base_sha_required");
  if (!Number.isFinite(Date.parse(reviewedAt))) throw new TypeError("invalid_reviewed_at");
  const rule = DISPOSITION_RULES[decision];
  if (!rule) throw new TypeError("invalid_review_decision");
  if (typeof rationale !== "string" || rationale.trim().length < 8 || rationale.length > 1000) throw new TypeError("review_rationale_required");
  if (attestationNonce !== undefined && (typeof attestationNonce !== "string" || !/^[0-9a-fA-F-]{36}$/.test(attestationNonce))) throw new TypeError("invalid_attestation_nonce");
  ensureSafeDirectory(root);
  const path = join(root, riskId + ".json");
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("unsafe_review_state_record");
  const existing = JSON.parse(readFileSync(path, "utf8"));
  if (!existing || existing.id !== riskId || !REVIEW_STATUSES.has(existing.status)) throw new Error("review_record_identity_mismatch");
  if (existing.latest_base_sha !== expectedBaseSha) throw new Error("stale_review_record_base_sha");
  const usedNonces = Array.isArray(existing.used_attestation_nonces) ? existing.used_attestation_nonces : [];
  if (attestationNonce && usedNonces.includes(attestationNonce)) throw new Error("risk_review_attestation_replayed");
  if (!rule.from.includes(existing.status)) throw new Error("invalid_review_status_transition:" + existing.status + "->" + decision);
  const history = Array.isArray(existing.review_history) ? existing.review_history : [];
  const note = rationale.trim();
  const auditEntry = { from: existing.status, to: decision, reviewer, rationale: note, reviewed_at: reviewedAt,
    ...(attestationNonce ? { attestation_nonce: attestationNonce } : {}) };
  const next = { ...existing, status: decision, reviewed_at: reviewedAt, reviewed_by: reviewer, review_rationale: note,
    ...(attestationNonce ? { used_attestation_nonces: [...usedNonces, attestationNonce] } : {}),
    review_history: [...history, auditEntry].slice(-30) };
  const temporary = path + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
  renameSync(temporary, path);
  return { success: true, id: riskId, status: decision, reviewed_by: reviewer, reviewed_at: reviewedAt };
}

export function verifyRootCauseCandidateEvidence({
  root = "intelligence/github-native/review_required",
  checkoutRoot = process.cwd(),
  rootCauseId,
  currentBaseSha,
  verifiedAt = new Date().toISOString()
} = {}) {
  if (typeof rootCauseId !== "string" || !/^root-cause-[a-f0-9]{40}$/.test(rootCauseId)) {
    throw new TypeError("invalid_root_cause_review_id");
  }
  if (!SHA.test(String(currentBaseSha || ""))) throw new TypeError("current_checkout_sha_required");
  if (!Number.isFinite(Date.parse(verifiedAt))) throw new TypeError("invalid_verified_at");
  ensureSafeDirectory(root);
  const recordPath = join(root, rootCauseId + ".json");
  const recordStat = lstatSync(recordPath);
  if (recordStat.isSymbolicLink() || !recordStat.isFile()) throw new Error("unsafe_review_state_record");
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  if (!record || record.id !== rootCauseId || record.source !== "github_native_root_cause_analysis") {
    throw new Error("root_cause_review_record_identity_mismatch");
  }
  if (record.base_sha !== currentBaseSha) {
    return { success: false, code: "stale_root_cause_checkout_sha", expected_base_sha: record.base_sha, current_base_sha: currentBaseSha };
  }
  const candidates = Array.isArray(record.analysis?.candidate_targets) ? record.analysis.candidate_targets : [];
  if (!candidates.length) return { success: false, code: "root_cause_review_has_no_candidates" };
  const checkout = realpathSync(resolve(checkoutRoot));
  const verifications = [];
  for (const candidate of candidates) {
    const candidatePath = candidate?.path;
    if (typeof candidatePath !== "string" || !isAllowedInspectionPath(candidatePath) ||
        candidatePath.startsWith("/") || candidatePath.split(/[\\\\/]/).some(part => !part || part === "." || part === "..")) {
      verifications.push({ path: candidatePath || null, outcome: "rejected_unsafe_candidate_path" });
      continue;
    }
    let current = checkout;
    let unsafe = false;
    const parts = candidatePath.split("/");
    for (let index = 0; index < parts.length; index += 1) {
      current = join(current, parts[index]);
      let stat;
      try { stat = lstatSync(current); }
      catch (error) {
        if (error?.code === "ENOENT") { unsafe = true; break; }
        throw error;
      }
      if (stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) {
        unsafe = true;
        break;
      }
    }
    if (unsafe) {
      verifications.push({ path: candidatePath, outcome: "rejected_missing_or_unsafe_source" });
      continue;
    }
    const realFile = realpathSync(current);
    const rel = relative(checkout, realFile);
    if (!rel || rel.startsWith(".." + sep) || rel === ".." || resolve(rel) === resolve(sep)) {
      verifications.push({ path: candidatePath, outcome: "rejected_source_outside_checkout" });
      continue;
    }
    const bytes = readFileSync(realFile);
    const actualSha256 = createHash("sha256").update(bytes).digest("hex");
    const text = bytes.toString("utf8");
    const lineCount = text.length ? text.split(/\r?\n/).length : 0;
    const evidenceLines = Array.isArray(candidate.evidence_lines) ? candidate.evidence_lines : [];
    if (actualSha256 !== candidate.source_sha256) {
      verifications.push({ path: candidatePath, outcome: "source_hash_mismatch", expected_sha256: candidate.source_sha256, actual_sha256: actualSha256 });
    } else if (!evidenceLines.length || !evidenceLines.every(line => Number.isSafeInteger(line) && line >= 1 && line <= lineCount)) {
      verifications.push({ path: candidatePath, outcome: "evidence_line_out_of_range", actual_sha256: actualSha256, line_count: lineCount });
    } else {
      verifications.push({
        path: candidatePath, outcome: "source_hash_and_line_provenance_verified",
        source_sha256: actualSha256, evidence_lines: [...evidenceLines], line_count: lineCount
      });
    }
  }
  const next = {
    ...record,
    candidate_verifications: verifications,
    candidate_evidence_verified_at: verifiedAt,
    semantic_defect_confirmed: false,
    patch_authorized: false,
    scope: { ...(record.scope && typeof record.scope === "object" ? record.scope : {}), allowed_actions: [] }
  };
  const temporary = recordPath + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
  renameSync(temporary, recordPath);
  const verified = verifications.filter(item => item.outcome === "source_hash_and_line_provenance_verified").length;
  return {
    success: true, id: rootCauseId, verified_candidates: verified,
    total_candidates: verifications.length, verifications,
    semantic_defect_confirmed: false, patch_authorized: false, allowed_actions: []
  };
}

const ROOT_CAUSE_DECISIONS = Object.freeze({
  source_defect_confirmed: "A reviewer confirms this candidate merits deterministic source verification; this is not patch authorization.",
  candidate_rejected: "A reviewer rejects this candidate for the recorded evidence.",
  needs_more_evidence: "A reviewer requires additional evidence before deciding."
});

export function persistRootCauseCandidateVerificationResult({
  root = process.env.MEHRAN_RISK_REVIEW_ROOT || "intelligence/github-native/review_required",
  task,
  success,
  evidence,
  recordedAt = new Date().toISOString()
} = {}) {
  const payload = task?.payload;
  if (task?.action_type !== "verify_root_cause_candidate" ||
      !/^root-cause-[a-f0-9]{40}$/.test(payload?.rootCauseId || "") ||
      !SHA.test(String(task?.base_sha || "")) ||
      typeof success !== "boolean" ||
      evidence?.verified !== true || evidence?.baseSha !== task.base_sha ||
      evidence?.rootCauseId !== payload.rootCauseId ||
      evidence?.candidatePath !== payload.candidatePath ||
      evidence?.testTargetPath !== payload.testTargetPath ||
      typeof evidence?.verification?.status !== "string" ||
      !Number.isFinite(Date.parse(recordedAt))) {
    throw new TypeError("invalid_root_cause_candidate_task_result");
  }
  ensureSafeDirectory(root);
  const recordPath = join(root, payload.rootCauseId + ".json");
  const stat = lstatSync(recordPath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("unsafe_review_state_record");
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const automaticVerificationEntry = Array.isArray(record?.verification_tasks)
    ? record.verification_tasks.find(item => item?.candidate_path === payload.candidatePath &&
        item?.task_id === task.id)
    : null;
  const automaticVerification = !!automaticVerificationEntry &&
    ["queued", "leased", "completed", "failed", "enqueue_failed"].includes(automaticVerificationEntry.status);
  const legacyAutomaticVerification = ["automatic_verification_pending", "automatic_repair_queued"].includes(record?.status) &&
    record?.automatic_candidate_path === payload.candidatePath &&
    record?.verification_task_id === task.id;
  const humanConfirmedVerification = record?.status === "source_defect_confirmed" &&
    record?.reviewed_candidate_path === payload.candidatePath;
  if (!record || record.id !== payload.rootCauseId ||
      record.source !== "github_native_root_cause_analysis" ||
      (!automaticVerification && !legacyAutomaticVerification && !humanConfirmedVerification) ||
      record.base_sha !== task.base_sha) {
    throw new Error("root_cause_task_result_record_identity_mismatch");
  }
  if (payload.baselineFailureEvidence &&
      JSON.stringify(payload.baselineFailureEvidence) !== JSON.stringify(record.failure_evidence)) {
    throw new Error("root_cause_baseline_failure_evidence_mismatch");
  }
  const candidate = Array.isArray(record.analysis?.candidate_targets)
    ? record.analysis.candidate_targets.find(item => item?.path === payload.candidatePath) : null;
  if (!candidate || candidate.source_sha256 !== payload.sourceSha256 ||
      JSON.stringify(candidate.evidence_lines) !== JSON.stringify(payload.evidenceLines) ||
      record.test_target_path !== payload.testTargetPath ||
      record.failure_code !== payload.failureCode) {
    throw new Error("root_cause_task_result_candidate_mismatch");
  }
  const causalVerification = evidence.causalVerification || {
    status: "inconclusive", reason: "causal_verification_not_supplied"
  };
  if (!["causal_link_supported", "inconclusive", "test_failure_not_reproduced"].includes(causalVerification.status)) {
    throw new TypeError("invalid_root_cause_causal_verification_status");
  }
  const testVerification = evidence.testVerification || null;
  const testStatus = testVerification?.status || null;
  if (testStatus !== null && !["test_failure_reproduced", "not_reproduced", "inconclusive"].includes(testStatus)) {
    throw new TypeError("invalid_root_cause_task_test_status");
  }
  const check = Array.isArray(testVerification?.checks) ? testVerification.checks[0] : null;
  const verification = {
    task_id: task.id,
    base_sha: task.base_sha,
    outcome: evidence.verification.status,
    reason: typeof evidence.verification.reason === "string" ? evidence.verification.reason.slice(0, 180) : null,
    success,
    source_sha256: evidence.verification.sourceSha256 || null,
    expected_source_sha256: payload.sourceSha256,
    evidence_lines: [...payload.evidenceLines],
    line_count: Number.isSafeInteger(evidence.verification.lineCount) ? evidence.verification.lineCount : null,
    valid_utf8: evidence.verification.validUtf8 === true,
    test_status: testStatus,
    test_failure_still_reproduced: evidence.testFailureStillReproduced === true,
    causal_verification: causalVerification,
    causal_link_supported: causalVerification.status === "causal_link_supported",
    test_total: Number.isSafeInteger(check?.total) ? check.total : null,
    test_passed: Number.isSafeInteger(check?.passed) ? check.passed : null,
    test_failed: Number.isSafeInteger(check?.failed) ? check.failed : null,
    test_failure_class: typeof check?.failureClass === "string" ? check.failureClass : null,
    recorded_at: recordedAt
  };
  const history = Array.isArray(record.candidate_task_verification_history)
    ? record.candidate_task_verification_history : [];
  const existingIndex = history.findIndex(item => item?.task_id === task.id);
  if (existingIndex >= 0) history[existingIndex] = verification;
  else history.push(verification);

  // A human-reviewed or automatically admitted high-confidence source
  // candidate may enter the repair planner only after same-SHA provenance,
  // exact failing-test replay, and causal-link checks pass. This creates a
  // bounded proposal mission, never a direct patch.
  const repairHandoffEligible = success === true &&
    evidence.verified === true &&
    evidence.sourceProvenanceVerified === true &&
    verification.outcome === "candidate_provenance_verified_test_failure_reproduced" &&
    verification.source_sha256 === payload.sourceSha256 &&
    verification.expected_source_sha256 === payload.sourceSha256 &&
    verification.line_count > 0 &&
    verification.valid_utf8 === true &&
    testStatus === "test_failure_reproduced" &&
    evidence.testFailureStillReproduced === true &&
    Number.isSafeInteger(check?.total) && check.total > 0 &&
    Number.isSafeInteger(check?.failed) && check.failed > 0 &&
    causalVerification.status === "causal_link_supported" &&
    record.analysis?.classification === "source_defect" &&
    Number(record.analysis?.confidence) >= 0.8 &&
    (record.reviewed_candidate_path === payload.candidatePath ||
      record.automatic_candidate_path === payload.candidatePath ||
      (Array.isArray(record.automatic_candidate_paths) && record.automatic_candidate_paths.includes(payload.candidatePath))) &&
    /^[a-f0-9]{64}$/.test(record.failure_evidence?.signatureSha256 || "");
  const candidateHandoffs = record.candidate_repair_handoffs &&
    typeof record.candidate_repair_handoffs === "object" && !Array.isArray(record.candidate_repair_handoffs)
    ? { ...record.candidate_repair_handoffs } : {};
  let repairHandoff = (automaticVerification || legacyAutomaticVerification)
    ? (candidateHandoffs[payload.candidatePath] ||
      (record.automatic_candidate_path === payload.candidatePath ? record.repair_handoff : null) || null)
    : (record.repair_handoff || candidateHandoffs[payload.candidatePath] || null);
  if (repairHandoffEligible && !repairHandoff?.mission_id) {
    const findingCode = "root_cause_confirmed_source_defect";
    const handoffDigest = createHash("sha256").update(JSON.stringify({
      rootCauseId: payload.rootCauseId, baseSha: task.base_sha,
      candidatePath: payload.candidatePath, sourceSha256: payload.sourceSha256,
      evidenceLines: payload.evidenceLines, testTargetPath: payload.testTargetPath,
      failureCode: payload.failureCode,
      failureSignature: record.failure_evidence.signatureSha256
    })).digest("hex");
    const diagnosticVerification = {
      status: "confirmed",
      verification_method: "same_sha_source_identity",
      base_sha: task.base_sha,
      target_path: payload.candidatePath,
      finding_code: findingCode,
      digest: handoffDigest,
      targets: [{
        target_path: payload.candidatePath,
        finding_code: findingCode,
        source_sha256: payload.sourceSha256
      }]
    };
    const detail = (
      "Human-confirmed root cause " + payload.rootCauseId +
      "; same-SHA source hash and evidence lines verified; causal replay matched the original failure signature; " +
      "the exact failing test " + payload.testTargetPath + " still reproduces. " +
      "Source SHA-256 " + payload.sourceSha256 +
      "; evidence lines " + payload.evidenceLines.join(", ") +
      "; failure signature " + record.failure_evidence.signatureSha256 + "."
    ).slice(0, 700);
    const built = buildGithubNativeSelfRepairMission({
      baseSha: task.base_sha,
      runId: task.id,
      diagnosticVerification,
      findings: [{
        code: findingCode,
        failureCode: findingCode,
        targetPath: payload.candidatePath,
        severity: "high",
        detail
      }]
    });
    const mission = built?.mission;
    if (!built?.skipped && mission?.mode === "bounded_app_repair" &&
        mission.scope?.patch_target_path === payload.candidatePath &&
        mission.scope?.ai_patch_allowed === true) {
      const missionId = "root-cause-repair-" + handoffDigest.slice(0, 32);
      const existingMission = ["queued", "awaiting_merge", "completed", "failed", "review_required"]
        .flatMap(status => listGithubNativeMissions(status))
        .find(entry => entry.mission?.id === missionId);
      if (existingMission) {
        repairHandoff = {
          status: existingMission.mission.status || "already_queued",
          mission_id: missionId,
          base_sha: task.base_sha,
          target_path: payload.candidatePath,
          queue_path: existingMission.path,
          idempotent_reuse: true
        };
      } else {
        mission.id = missionId;
        mission.created_at = recordedAt;
        mission.run_id = task.id.slice(0, 40);
        const queued = enqueueGithubNativeMission(mission);
        repairHandoff = {
          status: "queued",
          mission_id: missionId,
          base_sha: task.base_sha,
          target_path: payload.candidatePath,
          queue_path: queued.path,
          idempotent_reuse: false
        };
      }
    } else {
      repairHandoff = {
        status: "manual_review",
        reason: built?.reason || "candidate_not_eligible_for_bounded_patch_lane",
        base_sha: task.base_sha,
        target_path: payload.candidatePath
      };
    }
  } else if (!repairHandoff) {
    repairHandoff = {
      status: "not_eligible",
      reason: !repairHandoffEligible
        ? "source_provenance_test_replay_and_causal_link_must_all_be_confirmed"
        : "repair_handoff_already_recorded"
    };
  }
  const semanticDefectConfirmed = repairHandoffEligible;
  candidateHandoffs[payload.candidatePath] = repairHandoff;
  const candidateTaskVerifications = record.candidate_task_verifications &&
    typeof record.candidate_task_verifications === "object" && !Array.isArray(record.candidate_task_verifications)
    ? { ...record.candidate_task_verifications } : {};
  candidateTaskVerifications[payload.candidatePath] = verification;
  const verificationTasks = Array.isArray(record.verification_tasks)
    ? record.verification_tasks.map(item => item?.task_id === task.id &&
        item?.candidate_path === payload.candidatePath
      ? { ...item, status: success ? "completed" : "failed", completed_at: recordedAt }
      : item)
    : record.verification_tasks;
  const automaticVerificationActive = automaticVerification || legacyAutomaticVerification;
  const pendingVerificationTasks = Array.isArray(verificationTasks) &&
    verificationTasks.some(item => ["queued", "leased"].includes(String(item?.status || "")));
  const automaticRepairQueued = automaticVerificationActive &&
    Object.values(candidateHandoffs).some(item => typeof item?.mission_id === "string" &&
      !["manual_review", "failed", "review_required", "not_eligible"].includes(String(item?.status || "")));
  const automaticVerificationFinished = automaticVerificationActive &&
    !pendingVerificationTasks && !automaticRepairQueued;
  const nextAutomaticVerificationStatus = automaticRepairQueued ? "repair_queued" :
    pendingVerificationTasks ? "queued" : "completed";
  const next = {
    ...record,
    ...(automaticVerificationActive ? {
      status: automaticRepairQueued ? "automatic_repair_queued" :
        pendingVerificationTasks ? "automatic_verification_pending" : "review_required",
      mode: automaticRepairQueued ? "automatic_repair_queued" :
        pendingVerificationTasks ? "automatic_read_only_verification" : "manual_review",
      ...(record.automatic_verification && typeof record.automatic_verification === "object"
        ? { automatic_verification: {
            ...record.automatic_verification,
            status: nextAutomaticVerificationStatus,
            ...(Array.isArray(verificationTasks) ? {
              candidates: verificationTasks.map(item => ({ ...item }))
            } : {}),
            ...(automaticVerificationFinished ? { completed_at: recordedAt } : {})
          } }
        : {})
    } : {}),
    candidate_task_verification: verification,
    candidate_task_verifications: candidateTaskVerifications,
    ...(Array.isArray(verificationTasks) ? { verification_tasks: verificationTasks } : {}),
    candidate_causal_verification: causalVerification,
    candidate_task_verification_history: history.slice(-10),
    semantic_defect_confirmed: record.semantic_defect_confirmed === true || semanticDefectConfirmed,
    candidate_repair_handoffs: candidateHandoffs,
    ...(record.reviewed_candidate_path === payload.candidatePath ||
      record.automatic_candidate_path === payload.candidatePath || !record.repair_handoff
      ? { repair_handoff: repairHandoff } : {}),
    patch_authorized: false,
    scope: { ...(record.scope && typeof record.scope === "object" ? record.scope : {}), allowed_actions: [] }
  };
  const temporary = recordPath + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
  renameSync(temporary, recordPath);
  return {
    success: true, id: payload.rootCauseId, task_id: task.id,
    outcome: verification.outcome, test_status: testStatus,
    semantic_defect_confirmed: semanticDefectConfirmed,
    repair_handoff: repairHandoff,
    patch_authorized: false, allowed_actions: []
  };
}

export function applyRootCauseReviewDisposition({
  root = "intelligence/github-native/review_required",
  rootCauseId,
  decision,
  reviewer,
  expectedBaseSha,
  candidatePath,
  rationale,
  attestationNonce,
  reviewedAt = new Date().toISOString()
} = {}) {
  if (typeof rootCauseId !== "string" || !/^root-cause-[a-f0-9]{40}$/.test(rootCauseId)) {
    throw new TypeError("invalid_root_cause_review_id");
  }
  if (typeof reviewer !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,133}$/.test(reviewer)) {
    throw new TypeError("invalid_reviewer");
  }
  if (!SHA.test(String(expectedBaseSha || ""))) throw new TypeError("expected_base_sha_required");
  if (!Number.isFinite(Date.parse(reviewedAt))) throw new TypeError("invalid_reviewed_at");
  if (!Object.hasOwn(ROOT_CAUSE_DECISIONS, decision)) throw new TypeError("invalid_root_cause_review_decision");
  if (typeof candidatePath !== "string" || !candidatePath.trim() || candidatePath.length > 240 ||
      candidatePath.startsWith("/") || candidatePath.split(/[\\\\/]/).includes("..")) {
    throw new TypeError("invalid_root_cause_candidate_path");
  }
  if (typeof rationale !== "string" || rationale.trim().length < 8 || rationale.length > 1000) {
    throw new TypeError("review_rationale_required");
  }
  if (typeof attestationNonce !== "string" || !/^[0-9a-fA-F-]{36}$/.test(attestationNonce)) {
    throw new TypeError("root_cause_review_attestation_nonce_required");
  }
  ensureSafeDirectory(root);
  const path = join(root, rootCauseId + ".json");
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("unsafe_review_state_record");
  const existing = JSON.parse(readFileSync(path, "utf8"));
  if (!existing || existing.id !== rootCauseId ||
      existing.source !== "github_native_root_cause_analysis" ||
      !REVIEW_STATUSES.has(existing.status)) {
    throw new Error("root_cause_review_record_identity_mismatch");
  }
  if (existing.base_sha !== expectedBaseSha) throw new Error("stale_root_cause_review_base_sha");
  if (existing.status !== "review_required" && existing.status !== "needs_more_evidence") {
    throw new Error("invalid_root_cause_review_status_transition:" + existing.status);
  }
  const candidates = Array.isArray(existing.analysis?.candidate_targets) ? existing.analysis.candidate_targets : [];
  if (!candidates.some(target => target?.path === candidatePath)) {
    throw new Error("root_cause_candidate_not_in_record");
  }
  let verificationTask = null;
  if (decision === "source_defect_confirmed") {
    if (existing.analysis?.classification !== "source_defect") {
      throw new Error("root_cause_analysis_did_not_classify_source_defect");
    }
    const candidate = candidates.find(target => target?.path === candidatePath);
    const provenanceVerified = Array.isArray(existing.candidate_verifications) &&
      existing.candidate_verifications.some(item =>
        item?.path === candidatePath &&
        item.outcome === "source_hash_and_line_provenance_verified" &&
        item.source_sha256 === candidate?.source_sha256 &&
        Array.isArray(item.evidence_lines) &&
        JSON.stringify(item.evidence_lines) === JSON.stringify(candidate?.evidence_lines));
    if (!provenanceVerified) throw new Error("root_cause_candidate_provenance_not_verified");
    if (!["isolated_repair_tests_failed", "repository_tests_failed"].includes(existing.failure_code) ||
        typeof existing.test_target_path !== "string") {
      throw new Error("root_cause_failure_context_missing");
    }
    if (!validateRootCauseFailureEvidence(existing.failure_evidence)) {
      throw new Error("root_cause_baseline_failure_evidence_missing");
    }
    const taskDigest = createHash("sha256")
      .update(rootCauseId + "\n" + candidatePath + "\n" + expectedBaseSha).digest("hex");
    verificationTask = createGithubNativeTask({
      id: "root-cause-verify-" + taskDigest.slice(0, 40),
      idempotency_key: "root-cause-verification:" + taskDigest,
      title: "Verify confirmed root-cause candidate provenance",
      objective: "Recheck candidate provenance and compare the identical reproduced failure trace against the original failure; this task cannot infer semantics or patch code.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId, candidatePath,
        sourceSha256: candidate.source_sha256,
        evidenceLines: [...candidate.evidence_lines],
        testTargetPath: existing.test_target_path,
        failureCode: existing.failure_code,
        baselineFailureEvidence: existing.failure_evidence
      },
      base_sha: expectedBaseSha,
      max_attempts: 1
    });
  }
  const usedNonces = Array.isArray(existing.used_attestation_nonces) ? existing.used_attestation_nonces : [];
  if (usedNonces.includes(attestationNonce)) throw new Error("root_cause_review_attestation_replayed");
  const verificationTaskEnqueue = verificationTask ? enqueueGithubNativeTask(verificationTask) : null;
  const history = Array.isArray(existing.review_history) ? existing.review_history : [];
  const note = rationale.trim();
  const auditEntry = {
    from: existing.status, to: decision, reviewer, candidate_path: candidatePath,
    rationale: note, reviewed_at: reviewedAt, attestation_nonce: attestationNonce
  };
  const next = {
    ...existing,
    status: decision,
    reviewed_at: reviewedAt,
    reviewed_by: reviewer,
    review_rationale: note,
    reviewed_candidate_path: candidatePath,
    used_attestation_nonces: [...usedNonces, attestationNonce],
    review_history: [...history, auditEntry].slice(-30),
    patch_authorized: false,
    ...(verificationTaskEnqueue ? { verification_task_id: verificationTask.id, verification_task_enqueue_status: verificationTaskEnqueue.status } : {}),
    scope: { ...(existing.scope && typeof existing.scope === "object" ? existing.scope : {}), allowed_actions: [] }
  };
  const temporary = path + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
  renameSync(temporary, path);
  return {
    success: true, id: rootCauseId, status: decision, candidate_path: candidatePath,
    patch_authorized: false, allowed_actions: [], reviewed_by: reviewer, reviewed_at: reviewedAt,
    ...(verificationTaskEnqueue ? {
      verification_task: { id: verificationTask.id, action_type: verificationTask.action_type, base_sha: verificationTask.base_sha, requires_ai: false, requires_d1: false },
      verification_task_enqueue: verificationTaskEnqueue
    } : {})
  };
}

export function listOperationalRiskReviews({ root = "intelligence/github-native/review_required" } = {}) {
  ensureSafeDirectory(root);
  const entries = readdirSync(root, { withFileTypes: true });
  const records = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error("unsafe_review_state_record:" + entry.name);
    const record = JSON.parse(readFileSync(join(root, entry.name), "utf8"));
    if (!record || typeof record.id !== "string" || !REVIEW_STATUSES.has(record.status) || entry.name !== record.id + ".json") {
      throw new Error("invalid_review_record:" + entry.name);
    }
    records.push({
      id: record.id, status: record.status,
      review_type: record.source === "github_native_root_cause_analysis" ? "root_cause_analysis" : "operational_risk",
      risk_code: record.risk_code || null,
      source_path: record.source_path || record.test_target_path || null,
      latest_base_sha: record.latest_base_sha || record.base_sha || null,
      occurrences: Number.isSafeInteger(record.occurrences) ? record.occurrences : 1,
      last_seen_at: record.last_seen_at || record.observed_at || null,
      analysis_summary: record.analysis?.summary || null,
      candidate_targets: Array.isArray(record.analysis?.candidate_targets)
        ? record.analysis.candidate_targets.map(target => target.path).filter(path => typeof path === "string")
        : [],
      repair_disposition: record.analysis?.repair_disposition || null,
      candidate_verifications: Array.isArray(record.candidate_verifications) ? record.candidate_verifications : [],
      candidate_evidence_verified_at: record.candidate_evidence_verified_at || null,
      candidate_task_verification: record.candidate_task_verification || null,
      candidate_causal_verification: record.candidate_causal_verification || null,
      semantic_defect_confirmed: record.semantic_defect_confirmed === true,
      verification_task_id: record.verification_task_id || null,
      verification_task_enqueue_status: record.verification_task_enqueue_status || null,
      patch_authorized: record.patch_authorized === true
    });
  }
  records.sort((a, b) => a.status.localeCompare(b.status) || a.id.localeCompare(b.id));
  return { success: true, count: records.length, records };
}

export function persistOperationalRiskReviewRecords({ reportPath, root = "intelligence/github-native/review_required", now = new Date().toISOString() } = {}) {
  if (typeof reportPath !== "string" || !reportPath) throw new TypeError("diagnostic_report_path_required");
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const diagnostics = report?.diagnostics && typeof report.diagnostics === "object" ? report.diagnostics : report;
  const baseSha = report?.baseSha || diagnostics?.baseSha;
  const records = buildOperationalRiskReviewRecords({
    baseSha,
    operationalRisks: diagnostics?.operationalRisks || [],
    observedAt: now
  });
  ensureSafeDirectory(root);
  const results = [];
  for (const incoming of records) {
    const path = join(root, incoming.id + ".json");
    let next = incoming;
    if (existsSync(path)) {
      const fileStat = lstatSync(path);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw new Error("unsafe_review_state_record");
      const existing = JSON.parse(readFileSync(path, "utf8"));
      if (!existing || existing.id !== incoming.id || !REVIEW_STATUSES.has(existing.status)) {
        throw new Error("existing_review_record_invalid:" + incoming.id);
      }
      const evidence = Array.isArray(existing.evidence) ? existing.evidence : [];
      const alreadyObserved = evidence.some(item => item?.base_sha === incoming.latest_base_sha);
      const reopensResolvedRisk = !alreadyObserved && ["resolved", "dismissed", "mitigated"].includes(existing.status);
      next = {
        ...existing,
        status: reopensResolvedRisk ? "review_required" : existing.status,
        ...(reopensResolvedRisk ? { reopened_at: now, reopened_reason: "risk_observed_again_on_new_base_sha" } : {}),
        first_seen_at: existing.first_seen_at || incoming.first_seen_at,
        last_seen_at: now,
        occurrences: (Number.isSafeInteger(existing.occurrences) ? existing.occurrences : 0) + (alreadyObserved ? 0 : 1),
        latest_base_sha: incoming.latest_base_sha,
        evidence: alreadyObserved ? evidence : [...evidence, ...incoming.evidence].slice(-20)
      };
    }
    const temporary = path + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, path);
    results.push({ id: next.id, status: next.status, path });
  }
  return { success: true, recorded: results.length, records: results };
}

if (process.argv[1]?.endsWith("intelligence-github-native-risk-review.mjs")) {
  const [command, ...args] = process.argv.slice(2);
  const root = process.env.MEHRAN_RISK_REVIEW_ROOT || "intelligence/github-native/review_required";
  let result;
  if (command === "record") {
    result = persistOperationalRiskReviewRecords({ reportPath: args[0], root });
  } else if (command === "disposition") {
    if (!/^[0-9a-fA-F-]{36}$/.test(args[4] || "")) throw new TypeError("attestation_nonce_required");
    result = applyOperationalRiskDisposition({ root, riskId: args[0], decision: args[1], reviewer: args[2], expectedBaseSha: args[3], attestationNonce: args[4], rationale: args.slice(5).join(" ") });
  } else if (command === "root-cause-verify") {
    result = verifyRootCauseCandidateEvidence({ root, rootCauseId: args[0], currentBaseSha: args[1], checkoutRoot: process.env.MEHRAN_CHECKOUT_ROOT || process.cwd() });
  } else if (command === "root-cause-disposition") {
    if (!/^[0-9a-fA-F-]{36}$/.test(args[5] || "")) throw new TypeError("attestation_nonce_required");
    result = applyRootCauseReviewDisposition({ root, rootCauseId: args[0], decision: args[1], reviewer: args[2], expectedBaseSha: args[3], candidatePath: args[4], attestationNonce: args[5], rationale: args.slice(6).join(" ") });
  } else if (command === "list") {
    result = listOperationalRiskReviews({ root });
  } else {
    throw new Error("usage: risk-review.mjs list | record <diagnostics.json> | disposition <risk-id> <decision> <reviewer> <expected-base-sha> <attestation-nonce> <rationale> | root-cause-verify <root-cause-id> <current-base-sha> | root-cause-disposition <root-cause-id> <decision> <reviewer> <expected-base-sha> <candidate-path> <attestation-nonce> <rationale>");
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
