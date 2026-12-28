import test from "node:test";
import assert from "node:assert/strict";
import { groupDiagnosticFindings } from "./intelligence-diagnostic-clustering.mjs";

test("grouping preserves bounded source candidate paths on exact test targets", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "isolated_repair_tests_failed",
    severity: "medium",
    testTargetPath: "scripts/example.test.mjs",
    sourceCandidatePaths: ["scripts/first.mjs", "scripts/second.mjs"],
    sourceCandidatePathsTruncated: 2
  }]);
  assert.deepEqual(groups[0].findingTargets[0].sourceCandidatePaths, [
    "scripts/first.mjs", "scripts/second.mjs"
  ]);
  assert.equal(groups[0].findingTargets[0].sourceCandidatePathsTruncated, 2);
});

test("groups repeated syntax findings as one likely shared root cause", () => {
  const groups = groupDiagnosticFindings([
    { code: "critical_source_syntax_invalid", severity: "high", targetPath: "scripts/a.mjs" },
    { code: "critical_source_syntax_invalid", severity: "high", targetPath: "scripts/b.mjs" },
    { code: "protected_source_syntax_invalid", severity: "medium", targetPath: "scripts/c.mjs" }
  ]);
  assert.equal(groups.length, 1); assert.equal(groups[0].rootCauseKey, "source_syntax");
  assert.equal(groups[0].count, 3); assert.equal(groups[0].recurrence, "frequent");
  assert.deepEqual(groups[0].affectedTargets, ["scripts/a.mjs", "scripts/b.mjs", "scripts/c.mjs"]);
  assert.deepEqual(groups[0].findingTargets, [
    { code: "critical_source_syntax_invalid", targetPath: "scripts/a.mjs", targetKind: "source", severity: "high" },
    { code: "critical_source_syntax_invalid", targetPath: "scripts/b.mjs", targetKind: "source", severity: "high" },
    { code: "protected_source_syntax_invalid", targetPath: "scripts/c.mjs", targetKind: "source", severity: "medium" }
  ]);
  assert.equal(groups[0].maxSeverity, "high");
});
test("keeps unrelated root causes separate and orders higher severity first", () => {
  const groups = groupDiagnosticFindings([
    { code: "queue_json_corrupt", severity: "medium" },
    { code: "critical_source_syntax_invalid", severity: "high" },
    { code: "missing_relative_import", severity: "high" }
  ]);
  assert.deepEqual(groups.map(group => group.rootCauseKey), ["module_resolution", "source_syntax", "queue_integrity"]);
  assert.equal(groups[0].recurrence, "single");
});
test("does not leak finding details or arbitrary payload fields", () => {
  const groups = groupDiagnosticFindings([{ code: "queue_read_failed", severity: "high", detail: "private-token-must-not-appear", secret: "hidden" }]);
  assert.equal(JSON.stringify(groups).includes("private-token"), false);
  assert.equal(JSON.stringify(groups).includes("hidden"), false);
});
test("ignores malformed findings and preserves every grouped target", () => {
  const groups = groupDiagnosticFindings([null, {}, { code: "" }, ...Array.from({ length: 25 }, (_, index) => ({ code: "queue_json_corrupt", severity: "medium", targetPath: "queue/" + index + ".json" }))]);
  assert.equal(groups.length, 1); assert.equal(groups[0].count, 25); assert.equal(groups[0].affectedTargets.length, 25);
});

test("separates recent mission failures by their allowlisted underlying failure code", () => {
  const groups = groupDiagnosticFindings([
    { code: "recent_github_native_mission_failure", failureCode: "ai_model_request_failed", severity: "medium" },
    { code: "recent_github_native_mission_failure", failureCode: "ai_model_request_failed", severity: "medium" },
    { code: "recent_github_native_mission_failure", failureCode: "stale_repair_mission_base", severity: "medium" },
    { code: "recent_github_native_mission_failure", failureCode: "isolated_test_authoring_failed", severity: "medium" },
    { code: "failed_mission_outcome_unrecognized", severity: "medium" }
  ]);
  assert.deepEqual(groups.map(group => group.rootCauseKey).sort(), [
    "ai_transport", "queue_integrity", "stale_mission", "test_authoring"
  ]);
  const ai = groups.find(group => group.rootCauseKey === "ai_transport");
  assert.equal(ai.count, 2);
  assert.deepEqual(ai.failureCodes, ["ai_model_request_failed"]);
  assert.equal(groups.find(group => group.rootCauseKey === "stale_mission").count, 1);
  assert.equal(groups.find(group => group.rootCauseKey === "test_authoring").count, 1);
});

test("isolates terminal repair branch conflicts into a manual-review root cause", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "repair_branch_integrity_conflict",
    severity: "high"
  }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rootCauseKey, "repair_branch_integrity");
  assert.deepEqual(groups[0].failureCodes, ["repair_branch_integrity_conflict"]);
  assert.equal(groups[0].maxSeverity, "high");
  assert.deepEqual(groups[0].affectedTargets, []);
});

test("keeps test targets distinct from source targets in grouped findings", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure", failureCode: "isolated_test_authoring_failed",
    severity: "medium", targetPath: "src/application.js", targetKind: "source",
    testTargetPath: "scripts/application.test.mjs", testTargetKind: "test"
  }]);
  assert.equal(groups[0].rootCauseKey, "test_authoring");
  assert.deepEqual(groups[0].findingTargets, [
    { code: "recent_github_native_mission_failure", failureCode: "isolated_test_authoring_failed", targetPath: "src/application.js", targetKind: "source", severity: "medium" },
    { code: "recent_github_native_mission_failure", failureCode: "isolated_test_authoring_failed", targetPath: "scripts/application.test.mjs", targetKind: "test", severity: "medium" }
  ]);
});
test("untrusted failure-code values cannot override the generic finding classification", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "private-token-or/arbitrary/path",
    severity: "medium"
  }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rootCauseKey, "finding:recent_github_native_mission_failure");
  assert.equal(JSON.stringify(groups).includes("private-token"), false);
});


test("preserves bounded missing import specifiers for exact diagnostic intake", () => {
  const groups = groupDiagnosticFindings([{
    code: "relative_import_target_missing", severity: "high",
    targetPath: "scripts/app.mjs", missingSpecifier: "./missing-module.mjs"
  }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].findingTargets, [{
    code: "relative_import_target_missing", targetPath: "scripts/app.mjs",
    targetKind: "source", severity: "high", missingSpecifier: "./missing-module.mjs"
  }]);
});

test("preserves exact per-control evidence for accessible-name findings", () => {
  const groups = groupDiagnosticFindings([{
    code: "html_control_accessible_name_missing", severity: "medium",
    targetPath: "pages/form.html", controlEvidence: [
      { controlIndex: 2, tag: "input", id: "email", sourceSha256: "a".repeat(64) },
      { controlIndex: 3, tag: "button", id: "submit", sourceSha256: "b".repeat(64) }
    ]
  }]);
  const targets = groups[0].findingTargets.filter(item => Number.isSafeInteger(item.controlIndex));
  assert.deepEqual(targets.map(item => ({
    targetPath: item.targetPath, controlIndex: item.controlIndex,
    controlTag: item.controlTag, controlId: item.controlId,
    controlSourceSha256: item.controlSourceSha256
  })), [
    { targetPath: "pages/form.html", controlIndex: 2, controlTag: "input", controlId: "email", controlSourceSha256: "a".repeat(64) },
    { targetPath: "pages/form.html", controlIndex: 3, controlTag: "button", controlId: "submit", controlSourceSha256: "b".repeat(64) }
  ]);
});

test("does not truncate exact diagnostic targets or control evidence", () => {
  const controlEvidence = Array.from({ length: 45 }, (_, index) => ({
    controlIndex: index + 1, tag: "input", id: "field-" + index,
    sourceSha256: String(index + 1).padStart(64, "0")
  }));
  const groups = groupDiagnosticFindings([{
    code: "html_control_accessible_name_missing", severity: "medium",
    targetPath: "pages/form.html", controlEvidence
  }]);
  assert.equal(groups[0].findingTargets.filter(item => Number.isSafeInteger(item.controlIndex)).length, 45);
});

test("preserves CSS reference kind for provenance-bound inline-style repair tasks", () => {
  const groups = groupDiagnosticFindings([{
    code: "css_asset_target_missing", severity: "high",
    targetPath: "pages/home.html", referencedTargetPath: "pages/theme.css",
    referenceSource: "./theme.css", referenceKind: "import",
    referenceIndex: 1, inlineStyleIndex: 2
  }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].findingTargets, [{
    code: "css_asset_target_missing", targetPath: "pages/home.html",
    targetKind: "source", severity: "high",
    referencedTargetPath: "pages/theme.css", referenceSource: "./theme.css",
    referenceKind: "import", referenceIndex: 1, inlineStyleIndex: 2
  }]);
});

test("preserves the effective failure code on each wrapped mission target", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "queue_scan_limit_exceeded",
    severity: "high",
    targetPath: "scripts/intelligence-github-native-tick.mjs"
  }]);
  assert.equal(groups[0].rootCauseKey, "queue_integrity");
  assert.deepEqual(groups[0].findingTargets, [{
    code: "recent_github_native_mission_failure",
    failureCode: "queue_scan_limit_exceeded",
    targetPath: "scripts/intelligence-github-native-tick.mjs",
    targetKind: "source",
    severity: "high"
  }]);
});


test("preserves exact mission failure timestamps on grouped test targets", () => {
  const grouped = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "repository_tests_failed",
    testTargetPath: "scripts/current.test.mjs",
    testTargetKind: "test",
    failureObservedAt: "2026-12-27T02:00:00.000Z",
    severity: "medium"
  }]);
  assert.equal(grouped[0].findingTargets[0].failureObservedAt, "2026-12-27T02:00:00.000Z");
});


test("D1 runtime evidence takes grouping priority over a generic repair-test failure code", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "isolated_repair_tests_failed",
    repairFailureClass: "environment_network",
    repairFailureClasses: ["environment_network", "d1_internal_error"],
    severity: "medium"
  }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rootCauseKey, "d1_runtime");
  assert.deepEqual(groups[0].repairFailureClasses, ["d1_internal_error", "environment_network"]);
});

test("groups generic migration failures separately from D1 schema failures", () => {
  const groups = groupDiagnosticFindings([
    {
      code: "recent_github_native_mission_failure",
      failureCode: "unclassified_repair_failure",
      repairFailureClass: "migration_failure",
      repairFailureClasses: ["migration_failure"],
      severity: "medium"
    },
    {
      code: "recent_github_native_mission_failure",
      failureCode: "unclassified_repair_failure",
      repairFailureClass: "d1_schema_mismatch",
      repairFailureClasses: ["d1_schema_mismatch"],
      severity: "medium"
    }
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(group => group.rootCauseKey).sort(), ["d1_runtime", "migration"]);
});

test("preserves evidence-only paths without promoting them to repair targets", () => {
  const groups = groupDiagnosticFindings([
    { code: "workflow_yaml_invalid", severity: "high", evidencePath: ".github/workflows/runner.yml" },
    { code: "repository_scan_incomplete", severity: "high", evidencePaths: ["src/blocked.tsx", "scripts/unreadable.mjs", "../escape.mjs", "/absolute.mjs"] }
  ]);
  const workflow = groups.find(group => group.rootCauseKey === "workflow_configuration");
  const coverage = groups.find(group => group.rootCauseKey === "repository_scan_coverage");
  assert.deepEqual(workflow.evidencePaths, [".github/workflows/runner.yml"]);
  assert.deepEqual(workflow.affectedTargets, []);
  assert.equal(workflow.findingTargets, undefined);
  assert.deepEqual(coverage.evidencePaths, ["scripts/unreadable.mjs", "src/blocked.tsx"]);
  assert.deepEqual(coverage.affectedTargets, []);
  assert.equal(coverage.findingTargets, undefined);
});


test("does not truncate validated evidence-only paths", () => {
  const paths = Array.from({ length: 90 }, (_, index) => "src/evidence-" + index + ".tsx");
  const groups = groupDiagnosticFindings([{ code: "unsupported_source_syntax_scan", severity: "high", evidencePaths: paths }]);
  assert.equal(groups[0].evidencePaths.length, 90);
  assert.deepEqual(groups[0].evidencePaths, [...paths].sort());
});


test("groups D1 runtime failures by safe class without changing the repair failure code", () => {
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "unclassified_repair_failure",
    repairFailureClass: "d1_internal_error",
    repairFailureClasses: ["d1_internal_error"],
    repairFailureContext: { stage: "recover_expired_max_attempts", operation: "task_claim" },
    severity: "medium",
    targetPath: "scripts/intelligence-github-native-task-queue.mjs"
  }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rootCauseKey, "d1_runtime");
  assert.deepEqual(groups[0].failureCodes, ["unclassified_repair_failure"]);
  assert.deepEqual(groups[0].repairFailureClasses, ["d1_internal_error"]);
  assert.deepEqual(groups[0].repairFailureContexts, [{ stage: "recover_expired_max_attempts", operation: "task_claim" }]);
  assert.equal(groups[0].findingTargets[0].failureCode, "unclassified_repair_failure");
  assert.equal(groups[0].findingTargets[0].repairFailureClass, undefined);
});

 
test("preserves all 40 bounded source candidates in grouped diagnostic evidence", () => {
  const sourceCandidatePaths = Array.from({ length: 40 }, (_, index) =>
    "scripts/candidate-" + index + ".mjs");
  const groups = groupDiagnosticFindings([{
    code: "recent_github_native_mission_failure",
    failureCode: "unclassified_test_failure",
    testTargetPath: "scripts/runtime.test.mjs",
    sourceCandidatePaths,
    sourceCandidatePathsTruncated: 3,
    severity: "high"
  }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].findingTargets[0].sourceCandidatePaths, [...sourceCandidatePaths].sort());
  assert.equal(groups[0].findingTargets[0].sourceCandidatePathsTruncated, 3);
});
