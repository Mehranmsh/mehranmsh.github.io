import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { executeGithubNativeTask } from "./intelligence-github-native-task-executor.mjs";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createGithubNativeTask, enqueueGithubNativeTask, claimNextGithubNativeTask,
  completeGithubNativeTask, failGithubNativeTask, recoverExpiredGithubNativeTaskLeases,
  validateGithubNativeTask, githubNativeTaskQueueSummary, findNextQueuedGithubNativeTask,
  hasQueuedGithubNativeTasks
} from "./intelligence-github-native-task-queue.mjs";

const sha = "a".repeat(40);
const pythonRuntimeAvailable = spawnSync("python3", ["--version"], { encoding: "utf8" }).status === 0;
function task(overrides = {}) {
  return createGithubNativeTask({
    id: "task-001", idempotency_key: "idem-001", title: "Inspect repository",
    objective: "Inspect selected repository sources and record verified evidence.",
    action_type: "inspect_repository", payload: { paths: ["scripts/example.mjs"] },
    base_sha: sha, ...overrides
  });
}
function isolated(run) {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-github-task-queue-"));
  try { process.chdir(root); return run(); }
  finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
}


test("read-only pending task probe never creates queue directories", () => isolated(() => {
  const queuedDir = "intelligence/github-native/tasks/queued";
  assert.equal(existsSync(queuedDir), false);
  assert.equal(hasQueuedGithubNativeTasks(), false);
  assert.equal(existsSync(queuedDir), false);
  mkdirSync(queuedDir, { recursive: true });
  writeFileSync(join(queuedDir, "pending.json"), "{}");
  assert.equal(hasQueuedGithubNativeTasks(), true);
}));

test("task envelope rejects D1, AI, and unallowlisted actions", () => {
  const valid = task();
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.equal(validateGithubNativeTask({ ...valid, requires_d1: true }).reason, "quota_policy_violation");
  assert.equal(validateGithubNativeTask({ ...valid, requires_ai: true }).reason, "quota_policy_violation");
  assert.equal(validateGithubNativeTask({ ...valid, action_type: "service_health_report" }).reason, "action_not_allowlisted");
  assert.throws(() => task({ action_type: "arbitrary_shell" }), /action_not_allowlisted/);
});

test("task payloads are action-specific, path-bounded, and SHA-pinned", () => {
  assert.throws(() => task({ payload: { paths: ["../../worker.js"] } }), /invalid_inspection_paths/);
  assert.throws(() => task({ action_type: "run_repository_tests", payload: { baseSha: "b".repeat(40) } }), /test_sha_mismatch/);
  assert.throws(() => task({ action_type: "source_security_audit", payload: { command: "rm -rf" } }), /unexpected_action_payload_fields/);
});

test("syntax diagnostics require one exact allowlisted JavaScript target", () => {
  const valid = createGithubNativeTask({
    id: "syntax-task", idempotency_key: "syntax-idem", title: "Verify syntax target",
    objective: "Verify the exact source file reported by diagnosis.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/example.mjs"], diagnostic: {
      rootCauseKey: "source_syntax", findingCodes: ["critical_source_syntax_invalid"],
      severity: "high", targetPath: "scripts/example.mjs", digest: "f".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  const python = createGithubNativeTask({
    id: "python-syntax-task", idempotency_key: "python-syntax-idem",
    title: "Verify Python syntax target",
    objective: "Verify the exact Python source file reported by diagnosis.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["src/module.py"], diagnostic: {
      rootCauseKey: "python_source_syntax", findingCodes: ["critical_source_syntax_invalid"],
      severity: "high", targetPath: "src/module.py", digest: "e".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(python).valid, true);
  assert.throws(() => createGithubNativeTask({ ...valid, id: "bad-syntax", idempotency_key: "bad-syntax-idem",
    payload: { ...valid.payload, diagnostic: { ...valid.payload.diagnostic, targetPath: "scripts/other.mjs" } }
  }), /invalid_exact_diagnostic_target_path/);
  assert.throws(() => createGithubNativeTask({ ...valid, id: "missing-syntax", idempotency_key: "missing-syntax-idem",
    payload: { ...valid.payload, diagnostic: { ...valid.payload.diagnostic, targetPath: undefined } }
  }), /invalid_exact_diagnostic_target_path/);
});

test("relative JavaScript and Python import diagnostics preserve exact safe specifiers", () => {
  const cases = [
    ["js-import", "src/app.mjs", "relative_import_target_missing", "../missing.mjs"],
    ["py-relative-import", "src/package/module.py", "python_relative_import_target_missing", ".missing"],
    ["py-absolute-import", "scripts/tool.py", "python_absolute_import_target_missing", "package.missing"]
  ];
  for (const [id, targetPath, code, missingSpecifier] of cases) {
    const valid = createGithubNativeTask({
      id, idempotency_key: id, title: "Verify exact import evidence",
      objective: "Inspect one exact import reference from diagnosis.",
      action_type: "diagnostic_finding_inspection",
      payload: { paths: [targetPath], diagnostic: {
        rootCauseKey: code, findingCodes: [code], severity: "high",
        targetPath, missingSpecifier, digest: "b".repeat(64)
      }},
      base_sha: sha
    });
    assert.equal(validateGithubNativeTask(valid).valid, true, code);
    assert.throws(() => createGithubNativeTask({
      ...valid, id: id + "-unsafe", idempotency_key: id + "-unsafe",
      payload: { ...valid.payload, diagnostic: {
        ...valid.payload.diagnostic, missingSpecifier: "../bad\"module"
      }}
    }), /invalid_exact_import_target_evidence/);
  }
});

test("JSON diagnostics accept one exact JSON source target", () => {
  const valid = createGithubNativeTask({
    id: "json-evidence", idempotency_key: "json-evidence",
    title: "Verify exact JSON diagnostic evidence",
    objective: "Inspect the exact JSON file identified by repository diagnosis.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/settings.json"], diagnostic: {
      rootCauseKey: "json_parse", findingCodes: ["repository_json_invalid"],
      severity: "high", targetPath: "scripts/settings.json", digest: "a".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.throws(() => createGithubNativeTask({
    ...valid, id: "bad-json-target", idempotency_key: "bad-json-target",
    payload: { ...valid.payload, paths: ["scripts/settings.mjs"],
      diagnostic: { ...valid.payload.diagnostic, targetPath: "scripts/settings.mjs" } }
  }), /invalid_json_target_path/);
});

test("HTML and CSS diagnostic evidence accepts exact source extensions", () => {
  const cases = [
    {
      id: "css-evidence", code: "css_asset_target_missing",
      targetPath: "assets/css/main.css",
      extra: { referencedTargetPath: "assets/images/missing.svg", referenceSource: "../images/missing.svg", referenceKind: "url", referenceIndex: 1 }
    },
    {
      id: "html-media-evidence", code: "html_media_target_missing",
      targetPath: "pages/home.html",
      extra: { referencedTargetPath: "pages/images/missing.png", referenceSource: "./images/missing.png", referenceTag: "img", referenceAttribute: "src", referenceIndex: 1 }
    },
    {
      id: "html-script-evidence", code: "html_script_target_missing",
      targetPath: "pages/home.html",
      extra: { referencedTargetPath: "pages/js/missing.js", referenceSource: "./js/missing.js", referenceIndex: 1 }
    },
    {
      id: "inline-script-evidence", code: "embedded_html_script_syntax_invalid",
      targetPath: "pages/home.html",
      extra: { inlineScriptIndex: 1, inlineScriptSha256: "b".repeat(64), scriptModule: false }
    }
  ];
  for (const item of cases) {
    const valid = createGithubNativeTask({
      id: item.id, idempotency_key: item.id, title: "Verify exact HTML or CSS evidence",
      objective: "Validate a path-scoped HTML or CSS diagnostic evidence record.",
      action_type: "diagnostic_finding_inspection",
      payload: { paths: [item.targetPath], diagnostic: {
        rootCauseKey: item.code, findingCodes: [item.code], severity: "high",
        targetPath: item.targetPath, digest: "c".repeat(64), ...item.extra
      }},
      base_sha: sha
    });
    assert.equal(validateGithubNativeTask(valid).valid, true, item.code);
  }
});

test("CSS diagnostics require a typed import or url reference", () => {
  const base = {
    id: "css-kind", idempotency_key: "css-kind", title: "Verify CSS reference kind",
    objective: "Inspect one exact CSS asset reference.", action_type: "diagnostic_finding_inspection",
    base_sha: sha,
    payload: { paths: ["assets/css/main.css"], diagnostic: {
      rootCauseKey: "css_asset_target_missing", findingCodes: ["css_asset_target_missing"],
      severity: "high", targetPath: "assets/css/main.css",
      referencedTargetPath: "assets/css/theme.css", referenceSource: "./theme.css",
      referenceIndex: 1, referenceKind: "import", digest: "b".repeat(64)
    }}
  };
  assert.equal(validateGithubNativeTask(createGithubNativeTask(base)).valid, true);
  assert.throws(() => createGithubNativeTask({
    ...base, id: "css-no-kind", idempotency_key: "css-no-kind",
    payload: { ...base.payload, diagnostic: { ...base.payload.diagnostic, referenceKind: undefined } }
  }), /invalid_css_reference_kind/);
  assert.throws(() => createGithubNativeTask({
    ...base, id: "css-bad-kind", idempotency_key: "css-bad-kind",
    payload: { ...base.payload, diagnostic: { ...base.payload.diagnostic, referenceKind: "script" } }
  }), /invalid_css_reference_kind/);
});

test("diagnostic queue preserves only the explicit isolated test-authoring failure code", () => {
  const valid = createGithubNativeTask({
    id: "test-authoring-diagnostic", idempotency_key: "test-authoring-diagnostic-idem",
    title: "Inspect failed test authoring", objective: "Inspect the source target of a failed isolated test-authoring mission.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/application.test.mjs"], diagnostic: {
      rootCauseKey: "test_authoring", findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["isolated_test_authoring_failed"], severity: "medium",
      testTargetPath: "scripts/application.test.mjs", digest: "a".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.throws(() => createGithubNativeTask({
    ...valid, id: "bad-test-authoring", idempotency_key: "bad-test-authoring-idem",
    payload: { ...valid.payload, diagnostic: { ...valid.payload.diagnostic, failureCodes: ["arbitrary_failure"] } }
  }), /invalid_diagnostic_finding_payload/);
});

test("enqueue is idempotent across queue states", () => isolated(() => {
  const first = enqueueGithubNativeTask(task());
  const second = enqueueGithubNativeTask(task({ id: "task-002" }));
  assert.equal(first.created, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.taskId, "task-001");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 1, leased: 0, completed: 0, failed: 0 });
}));

test("preferred task claim skips older queued tasks without consuming them", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "older-task", idempotency_key: "older-idem" }));
  enqueueGithubNativeTask(task({ id: "current-task", idempotency_key: "current-idem" }));
  const claim = claimNextGithubNativeTask({ baseSha: sha, taskId: "current-task" });
  assert.equal(claim.task.id, "current-task");
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/queued"), ["older-task.json"]);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/leased"), ["current-task.json"]);
  assert.throws(() => claimNextGithubNativeTask({ taskId: "../invalid" }), /invalid_task_identity/);
}));

test("a competing claimant never replaces an already-published lease", () => isolated(() => {
  const original = task();
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const winner = {
    ...original, status: "leased", attempts: 1, lease_token: "worker-a-token",
    lease_started_at: new Date().toISOString(),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  };
  writeFileSync(leasedPath, JSON.stringify(winner));
  const competingClaim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(competingClaim, null);
  const persistedLease = JSON.parse(readFileSync(leasedPath, "utf8"));
  assert.equal(persistedLease.lease_token, "worker-a-token");
  assert.equal(persistedLease.attempts, 1);
  assert.equal(existsSync(queuedPath), false);
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 1, completed: 0, failed: 0 });
}));

test("stale-base retirement does not publish a terminal failure over an active lease", () => isolated(() => {
  const original = task({ base_sha: "b".repeat(40) });
  enqueueGithubNativeTask(original);
  const leasePath = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(leasePath, JSON.stringify({
    ...original, status: "leased", attempts: 1, lease_token: "active-worker",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
  assert.equal(JSON.parse(readFileSync(leasePath, "utf8")).lease_token, "active-worker");
  assert.equal(existsSync("intelligence/github-native/tasks/queued/task-001.json"), false);
}));

test("invalid queued duplicate is preserved when its active lease has a conflicting task definition", () => isolated(() => {
  const original = task();
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leasePath = "intelligence/github-native/tasks/leased/task-001.json";
  const malformed = { ...original, requires_d1: true };
  writeFileSync(queuedPath, JSON.stringify(malformed));
  const queuedBefore = readFileSync(queuedPath);
  writeFileSync(leasePath, JSON.stringify({
    ...original, status: "leased", attempts: 1, lease_token: "active-worker",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
  assert.equal(JSON.parse(readFileSync(leasePath, "utf8")).lease_token, "active-worker");
  assert.equal(existsSync(queuedPath), true);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
}));

test("stale-base retirement preserves an existing completed terminal record", () => isolated(() => {
  const original = task({ base_sha: "b".repeat(40) });
  enqueueGithubNativeTask(original);
  const completedPath = "intelligence/github-native/tasks/completed/task-001.json";
  writeFileSync(completedPath, JSON.stringify({
    ...original, status: "completed", result: { success: true, evidence: { verified: true } }
  }));
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
  assert.equal(existsSync("intelligence/github-native/tasks/queued/task-001.json"), false);
  assert.equal(JSON.parse(readFileSync(completedPath, "utf8")).status, "completed");
}));

test("invalid queued task is preserved when a failed terminal record has a conflicting definition", () => isolated(() => {
  const original = task();
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const failedPath = "intelligence/github-native/tasks/failed/task-001.json";
  writeFileSync(queuedPath, JSON.stringify({ ...original, requires_d1: true }));
  writeFileSync(failedPath, JSON.stringify({
    ...original, status: "failed", result: { success: false, error_code: "task_checks_failed" }
  }));
  const queuedBefore = readFileSync(queuedPath);
  const failedBefore = readFileSync(failedPath);
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync(queuedPath), true);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
  assert.deepEqual(readFileSync(failedPath), failedBefore);
  assert.equal(existsSync("intelligence/github-native/tasks/completed/task-001.json"), false);
}));


test("recovers expired legacy finished lease markers into canonical queue records", () => isolated(() => {
  const now = 1_800_000_000_000;
  const original = task({ id: "legacy-finished-001", idempotency_key: "legacy-finished-001" });
  const marker = {
    ...original, status: "leased", attempts: 1, lease_token: "legacy-finished-token",
    lease_started_at: new Date(now - 120_000).toISOString(),
    lease_expires_at: new Date(now - 60_000).toISOString()
  };
  const markerPath = "intelligence/github-native/tasks/leased/legacy-finished-001.json.finished";
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync(markerPath, JSON.stringify(marker));
  const recovered = recoverExpiredGithubNativeTaskLeases({ now });
  assert.deepEqual(recovered, [{ taskId: "legacy-finished-001", status: "queued" }]);
  assert.equal(existsSync(markerPath), false);
  const queued = JSON.parse(readFileSync("intelligence/github-native/tasks/queued/legacy-finished-001.json", "utf8"));
  assert.equal(queued.status, "queued");
  assert.equal(queued.last_error_code, "legacy_finished_lease_marker_recovered");
  assert.equal(queued.lease_token, null);
  assert.deepEqual(githubNativeTaskQueueSummary({ now }), { queued: 1, leased: 0, completed: 0, failed: 0 });
}));


test("retires a legacy finished marker when an identical terminal record already exists", () => isolated(() => {
  const now = 1_800_000_000_000;
  const original = task({ id: "legacy-finished-terminal", idempotency_key: "legacy-finished-terminal" });
  const marker = {
    ...original, status: "leased", attempts: 1, lease_token: "legacy-finished-token",
    lease_started_at: new Date(now - 120_000).toISOString(),
    lease_expires_at: new Date(now - 60_000).toISOString()
  };
  const markerPath = "intelligence/github-native/tasks/leased/legacy-finished-terminal.json.finished";
  const terminalPath = "intelligence/github-native/tasks/completed/legacy-finished-terminal.json";
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  writeFileSync(markerPath, JSON.stringify(marker));
  const terminal = {
    ...marker, status: "completed", result: { success: true, evidence: { verified: true, baseSha: sha } },
    finished_at: new Date(now - 120_000).toISOString(), lease_token: null, lease_expires_at: null
  };
  writeFileSync(terminalPath, JSON.stringify(terminal));
  const terminalBefore = readFileSync(terminalPath);
  const recovered = recoverExpiredGithubNativeTaskLeases({ now });
  assert.deepEqual(recovered, [{ taskId: "legacy-finished-terminal", status: "completed" }]);
  assert.equal(existsSync(markerPath), false);
  assert.deepEqual(readFileSync(terminalPath), terminalBefore);
  assert.deepEqual(githubNativeTaskQueueSummary({ now }), { queued: 0, leased: 0, completed: 1, failed: 0 });
}));

test("terminally retires an expired legacy finished marker at its attempt limit", () => isolated(() => {
  const now = 1_800_000_000_000;
  const original = task({ id: "legacy-finished-limit", idempotency_key: "legacy-finished-limit", max_attempts: 1 });
  const marker = {
    ...original, status: "leased", attempts: 1, lease_token: "legacy-finished-token",
    lease_started_at: new Date(now - 120_000).toISOString(),
    lease_expires_at: new Date(now - 60_000).toISOString()
  };
  const markerPath = "intelligence/github-native/tasks/leased/legacy-finished-limit.json.finished";
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync(markerPath, JSON.stringify(marker));
  const recovered = recoverExpiredGithubNativeTaskLeases({ now });
  assert.deepEqual(recovered, [{ taskId: "legacy-finished-limit", status: "failed" }]);
  assert.equal(existsSync(markerPath), false);
  const failed = JSON.parse(readFileSync("intelligence/github-native/tasks/failed/legacy-finished-limit.json", "utf8"));
  assert.equal(failed.status, "failed");
  assert.equal(failed.result.error_code, "legacy_finished_lease_marker_recovered");
  assert.deepEqual(githubNativeTaskQueueSummary({ now }), { queued: 0, leased: 0, completed: 0, failed: 1 });
}));

test("preserves active or conflicting legacy finished markers for explicit review", () => isolated(() => {
  const now = 1_800_000_000_000;
  const original = task({ id: "legacy-finished-conflict", idempotency_key: "legacy-finished-conflict" });
  const marker = {
    ...original, status: "leased", attempts: 1, lease_token: "legacy-finished-token",
    lease_started_at: new Date(now - 60_000).toISOString(),
    lease_expires_at: new Date(now + 60_000).toISOString()
  };
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const markerPath = "intelligence/github-native/tasks/leased/legacy-finished-conflict.json.finished";
  writeFileSync(markerPath, JSON.stringify(marker));
  const active = recoverExpiredGithubNativeTaskLeases({ now });
  assert.equal(existsSync(markerPath), true);
  assert.ok(active.some(item => item.taskId === marker.id && item.status === "recovery_conflict"));
  const activeSummary = githubNativeTaskQueueSummary({ now });
  assert.ok(activeSummary.integrity_errors.some(item => item.name === "legacy-finished-conflict.json.finished"));

  rmSync(markerPath);
  const expiredMarker = {
    ...marker, lease_expires_at: new Date(now - 60_000).toISOString()
  };
  writeFileSync(markerPath, JSON.stringify(expiredMarker));
  const conflictingQueued = { ...original, status: "queued", objective: "Conflicting task definition must remain untouched." };
  mkdirSync("intelligence/github-native/tasks/queued", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/queued/legacy-finished-conflict.json", JSON.stringify(conflictingQueued));
  const conflict = recoverExpiredGithubNativeTaskLeases({ now });
  assert.equal(existsSync(markerPath), true);
  assert.ok(conflict.some(item => item.taskId === marker.id && item.status === "recovery_conflict"));
}));

test("recovery retires a queued duplicate left after exclusive lease publication", () => isolated(() => {
  const original = task();
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  const publishedLease = {
    ...original, status: "leased", attempts: 1, lease_token: "published-before-crash",
    lease_started_at: new Date().toISOString(),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  };
  // Model process termination after the no-replace lease publish and before
  // unlinking the queued source file.
  writeFileSync(leasedPath, JSON.stringify(publishedLease));
  assert.equal(existsSync(queuedPath), true);
  assert.deepEqual(recoverExpiredGithubNativeTaskLeases({ now: Date.now() }), []);
  assert.equal(existsSync(queuedPath), false);
  const persisted = JSON.parse(readFileSync(leasedPath, "utf8"));
  assert.equal(persisted.lease_token, "published-before-crash");
  assert.equal(persisted.attempts, 1);
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 1, completed: 0, failed: 0 });
}));

test("claim issues a bounded lease and only its token can complete", () => isolated(() => {
  enqueueGithubNativeTask(task());
  const claim = claimNextGithubNativeTask({ now: 1_800_000_000_000, leaseMs: 60_000 });
  assert.equal(claim.task.status, "leased");
  assert.equal(claim.task.attempts, 1);
  assert.equal(completeGithubNativeTask("task-001", "wrong-token", { success: true, evidence: { verified: true } }).reason, "lease_token_mismatch");
  assert.throws(() => completeGithubNativeTask("task-001", claim.lease_token, { success: true }), /verified_success_evidence/);
  assert.equal(completeGithubNativeTask("task-001", claim.lease_token, { success: true, evidence: { verified: true, baseSha: sha } }).updated, true);
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 1, failed: 0 });
}));

test("expired leases are retried then terminally failed at the attempt limit", () => isolated(() => {
  enqueueGithubNativeTask(task({ max_attempts: 1 }));
  const claim = claimNextGithubNativeTask({ now: 1_800_000_000_000, leaseMs: 30_000 });
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: 1_800_000_100_000 });
  assert.deepEqual(recovered, [{ taskId: "task-001", status: "failed" }]);
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 0, failed: 1 });
  assert.equal(failGithubNativeTask("task-001", claim.lease_token, "late_failure").reason, "lease_not_found");
}));

test("an expired worker lease cannot write a late completion and is safely reclaimed", () => isolated(() => {
  enqueueGithubNativeTask(task());
  const claimedAt = Date.now() - 60_000;
  const firstClaim = claimNextGithubNativeTask({ now: claimedAt, leaseMs: 30_000 });
  assert.equal(firstClaim.task.status, "leased");
  const late = completeGithubNativeTask("task-001", firstClaim.lease_token, {
    success: true, evidence: { verified: true, baseSha: sha }
  });
  assert.deepEqual(late, { updated: false, reason: "lease_expired" });
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.deepEqual(recovered, [{ taskId: "task-001", status: "queued" }]);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/leased"), []);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/queued"), ["task-001.json"]);
  const recoveredTask = JSON.parse(readFileSync("intelligence/github-native/tasks/queued/task-001.json", "utf8"));
  assert.equal(recoveredTask.status, "queued");
  assert.equal(recoveredTask.attempts, 1);
  assert.equal(recoveredTask.lease_token, null);
  const secondClaim = claimNextGithubNativeTask({ now: Date.now(), leaseMs: 60_000 });
  assert.notEqual(secondClaim.lease_token, firstClaim.lease_token);
  assert.equal(completeGithubNativeTask("task-001", firstClaim.lease_token, {
    success: true, evidence: { verified: true, baseSha: sha }
  }).reason, "lease_token_mismatch");
  assert.equal(completeGithubNativeTask("task-001", secondClaim.lease_token, {
    success: true, evidence: { verified: true, baseSha: sha }
  }).updated, true);
}));

test("recovery retires a stale lease when an identical queued destination survived interruption", () => isolated(() => {
  enqueueGithubNativeTask(task());
  const claim = claimNextGithubNativeTask({ now: 1_800_000_000_000, leaseMs: 30_000 });
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leased = JSON.parse(readFileSync(leasedPath, "utf8"));
  writeFileSync(queuedPath, JSON.stringify({
    ...leased, status: "queued", lease_token: null, lease_expires_at: null,
    last_error_code: "lease_expired"
  }));
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: 1_800_000_100_000 });
  assert.deepEqual(recovered, [{ taskId: "task-001", status: "queued" }]);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/leased"), []);
  const queued = JSON.parse(readFileSync(queuedPath, "utf8"));
  assert.equal(queued.status, "queued");
  assert.equal(queued.attempts, claim.task.attempts);
}));

test("a terminal record cannot be overwritten by a late conflicting lease outcome", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/task-001.json", JSON.stringify({
    ...valid, status: "leased", lease_token: "late-worker",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  writeFileSync("intelligence/github-native/tasks/completed/task-001.json", JSON.stringify({
    ...valid, status: "completed", result: { success: true }
  }));
  const lateFailure = failGithubNativeTask("task-001", "late-worker", "late_error");
  assert.deepEqual(lateFailure, {
    updated: false, reason: "terminal_record_exists", terminalStatus: "completed"
  });
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
}));

test("queue refuses oversized results and malformed task identity", () => isolated(() => {
  const valid = task();
  assert.equal(validateGithubNativeTask({ ...valid, id: "../escape" }).reason, "invalid_task_identity");
  enqueueGithubNativeTask(valid);
  const claim = claimNextGithubNativeTask();
  assert.throws(() => completeGithubNativeTask(valid.id, claim.lease_token, {
    success: true, evidence: { verified: true }, payload: "x".repeat(21_000)
  }), /task_result_too_large/);
}));

test("an interrupted atomic claim is recovered instead of stranded in leased state", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/task-001.json", JSON.stringify({
    ...valid, status: "queued", attempts: 1
  }));
  assert.deepEqual(recoverExpiredGithubNativeTaskLeases({ now: 1_800_000_000_000 }), [
    { taskId: "task-001", status: "queued" }
  ]);
  assert.equal(claimNextGithubNativeTask({ now: 1_800_000_000_000 }).task.status, "leased");
}));

test("lease recovery preserves a lease when a conflicting terminal record exists", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  const completedPath = "intelligence/github-native/tasks/completed/task-001.json";
  writeFileSync(leasedPath, JSON.stringify({
    ...valid, status: "leased", lease_token: "still-owned",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  writeFileSync(completedPath, JSON.stringify({
    ...valid, idempotency_key: "different-operation",
    status: "completed", result: { success: true }
  }));
  assert.deepEqual(recoverExpiredGithubNativeTaskLeases({ now: Date.now() }), [
    { taskId: "task-001", status: "recovery_conflict" }
  ]);
  assert.equal(existsSync(leasedPath), true);
  assert.equal(JSON.parse(readFileSync(leasedPath, "utf8")).lease_token, "still-owned");
  assert.equal(existsSync(completedPath), true);
}));

test("a terminal record wins over a stale duplicate lease", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/task-001.json", JSON.stringify({
    ...valid, status: "leased", lease_token: "stale", lease_expires_at: "2020-01-01T00:00:00.000Z"
  }));
  writeFileSync("intelligence/github-native/tasks/completed/task-001.json", JSON.stringify({
    ...valid, status: "completed", result: { success: true }
  }));
  assert.deepEqual(recoverExpiredGithubNativeTaskLeases({ now: 1_800_000_000_000 }), []);
  assert.equal(githubNativeTaskQueueSummary().completed, 1);
  assert.equal(githubNativeTaskQueueSummary().queued, 0);
}));

test("HTML control diagnostics require one exact safe control identity and source hash", () => {
  const valid = task({
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["pages/form.html"], diagnostic: {
      rootCauseKey: "finding:html_control_accessible_name_missing",
      findingCodes: ["html_control_accessible_name_missing"], severity: "medium",
      targetPath: "pages/form.html", controlIndex: 2, controlTag: "input",
      controlId: "email", controlSourceSha256: "c".repeat(64), digest: "d".repeat(64)
    }}
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.throws(() => task({
    action_type: "diagnostic_finding_inspection",
    payload: { ...valid.payload, diagnostic: { ...valid.payload.diagnostic, controlIndex: 0 } }
  }), /incomplete_html_control_evidence/);
  assert.throws(() => task({
    action_type: "diagnostic_finding_inspection",
    payload: { ...valid.payload, diagnostic: { ...valid.payload.diagnostic, controlTag: "script" } }
  }), /incomplete_html_control_evidence/);
});

test("preferred exact-task claims still retire unrelated stale-base backlog", () => isolated(() => {
  const stale = task({
    id: "a-stale", idempotency_key: "a-stale",
    base_sha: "b".repeat(40)
  });
  const current = task({
    id: "z-current", idempotency_key: "z-current"
  });
  enqueueGithubNativeTask(stale);
  enqueueGithubNativeTask(current);
  const claim = claimNextGithubNativeTask({ baseSha: sha, taskId: "z-current" });
  assert.equal(claim.task.id, "z-current");
  const failed = JSON.parse(readFileSync("intelligence/github-native/tasks/failed/a-stale.json", "utf8"));
  assert.equal(failed.last_error_code, "task_base_sha_stale");
  assert.equal(failed.stale_against_base_sha, sha);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/queued"), []);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/leased"), ["z-current.json"]);
}));

test("stale-base queued tasks are retired without consuming the fresh task claim", () => isolated(() => {
  const stale = task({
    id: "a-stale", idempotency_key: "a-stale",
    base_sha: "b".repeat(40)
  });
  const current = task({
    id: "z-current", idempotency_key: "z-current"
  });
  enqueueGithubNativeTask(stale);
  enqueueGithubNativeTask(current);
  const claim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(claim.task.id, "z-current");
  const failed = JSON.parse(readFileSync("intelligence/github-native/tasks/failed/a-stale.json", "utf8"));
  assert.equal(failed.last_error_code, "task_base_sha_stale");
  assert.equal(failed.stale_against_base_sha, sha);
  assert.equal(githubNativeTaskQueueSummary().queued, 0);
  assert.equal(githubNativeTaskQueueSummary().leased, 1);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/queued"), []);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/leased"), ["z-current.json"]);
  assert.deepEqual(readdirSync("intelligence/github-native/tasks/failed"), ["a-stale.json"]);
}));

test("legacy operational risk tasks accept only fixed read-only file scopes", () => {
  const valid = createGithubNativeTask({
    id: "risk-task", idempotency_key: "risk-idem", title: "Inspect legacy D1 binding",
    objective: "Read-only inspection of a fixed legacy configuration risk.",
    action_type: "inspect_legacy_operational_risk",
    payload: { riskCode: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" },
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.throws(() => createGithubNativeTask({
    ...valid, id: "risk-unsafe", idempotency_key: "risk-unsafe",
    payload: { riskCode: "legacy_worker_d1_binding_configured", path: "worker.js" }
  }), /invalid_legacy_operational_risk_scope/);
  assert.throws(() => createGithubNativeTask({
    ...valid, id: "risk-extra", idempotency_key: "risk-extra",
    payload: { ...valid.payload, mutation: true }
  }), /invalid_legacy_operational_risk_scope/);
});


test("idempotent enqueue retries only transient executor failures within attempt budget", () => isolated(() => {
  const original = task({ max_attempts: 2 });
  enqueueGithubNativeTask(original);
  const firstClaim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(firstClaim.task.attempts, 1);
  assert.equal(failGithubNativeTask(original.id, firstClaim.lease_token, "executor_error", "temporary runner fault").updated, true);

  const retry = enqueueGithubNativeTask(original);
  assert.equal(retry.created, true);
  assert.equal(retry.retried, true);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const queued = JSON.parse(readFileSync(queuedPath, "utf8"));
  assert.equal(queued.status, "queued");
  assert.equal(queued.attempts, 1);
  assert.equal(queued.retry_history.length, 1);
  assert.equal(queued.retry_history[0].error_code, "executor_error");

  const secondClaim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(secondClaim.task.attempts, 2);
  assert.equal(failGithubNativeTask(original.id, secondClaim.lease_token, "executor_error", "second runner fault").updated, true);
  const exhausted = enqueueGithubNativeTask(original);
  assert.equal(exhausted.created, false);
  assert.equal(exhausted.status, "failed");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 0, failed: 1 });
}));

test("idempotent enqueue never retries failed checks or stale-base terminal records", () => isolated(() => {
  const original = task({ max_attempts: 2 });
  enqueueGithubNativeTask(original);
  const claim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(failGithubNativeTask(original.id, claim.lease_token, "task_checks_failed", "verified check failure").updated, true);
  const duplicate = enqueueGithubNativeTask(original);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.status, "failed");
  assert.deepEqual(githubNativeTaskQueueSummary(), { queued: 0, leased: 0, completed: 0, failed: 1 });
}));


test("stale-base retirement preserves queued work when a conflicting lease-path record exists", () => isolated(() => {
  const original = task({ base_sha: "b".repeat(40) });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leasePath = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(leasePath, JSON.stringify({
    ...original, idempotency_key: "different-owner", status: "leased",
    lease_token: "conflicting-owner", lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync(queuedPath), true);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
  assert.equal(JSON.parse(readFileSync(leasePath, "utf8")).lease_token, "conflicting-owner");
}));

test("invalid-task retirement preserves queued work when a malformed lease-path record exists", () => isolated(() => {
  const original = task();
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  const leasePath = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(queuedPath, JSON.stringify({ ...original, requires_d1: true }));
  writeFileSync(leasePath, "{malformed");
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync(queuedPath), true);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/task-001.json"), false);
  assert.equal(readFileSync(leasePath, "utf8"), "{malformed");
}));

test("diagnostic queue accepts exact allowlisted Python test and source paths", () => {
  const sourceTask = createGithubNativeTask({
    id: "python-test-source", idempotency_key: "python-test-source-idem",
    title: "Inspect Python test failure", objective: "Inspect the exact Python source paired with a failing contract test.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["ai-singer/dataset_audit.py"], diagnostic: {
      rootCauseKey: "python_test_authoring", findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["isolated_test_authoring_failed"], severity: "medium",
      testTargetPath: "ai-singer/test_dataset_audit.py",
      sourceTargetPath: "ai-singer/dataset_audit.py", digest: "b".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(sourceTask).valid, true);
  const exactTestTask = createGithubNativeTask({
    id: "python-exact-test", idempotency_key: "python-exact-test-idem",
    title: "Reproduce Python test failure", objective: "Run the exact allowlisted Python test against the same source revision.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["ai-singer/test_dataset_audit.py"], diagnostic: {
      rootCauseKey: "python_test_reproduction", findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["isolated_repair_tests_failed"], severity: "medium",
      testTargetPath: "ai-singer/test_dataset_audit.py", digest: "c".repeat(64)
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(exactTestTask).valid, true);
});

test("Python diagnostic tasks validate exact paths and reproduce one same-SHA unittest", { skip: !pythonRuntimeAvailable }, () => isolated(() => {
  const previousSha = process.env.GITHUB_SHA;
  process.env.GITHUB_SHA = sha;
  try {
    mkdirSync("ai-singer", { recursive: true });
    writeFileSync("ai-singer/test_contract.py",
      "import unittest\nclass ContractTests(unittest.TestCase):\n    def test_contract(self): self.assertTrue(True)\n");
    const sourceTask = createGithubNativeTask({
      id: "python-test-source", idempotency_key: "python-test-source-idem",
      title: "Inspect Python test failure", objective: "Inspect the exact Python source paired with a failing contract test.",
      action_type: "diagnostic_finding_inspection",
      payload: { paths: ["ai-singer/dataset_audit.py"], diagnostic: {
        rootCauseKey: "python_test_authoring", findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_test_authoring_failed"], severity: "medium",
        testTargetPath: "ai-singer/test_dataset_audit.py",
        sourceTargetPath: "ai-singer/dataset_audit.py", digest: "b".repeat(64)
      }},
      base_sha: sha
    });
    assert.equal(validateGithubNativeTask(sourceTask).valid, true);
    const exactTestTask = createGithubNativeTask({
      id: "python-exact-test", idempotency_key: "python-exact-test-idem",
      title: "Reproduce Python test failure", objective: "Run the exact allowlisted Python test against the same source revision.",
      action_type: "diagnostic_finding_inspection",
      payload: { paths: ["ai-singer/test_contract.py"], diagnostic: {
        rootCauseKey: "python_test_reproduction", findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"], severity: "medium",
        testTargetPath: "ai-singer/test_contract.py", digest: "c".repeat(64)
      }},
      base_sha: sha
    });
    assert.equal(validateGithubNativeTask(exactTestTask).valid, true);
    const result = executeGithubNativeTask(exactTestTask);
    assert.equal(result.success, true);
    assert.equal(result.evidence.verification.status, "not_reproduced");
    assert.equal(result.evidence.verification.checks[0].path, "ai-singer/test_contract.py");
    assert.equal(result.evidence.verification.checks[0].total, 1);
  } finally {
    if (previousSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = previousSha;
  }
}));


test("a corrupt task record is isolated, reported, and does not block healthy queued work", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "healthy-task", idempotency_key: "healthy-task-key" }));
  writeFileSync("intelligence/github-native/tasks/queued/corrupt.json", "{not-json");
  const summary = githubNativeTaskQueueSummary();
  assert.equal(summary.queued, 1);
  assert.equal(summary.integrity_errors.length, 1);
  assert.equal(summary.integrity_errors[0].name, "corrupt.json");
  const claim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(claim.task.id, "healthy-task");
}));


test("malformed queued JSON is durably quarantined with byte-exact recovery content", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "healthy-after-quarantine", idempotency_key: "healthy-after-quarantine-key" }));
  const raw = Buffer.from('{"truncated": ');
  const source = "intelligence/github-native/tasks/queued/corrupt.json";
  writeFileSync(source, raw);
  const claim = claimNextGithubNativeTask({ baseSha: sha, now: Date.parse("2026-12-27T00:00:00.000Z") });
  assert.equal(claim.task.id, "healthy-after-quarantine");
  assert.equal(existsSync(source), false);
  const archiveDir = "intelligence/github-native/tasks/quarantined";
  const archiveName = readdirSync(archiveDir).find(name => name.startsWith("corrupt.json."));
  assert.ok(archiveName);
  const archive = JSON.parse(readFileSync(join(archiveDir, archiveName), "utf8"));
  assert.equal(archive.reason, "malformed_json");
  assert.equal(archive.original_filename, "corrupt.json");
  assert.equal(archive.raw_content_base64, raw.toString("base64"));
  assert.equal(createHash("sha256").update(Buffer.from(archive.raw_content_base64, "base64")).digest("hex"), archive.sha256);
}));

test("malformed queued JSON is preserved when a matching lease path exists", () => isolated(() => {
  mkdirSync("intelligence/github-native/tasks/queued", { recursive: true });
  const source = "intelligence/github-native/tasks/queued/lease-owner.json";
  const raw = "{broken-owner";
  writeFileSync(source, raw);
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/lease-owner.json", "{malformed-lease");
  claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(readFileSync(source, "utf8"), raw);
  assert.equal(existsSync("intelligence/github-native/tasks/quarantined"), false);
}));

test("quarantine destination conflicts preserve the malformed source", () => isolated(() => {
  mkdirSync("intelligence/github-native/tasks/queued", { recursive: true });
  const source = "intelligence/github-native/tasks/queued/conflict.json";
  const raw = "{broken-conflict";
  writeFileSync(source, raw);
  const digest = createHash("sha256").update(Buffer.from(raw)).digest("hex");
  mkdirSync("intelligence/github-native/tasks/quarantined", { recursive: true });
  const destination = join("intelligence/github-native/tasks/quarantined", "conflict.json." + digest + ".json");
  writeFileSync(destination, JSON.stringify({ sha256: "different", raw_content_base64: "different" }));
  claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(readFileSync(source, "utf8"), raw);
  assert.equal(JSON.parse(readFileSync(destination, "utf8")).sha256, "different");
}));

test("symlinked and oversized malformed queue entries are preserved", () => isolated(() => {
  mkdirSync("intelligence/github-native/tasks/queued", { recursive: true });
  mkdirSync("outside-queue", { recursive: true });
  writeFileSync("outside-queue/target.json", "{outside-malformed");
  symlinkSync(join(process.cwd(), "outside-queue/target.json"),
    "intelligence/github-native/tasks/queued/symlink.json");
  const oversized = "intelligence/github-native/tasks/queued/oversized.json";
  writeFileSync(oversized, "x".repeat(1024 * 1024 + 1));
  assert.doesNotThrow(() => claimNextGithubNativeTask({ baseSha: sha }));
  assert.equal(existsSync("intelligence/github-native/tasks/queued/symlink.json"), true);
  assert.equal(existsSync(oversized), true);
  assert.equal(existsSync("intelligence/github-native/tasks/quarantined"), false);
}));

test("a malformed lease collision is isolated and cannot crash or steal a queued task", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "lease-collision", idempotency_key: "lease-collision-key" }));
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/lease-collision.json", "{not-json");
  assert.doesNotThrow(() => {
    const claim = claimNextGithubNativeTask({ baseSha: sha });
    assert.equal(claim, null);
  });
  assert.equal(existsSync("intelligence/github-native/tasks/queued/lease-collision.json"), true);
  const summary = githubNativeTaskQueueSummary();
  assert.ok(summary.integrity_errors.some(error => error.status === "leased" && error.name === "lease-collision.json"));
}));


test("queue summary audits quarantined archives and counts only verified byte-exact records", () => isolated(() => {
  const raw = Buffer.from("{damaged-record");
  const digest = createHash("sha256").update(raw).digest("hex");
  const archiveDir = "intelligence/github-native/tasks/quarantined";
  mkdirSync(archiveDir, { recursive: true });
  const archive = {
    schema_version: 1, source_status: "queued", original_filename: "damaged.json",
    sha256: digest, reason: "malformed_json", quarantined_at: "2026-12-27T00:00:00.000Z",
    raw_content_base64: raw.toString("base64")
  };
  writeFileSync(join(archiveDir, "damaged.json." + digest + ".json"), JSON.stringify(archive));
  const summary = githubNativeTaskQueueSummary();
  assert.equal(summary.quarantined, 1);
  assert.equal(summary.integrity_errors, undefined);
}));

test("queue summary reports tampered quarantine archives without counting them", () => isolated(() => {
  const raw = Buffer.from("{damaged-record");
  const digest = createHash("sha256").update(raw).digest("hex");
  const archiveDir = "intelligence/github-native/tasks/quarantined";
  mkdirSync(archiveDir, { recursive: true });
  writeFileSync(join(archiveDir, "damaged.json." + digest + ".json"), JSON.stringify({
    schema_version: 1, source_status: "queued", original_filename: "damaged.json",
    sha256: digest, reason: "malformed_json", quarantined_at: "2026-12-27T00:00:00.000Z",
    raw_content_base64: Buffer.from("{different-record").toString("base64")
  }));
  const summary = githubNativeTaskQueueSummary();
  assert.equal(summary.quarantined, 0);
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "quarantined" && error.reason === "quarantine_archive_digest_mismatch"));
}));

test("queue summary refuses to follow a symlinked quarantine directory", () => isolated(() => {
  mkdirSync("intelligence/github-native/tasks", { recursive: true });
  mkdirSync("outside-quarantine", { recursive: true });
  writeFileSync("outside-quarantine/secret.json", "{}");
  symlinkSync(join(process.cwd(), "outside-quarantine"),
    "intelligence/github-native/tasks/quarantined", "dir");
  const summary = githubNativeTaskQueueSummary();
  assert.equal(summary.quarantined, 0);
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "quarantined" && error.reason === "quarantine_directory_not_regular_directory"));
  assert.deepEqual(readdirSync("outside-quarantine"), ["secret.json"]);
}));

test("untrusted task IDs cannot escape queue directories during claim or lease recovery", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "identity-mismatch", idempotency_key: "identity-mismatch-key" }));
  const queuedPath = "intelligence/github-native/tasks/queued/identity-mismatch.json";
  const record = JSON.parse(readFileSync(queuedPath, "utf8"));
  record.id = "../outside";
  writeFileSync(queuedPath, JSON.stringify(record));
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.equal(existsSync("intelligence/github-native/tasks/outside.json"), false);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/outside.json"), false);

  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/unsafe-lease.json", JSON.stringify({
    ...task({ id: "safe-lease", idempotency_key: "unsafe-lease-key" }), id: "../escape",
    status: "leased", lease_token: "lease-token", lease_expires_at: "2020-01-01T00:00:00.000Z"
  }));
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.ok(recovered.some(item => item.taskId === "unsafe-lease" && item.status === "recovery_conflict"));
  assert.equal(existsSync("intelligence/github-native/tasks/escape.json"), false);
  assert.equal(existsSync("intelligence/github-native/escape.json"), false);
}));


test("malformed terminal collisions remain isolated for stale and invalid queued tasks", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "stale-collision", idempotency_key: "stale-collision-key", base_sha: "b".repeat(40) }));
  enqueueGithubNativeTask(task({ id: "invalid-collision", idempotency_key: "invalid-collision-key" }));
  const invalidPath = "intelligence/github-native/tasks/queued/invalid-collision.json";
  const invalid = JSON.parse(readFileSync(invalidPath, "utf8"));
  invalid.action_type = "not-allowlisted";
  writeFileSync(invalidPath, JSON.stringify(invalid));
  mkdirSync("intelligence/github-native/tasks/failed", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/failed/stale-collision.json", "{broken-terminal");
  writeFileSync("intelligence/github-native/tasks/failed/invalid-collision.json", "{broken-terminal");
  assert.doesNotThrow(() => assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null));
  assert.equal(existsSync("intelligence/github-native/tasks/queued/stale-collision.json"), true);
  assert.equal(existsSync("intelligence/github-native/tasks/queued/invalid-collision.json"), true);
}));


test("root-cause candidate verification checks exact source provenance but never confirms semantics or authorizes patches", () => isolated(() => {
  const previousSha = process.env.GITHUB_SHA;
  const baseSha = previousSha || sha;
  process.env.GITHUB_SHA = baseSha;
  try {
    mkdirSync("scripts", { recursive: true });
    const source = "export function calculate() { return 7; }\n// causal evidence\n";
    writeFileSync("scripts/runtime.mjs", source);
    writeFileSync("scripts/runtime.test.mjs", "import test from \"node:test\";\ntest(\"runtime\", () => {});\n");
    const sourceSha256 = createHash("sha256").update(source).digest("hex");
    const candidateTask = createGithubNativeTask({
      id: "root-cause-verify-runtime",
      idempotency_key: "root-cause-verify-runtime-key",
      title: "Verify root-cause candidate provenance",
      objective: "Verify source hash and evidence line provenance at the recorded base SHA.",
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: "root-cause-" + "a".repeat(40),
        candidatePath: "scripts/runtime.mjs",
        sourceSha256,
        evidenceLines: [2],
        testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "isolated_repair_tests_failed"
      },
      base_sha: baseSha,
      max_attempts: 1
    });
    assert.equal(validateGithubNativeTask(candidateTask).valid, true);
    mkdirSync("intelligence/github-native/review_required", { recursive: true });
    writeFileSync(join("intelligence/github-native/review_required", candidateTask.payload.rootCauseId + ".json"), JSON.stringify({
      id: candidateTask.payload.rootCauseId, status: "source_defect_confirmed",
      source: "github_native_root_cause_analysis", base_sha: baseSha,
      reviewed_candidate_path: candidateTask.payload.candidatePath,
      failure_code: candidateTask.payload.failureCode, test_target_path: candidateTask.payload.testTargetPath,
      verification_task_id: candidateTask.id, patch_authorized: false, scope: { allowed_actions: [] },
      analysis: { classification: "source_defect", candidate_targets: [{
        path: candidateTask.payload.candidatePath, source_sha256: sourceSha256,
        evidence_lines: [2]
      }] }
    }));
    const result = executeGithubNativeTask(candidateTask);
    assert.equal(result.success, true);
    assert.equal(result.evidence.verification.status, "candidate_provenance_verified_test_not_reproduced");
    assert.equal(result.evidence.testVerification.status, "not_reproduced");
    assert.equal(result.evidence.reviewRecordUpdate.success, true);
    const reviewPath = join("intelligence/github-native/review_required", candidateTask.payload.rootCauseId + ".json");
    assert.equal(JSON.parse(readFileSync(reviewPath, "utf8")).candidate_task_verification.test_status, "not_reproduced");
    assert.equal(result.evidence.semanticDefectConfirmed, false);
    assert.equal(result.evidence.patchAuthorized, false);
    assert.deepEqual(result.evidence.allowedActions, []);

    writeFileSync("scripts/runtime.mjs", "export function calculate() { return 8; }\n// changed evidence\n");
    const mismatch = executeGithubNativeTask(candidateTask);
    assert.equal(mismatch.success, false);
    assert.equal(mismatch.evidence.verification.status, "source_hash_mismatch");
    assert.equal(mismatch.evidence.patchAuthorized, false);
    assert.equal(JSON.parse(readFileSync(reviewPath, "utf8")).candidate_task_verification.outcome, "source_hash_mismatch");
  } finally {
    if (previousSha === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = previousSha;
  }
}));

test("root-cause candidate verification tasks bind the original failure evidence without granting patch authority", () => {
  const baselineFailureEvidence = {
    schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
    signatureSha256: "c".repeat(64),
    frames: [{ path: "scripts/runtime.mjs", line: 42, column: 3 }]
  };
  const valid = task({
    action_type: "verify_root_cause_candidate",
    payload: {
      rootCauseId: "root-cause-" + "d".repeat(40),
      candidatePath: "scripts/runtime.mjs",
      sourceSha256: "e".repeat(64),
      evidenceLines: [42],
      testTargetPath: "scripts/runtime.test.mjs",
      failureCode: "repository_tests_failed",
      baselineFailureEvidence
    }
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  assert.equal(valid.requires_ai, false);
  assert.equal(valid.requires_d1, false);
  const malformed = {
    ...valid,
    payload: { ...valid.payload, baselineFailureEvidence: { ...baselineFailureEvidence, signatureSha256: "invalid" } }
  };
  assert.equal(validateGithubNativeTask(malformed).reason, "invalid_root_cause_candidate_verification_payload");
});

test("unexpected queue artifacts are reported without blocking healthy tasks", () => isolated(() => {
  enqueueGithubNativeTask(task({ id: "healthy-artifact-peer", idempotency_key: "healthy-artifact-peer-key" }));
  writeFileSync("intelligence/github-native/tasks/queued/orphan.tmp", "interrupted atomic write");
  const summary = githubNativeTaskQueueSummary();
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "queued" && error.name === "orphan.tmp" &&
    error.reason === "unexpected_task_directory_entry"));
  const claim = claimNextGithubNativeTask({ baseSha: sha });
  assert.equal(claim.task.id, "healthy-artifact-peer");
}));

test("task queue refuses symlinked status directories before reading or writing through them", () => isolated(() => {
  mkdirSync("intelligence/github-native/tasks", { recursive: true });
  mkdirSync("outside-queue", { recursive: true });
  symlinkSync(join(process.cwd(), "outside-queue"),
    "intelligence/github-native/tasks/queued", "dir");
  assert.throws(() => githubNativeTaskQueueSummary(), /unsafe_task_queue_directory/);
  assert.deepEqual(readdirSync("outside-queue"), []);
}));

test("queue summary detects duplicate identities and idempotency keys across states", () => isolated(() => {
  const first = task({ id: "duplicate-id", idempotency_key: "shared-idempotency-key" });
  enqueueGithubNativeTask(first);
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/completed/duplicate-id.json",
    JSON.stringify({ ...first, status: "completed" }));
  const second = task({ id: "different-id", idempotency_key: "shared-idempotency-key" });
  writeFileSync("intelligence/github-native/tasks/queued/different-id.json", JSON.stringify(second));
  const summary = githubNativeTaskQueueSummary();
  assert.ok(summary.integrity_errors.some(error =>
    error.reason === "duplicate_task_id_across_statuses" &&
    error.name === "duplicate-id" && error.conflicting_status === "queued"));
  assert.ok(summary.integrity_errors.some(error =>
    error.reason === "duplicate_task_idempotency_key" &&
    error.name === "duplicate-id" && error.conflicting_task_id === "different-id"));
}));

test("queue summary identifies malformed and expired lease metadata", () => isolated(() => {
  const original = task({ id: "expired-lease", idempotency_key: "expired-lease-key" });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/expired-lease.json";
  const queued = JSON.parse(readFileSync(queuedPath, "utf8"));
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync("intelligence/github-native/tasks/leased/expired-lease.json", JSON.stringify({
    ...queued, status: "leased", lease_token: "expired-token",
    lease_expires_at: "2020-01-01T00:00:00.000Z"
  }));
  const summary = githubNativeTaskQueueSummary({ now: Date.parse("2026-12-27T00:00:00.000Z") });
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "leased" && error.name === "expired-lease" &&
    error.reason === "expired_lease_requires_recovery"));
}));


test("queue summary diagnoses lease recovery collisions without mutating any queue record", () => isolated(() => {
  const original = task({ id: "lease-audit-collision", idempotency_key: "lease-audit-collision-key" });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/lease-audit-collision.json";
  const queuedBytes = readFileSync(queuedPath);
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const lease = {
    ...original, status: "leased", lease_token: "lease-audit-token",
    lease_expires_at: "2027-01-01T00:00:00.000Z"
  };
  const leasePath = "intelligence/github-native/tasks/leased/lease-audit-collision.json";
  writeFileSync(leasePath, JSON.stringify(lease));
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  const terminalPath = "intelligence/github-native/tasks/completed/lease-audit-collision.json";
  writeFileSync(terminalPath, JSON.stringify({
    ...original, idempotency_key: "different-idempotency-key", status: "completed"
  }));
  const leaseBytes = readFileSync(leasePath);
  const terminalBytes = readFileSync(terminalPath);

  const summary = githubNativeTaskQueueSummary({ now: Date.parse("2026-12-27T00:00:00.000Z") });
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "leased" && error.name === "lease-audit-collision" &&
    error.reason === "lease_terminal_record_conflict" && error.conflicting_status === "completed"));
  assert.ok(summary.integrity_errors.some(error =>
    error.status === "leased" && error.name === "lease-audit-collision" &&
    error.reason === "lease_queued_copy_pending_reconciliation" && error.lease_state === "active"));
  assert.deepEqual(readFileSync(queuedPath), queuedBytes);
  assert.deepEqual(readFileSync(leasePath), leaseBytes);
  assert.deepEqual(readFileSync(terminalPath), terminalBytes);
}));


test("lease recovery preserves future leases with missing ownership tokens", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const path = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(path, JSON.stringify({
    ...valid, status: "leased", lease_token: null,
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  const before = readFileSync(path);
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.deepEqual(recovered, [{
    taskId: "task-001", status: "recovery_conflict", reason: "lease_token_missing"
  }]);
  assert.deepEqual(readFileSync(path), before);
}));

test("lease recovery preserves leases with invalid expiry timestamps", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const path = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(path, JSON.stringify({
    ...valid, status: "leased", lease_token: "unresolved-owner",
    lease_expires_at: "not-a-timestamp"
  }));
  const before = readFileSync(path);
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.deepEqual(recovered, [{
    taskId: "task-001", status: "recovery_conflict", reason: "lease_expiry_invalid"
  }]);
  assert.deepEqual(readFileSync(path), before);
}));

test("lease recovery rejects queued-status records with partial lease metadata", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  const path = "intelligence/github-native/tasks/leased/task-001.json";
  writeFileSync(path, JSON.stringify({
    ...valid, status: "queued", attempts: 1, lease_token: "partial-owner"
  }));
  const before = readFileSync(path);
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.deepEqual(recovered, [{
    taskId: "task-001", status: "recovery_conflict",
    reason: "incomplete_claim_lease_metadata_conflict"
  }]);
  assert.deepEqual(readFileSync(path), before);
}));


test("lease recovery preserves a lease when terminal task definition conflicts", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  const completedPath = "intelligence/github-native/tasks/completed/task-001.json";
  writeFileSync(leasedPath, JSON.stringify({
    ...valid, status: "leased", lease_token: "expired-owner",
    lease_expires_at: "2020-01-01T00:00:00.000Z"
  }));
  writeFileSync(completedPath, JSON.stringify({
    ...valid, objective: "A different task definition with same idempotency key",
    status: "completed", result: { success: true }
  }));
  const leaseBefore = readFileSync(leasedPath);
  const terminalBefore = readFileSync(completedPath);
  assert.deepEqual(recoverExpiredGithubNativeTaskLeases({ now: Date.now() }), [
    { taskId: "task-001", status: "recovery_conflict" }
  ]);
  assert.deepEqual(readFileSync(leasedPath), leaseBefore);
  assert.deepEqual(readFileSync(completedPath), terminalBefore);
  const summary = githubNativeTaskQueueSummary();
  assert.ok(summary.integrity_errors.some(error =>
    error.reason === "lease_terminal_record_conflict"
  ));
}));

test("active lease recovery does not retire a queued copy with conflicting task definition", () => isolated(() => {
  const valid = task();
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  mkdirSync("intelligence/github-native/tasks/queued", { recursive: true });
  const leasedPath = "intelligence/github-native/tasks/leased/task-001.json";
  const queuedPath = "intelligence/github-native/tasks/queued/task-001.json";
  writeFileSync(leasedPath, JSON.stringify({
    ...valid, status: "leased", attempts: 1, lease_token: "active-owner",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  writeFileSync(queuedPath, JSON.stringify({
    ...valid, objective: "A different task definition with same idempotency key",
    status: "queued", attempts: 0
  }));
  const queuedBefore = readFileSync(queuedPath);
  const recovered = recoverExpiredGithubNativeTaskLeases({ now: Date.now() });
  assert.deepEqual(recovered, [{
    taskId: "task-001", status: "recovery_conflict",
    reason: "lease_queued_record_conflict"
  }]);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
  assert.equal(existsSync(leasedPath), true);
}));


test("enqueue rejects reuse of an idempotency key for a different task definition", () => isolated(() => {
  const original = task({ id: "idem-definition-original", idempotency_key: "shared-definition-key" });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/idem-definition-original.json";
  const before = readFileSync(queuedPath);
  assert.throws(() => enqueueGithubNativeTask(task({
    id: "idem-definition-conflict", idempotency_key: "shared-definition-key",
    objective: "A different objective under the same idempotency key"
  })), /task_idempotency_definition_conflict/);
  assert.deepEqual(readFileSync(queuedPath), before);
  assert.equal(existsSync("intelligence/github-native/tasks/queued/idem-definition-conflict.json"), false);
}));

test("stale-base claim preserves queued work when a terminal record has a conflicting definition", () => isolated(() => {
  const original = task({ id: "stale-definition-conflict", idempotency_key: "stale-definition-conflict-key", base_sha: "b".repeat(40) });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/stale-definition-conflict.json";
  const terminalPath = "intelligence/github-native/tasks/completed/stale-definition-conflict.json";
  mkdirSync("intelligence/github-native/tasks/completed", { recursive: true });
  writeFileSync(terminalPath, JSON.stringify({
    ...original, objective: "Conflicting terminal definition", status: "completed"
  }));
  const queuedBefore = readFileSync(queuedPath);
  const terminalBefore = readFileSync(terminalPath);
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
  assert.deepEqual(readFileSync(terminalPath), terminalBefore);
  assert.equal(existsSync("intelligence/github-native/tasks/failed/stale-definition-conflict.json"), false);
}));

test("invalid-task claim preserves queued work when a terminal record has a conflicting definition", () => isolated(() => {
  const original = task({ id: "invalid-definition-conflict", idempotency_key: "invalid-definition-conflict-key" });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/invalid-definition-conflict.json";
  const terminalPath = "intelligence/github-native/tasks/failed/invalid-definition-conflict.json";
  const invalidQueued = { ...original, action_type: "not-allowlisted" };
  writeFileSync(queuedPath, JSON.stringify(invalidQueued));
  mkdirSync("intelligence/github-native/tasks/failed", { recursive: true });
  writeFileSync(terminalPath, JSON.stringify({
    ...original, status: "failed", result: { success: false, error_code: "prior_failure" }
  }));
  const queuedBefore = readFileSync(queuedPath);
  const terminalBefore = readFileSync(terminalPath);
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
  assert.deepEqual(readFileSync(terminalPath), terminalBefore);
}));

test("lease publication race preserves queued work when the winning lease has a conflicting definition", () => isolated(() => {
  const original = task({ id: "lease-definition-conflict", idempotency_key: "lease-definition-conflict-key" });
  enqueueGithubNativeTask(original);
  const queuedPath = "intelligence/github-native/tasks/queued/lease-definition-conflict.json";
  const leasePath = "intelligence/github-native/tasks/leased/lease-definition-conflict.json";
  mkdirSync("intelligence/github-native/tasks/leased", { recursive: true });
  writeFileSync(leasePath, JSON.stringify({
    ...original, objective: "A different lease definition", status: "leased",
    attempts: 1, lease_token: "other-worker-token",
    lease_expires_at: new Date(Date.now() + 60_000).toISOString()
  }));
  const queuedBefore = readFileSync(queuedPath);
  const leaseBefore = readFileSync(leasePath);
  assert.equal(claimNextGithubNativeTask({ baseSha: sha }), null);
  assert.deepEqual(readFileSync(queuedPath), queuedBefore);
  assert.deepEqual(readFileSync(leasePath), leaseBefore);
}));

test("generic diagnostic batches accept up to the shared 40-file cap and reject larger batches", () => {
  const targetPaths = Array.from({ length: 40 }, (_, index) =>
    "scripts/generic-batch-" + String(index).padStart(2, "0") + ".mjs");
  const valid = createGithubNativeTask({
    id: "generic-batch-40", idempotency_key: "generic-batch-40-key",
    title: "Inspect generic diagnostic batch",
    objective: "Inspect a bounded same-code batch of exact repository source targets.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: targetPaths, diagnostic: {
      rootCauseKey: "generic_runtime_invariant",
      findingCodes: ["custom_runtime_invariant_failed"],
      severity: "high", digest: "d".repeat(64),
      targetPath: targetPaths[0], targetPaths
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  const oversizedPaths = [...targetPaths, "scripts/generic-batch-overflow.mjs"];
  const oversized = {
    ...valid, id: "generic-batch-41", idempotency_key: "generic-batch-41-key",
    payload: { paths: oversizedPaths, diagnostic: {
      ...valid.payload.diagnostic, targetPaths: oversizedPaths
    }}
  };
  assert.deepEqual(validateGithubNativeTask(oversized), {
    valid: false, reason: "invalid_generic_diagnostic_batch_targets"
  });
});

test("accepts unclassified exact-test failure triage with an allowlisted CommonJS test target", () => {
  const testTargetPath = "scripts/unclassified-runtime.test.cjs";
  const sourceTargetPath = "scripts/unclassified_runtime_source.py";
  const valid = createGithubNativeTask({
    id: "unclassified-test-triage", idempotency_key: "unclassified-test-triage-key",
    title: "Reproduce an unclassified exact test failure",
    objective: "Run only the exact allowlisted test artifact read-only at the diagnostic base SHA.",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: [testTargetPath], diagnostic: {
      rootCauseKey: "repair_test_verification",
      findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["unclassified_test_failure"],
      severity: "medium", digest: "e".repeat(64), testTargetPath, sourceTargetPath
    }},
    base_sha: sha
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
});


test("root-cause candidate intake accepts the full 40-source evidence batch and TypeScript paths", () => {
  const candidates = Array.from({ length: 40 }, (_, index) =>
    "scripts/candidate-" + String(index).padStart(2, "0") + (index % 2 ? ".tsx" : ".ts"));
  const valid = task({
    id: "root-cause-candidates-40",
    idempotency_key: "root-cause-candidates-40",
    action_type: "diagnostic_finding_inspection",
    payload: { paths: ["scripts/failure.test.mjs"], diagnostic: {
      rootCauseKey: "test_failure_root_cause",
      findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["isolated_repair_tests_failed"],
      severity: "high",
      testTargetPath: "scripts/failure.test.mjs",
      sourceCandidatePaths: candidates,
      digest: "f".repeat(64)
    }}
  });
  assert.equal(validateGithubNativeTask(valid).valid, true);
  const overflow = {
    ...valid,
    id: "root-cause-candidates-41",
    idempotency_key: "root-cause-candidates-41",
    payload: { ...valid.payload, diagnostic: {
      ...valid.payload.diagnostic,
      sourceCandidatePaths: [...candidates, "scripts/candidate-40.ts"]
    }}
  };
  assert.equal(validateGithubNativeTask(overflow).reason, "invalid_diagnostic_finding_payload");
});


test("root-cause candidate verification accepts JSX and TypeScript source extensions", () => {
  const baselineFailureEvidence = {
    schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
    signatureSha256: "c".repeat(64),
    frames: [{ path: "scripts/runtime.tsx", line: 12, column: 3 }]
  };
  const candidatePaths = [
    "scripts/runtime.jsx", "scripts/runtime.ts", "scripts/runtime.tsx",
    "api/adapter.ts", "lib/view.tsx", "server/worker.js",
    "services/task.mjs", "workers/edge.ts", "utils/helper.py",
    "worker.js", "instrument-sampler.js"
  ];
  for (const [index, candidatePath] of candidatePaths.entries()) {
    const candidate = task({
      id: "verify-source-path-" + index,
      idempotency_key: "verify-source-path-" + index,
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: "root-cause-" + "e".repeat(40),
        candidatePath,
        sourceSha256: "d".repeat(64),
        evidenceLines: [12],
        testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "repository_tests_failed",
        baselineFailureEvidence
      }
    });
    assert.equal(validateGithubNativeTask(candidate).valid, true, candidatePath);
  }
});


test("root-cause candidate verification accepts root-level Worker source files", () => {
  const baselineFailureEvidence = {
    schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
    signatureSha256: "c".repeat(64),
    frames: [{ path: "worker.js", line: 42, column: 3 }]
  };
  for (const candidatePath of ["worker.js", "instrument-sampler.js"]) {
    const candidate = task({
      id: "verify-root-" + candidatePath.replace(/[^a-z0-9]/gi, "-"),
      idempotency_key: "verify-root-" + candidatePath.replace(/[^a-z0-9]/gi, "-"),
      action_type: "verify_root_cause_candidate",
      payload: {
        rootCauseId: "root-cause-" + "f".repeat(40),
        candidatePath,
        sourceSha256: "d".repeat(64),
        evidenceLines: [42],
        testTargetPath: "scripts/runtime.test.mjs",
        failureCode: "repository_tests_failed",
        baselineFailureEvidence
      }
    });
    assert.equal(validateGithubNativeTask(candidate).valid, true, candidatePath);
  }
});

test("root-cause candidate verification retains 20 evidence lines and rejects overflow", () => {
  const baselineFailureEvidence = {
    schemaVersion: 1, failureClass: "assertion", total: 1, failed: 1,
    signatureSha256: "c".repeat(64), frames: [{ path: "scripts/runtime.tsx", line: 12, column: 3 }]
  };
  const makeTask = evidenceLines => task({
    id: "verify-evidence-lines-" + evidenceLines.length,
    idempotency_key: "verify-evidence-lines-" + evidenceLines.length,
    action_type: "verify_root_cause_candidate",
    payload: {
      rootCauseId: "root-cause-" + "e".repeat(40),
      candidatePath: "scripts/runtime.tsx",
      sourceSha256: "d".repeat(64),
      evidenceLines,
      testTargetPath: "scripts/runtime.test.mjs",
      failureCode: "repository_tests_failed",
      baselineFailureEvidence
    }
  });
  assert.equal(validateGithubNativeTask(makeTask(Array.from({ length: 20 }, (_, i) => i + 1))).valid, true);
  assert.throws(() => makeTask(Array.from({ length: 21 }, (_, i) => i + 1)),
    /invalid_root_cause_candidate_verification_payload/);
});


test("root-cause candidate verification tasks can be selected by action and exact base SHA", () => isolated(() => {
  const candidate = task({
    id: "root-cause-verify-candidate-001",
    idempotency_key: "root-cause-verify-candidate-001-key",
    action_type: "verify_root_cause_candidate",
    payload: {
      rootCauseId: "root-cause-" + "b".repeat(40),
      candidatePath: "scripts/runtime.mjs",
      sourceSha256: "c".repeat(64),
      evidenceLines: [12],
      testTargetPath: "scripts/runtime.test.mjs",
      failureCode: "repository_tests_failed"
    }
  });
  enqueueGithubNativeTask(candidate);
  enqueueGithubNativeTask(task({ id: "ordinary-inspection-001", idempotency_key: "ordinary-inspection-001-key" }));
  enqueueGithubNativeTask(task({
    id: "stale-root-cause-001", idempotency_key: "stale-root-cause-001-key",
    action_type: "verify_root_cause_candidate", base_sha: "d".repeat(40),
    payload: { ...candidate.payload, rootCauseId: "root-cause-" + "e".repeat(40) }
  }));
  assert.deepEqual(findNextQueuedGithubNativeTask({
    actionType: "verify_root_cause_candidate", baseSha: sha
  }), { id: candidate.id, action_type: "verify_root_cause_candidate", base_sha: sha });
  assert.equal(findNextQueuedGithubNativeTask({
    actionType: "verify_root_cause_candidate", baseSha: "f".repeat(40)
  }), null);
  assert.equal(findNextQueuedGithubNativeTask({ actionType: "untrusted_action", baseSha: sha }), null);
}));


test("bounded workflow drains one exact-SHA root-cause candidate verification before repair execution", () => {
  const workflow = readFileSync(new URL("../.github/workflows/intelligence-github-native-bounded-repair.yml", import.meta.url), "utf8");
  const verify = workflow.indexOf("Execute one queued root-cause candidate verification");
  const repair = workflow.indexOf("Drain all eligible repair missions and open verified PRs");
  assert.ok(verify >= 0 && repair > verify);
  const step = workflow.slice(verify, repair);
  assert.match(step, /findNextQueuedGithubNativeTask/);
  assert.match(step, /actionType: "verify_root_cause_candidate"/);
  assert.match(step, /baseSha: String\(process\.env\.GITHUB_SHA/);
  assert.match(step, /runOneGithubNativeTask\(\{ taskId: task\.id \}\)/);
});
