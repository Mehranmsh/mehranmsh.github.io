import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDiagnosticInspectionTask, buildDiagnosticInspectionTaskFromReport, prioritizeCompletedTriageTask } from "./intelligence-github-native-diagnostic-bridge.mjs";
import { analyzeRecentGithubNativeFailures } from "./intelligence-github-native-failure-diagnostics.mjs";
import { groupDiagnosticFindings } from "./intelligence-diagnostic-clustering.mjs";

test("turns one high severity path-scoped diagnostic into a provenance-bound D1-free task", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-diagnostic-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "12345", diagnostics: {
      baseSha, findingGroups: [{ rootCauseKey: "source_syntax", maxSeverity: "high",
        findingCodes: ["critical_source_syntax_invalid"], affectedTargets: ["scripts/example.mjs", "pages/index.html", "../../secrets.txt"],
        findingTargets: [{ code: "critical_source_syntax_invalid", targetPath: "scripts/example.mjs", severity: "high" }] }]
    }});
    assert.equal(result.queued, true);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.equal(task.action_type, "diagnostic_finding_inspection");
    assert.equal(task.base_sha, baseSha);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
    assert.deepEqual(task.payload.paths, ["scripts/example.mjs"]);
    assert.equal(task.payload.diagnostic.rootCauseKey, "source_syntax");
    assert.equal(task.payload.diagnostic.targetPath, "scripts/example.mjs");
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("binds syntax diagnosis to one exact JavaScript target and hashes that target", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-syntax-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "c".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "98765", diagnostics: {
      baseSha, findingGroups: [{ rootCauseKey: "source_syntax", maxSeverity: "high",
        findingCodes: ["critical_source_syntax_invalid"],
        affectedTargets: ["scripts/a-other.mjs", "scripts/z-broken.mjs", "pages/index.html"],
        findingTargets: [{ code: "critical_source_syntax_invalid", targetPath: "scripts/z-broken.mjs", severity: "high" }] }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/z-broken.mjs"]);
    assert.equal(task.payload.diagnostic.targetPath, "scripts/z-broken.mjs");
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("prefers an exactly target-linked syntax group over an earlier unsupported group", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-syntax-priority-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "13579", diagnostics: {
      baseSha: "e".repeat(40),
      findingGroups: [
        { rootCauseKey: "module_resolution", maxSeverity: "high",
          findingCodes: ["relative_import_target_missing"], affectedTargets: ["scripts/a.mjs"] },
        { rootCauseKey: "source_syntax", maxSeverity: "high",
          findingCodes: ["critical_source_syntax_invalid"], affectedTargets: ["scripts/b.mjs"],
          findingTargets: [{ code: "critical_source_syntax_invalid", targetPath: "scripts/b.mjs", severity: "high" }] }
      ]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/b.mjs"]);
    assert.equal(task.payload.diagnostic.targetPath, "scripts/b.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("refuses syntax diagnosis when the exact finding-to-path link is missing", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-unlinked-syntax-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "24680", diagnostics: {
      baseSha: "d".repeat(40),
      findingGroups: [{ rootCauseKey: "source_syntax", maxSeverity: "high",
        findingCodes: ["critical_source_syntax_invalid"],
        affectedTargets: ["scripts/a.mjs", "scripts/z.mjs"] }]
    }});
    assert.equal(result.queued, false);
    assert.equal(result.reason, "no_actionable_path_scoped_finding");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("queues low-severity unknown findings when an exact source path is linked, but rejects unscoped findings", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-low-severity-generic-bridge-"));
  try {
    process.chdir(root);
    const code = "minor_runtime_invariant_failed";
    const targetPath = "scripts/a.mjs";
    const result = buildDiagnosticInspectionTask({ runId: "1", diagnostics: {
      baseSha: "a".repeat(40), findingGroups: [{
        rootCauseKey: "minor_runtime_invariant", maxSeverity: "low",
        findingCodes: [code], affectedTargets: [targetPath],
        findingTargets: [{ code, targetPath, severity: "low", detail: "Low-severity source finding." }]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, [targetPath]);
    assert.equal(task.payload.diagnostic.severity, "low");
    assert.deepEqual(task.payload.diagnostic.findingCodes, [code]);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
  assert.equal(buildDiagnosticInspectionTask({ runId: "2", diagnostics: {
    baseSha: "b".repeat(40), findingGroups: [{ rootCauseKey: "html_asset", maxSeverity: "high",
      findingCodes: ["missing_asset"], affectedTargets: ["pages/index.html"] }]
  }}).reason, "no_actionable_path_scoped_finding");
});
test("queues a medium-severity deterministic finding only with its exact target path", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-deterministic-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "f".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "24680", diagnostics: {
      baseSha, findingGroups: [{ rootCauseKey: "finding:standalone_debugger_statement",
        maxSeverity: "medium", findingCodes: ["standalone_debugger_statement"],
        affectedTargets: ["scripts/example.js", "pages/index.html"],
        findingTargets: [{ code: "standalone_debugger_statement", targetPath: "scripts/example.js", severity: "medium" }] }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/example.js"]);
    assert.equal(task.payload.diagnostic.targetPath, "scripts/example.js");
    assert.deepEqual(task.payload.diagnostic.findingCodes, ["standalone_debugger_statement"]);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});



test("HTML and CSS bridge selects only targets with the required source extension", () => {
  const cases = [
    { code: "css_asset_target_missing", valid: "pages/home.html", invalid: "scripts/not-a-style.js" },
    { code: "html_script_target_missing", valid: "pages/home.html", invalid: "assets/css/not-a-page.css" }
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const previous = process.cwd();
    const root = mkdtempSync(join(tmpdir(), "mehran-html-css-bridge-"));
    try {
      process.chdir(root);
      const result = buildDiagnosticInspectionTask({ runId: String(65000 + index), diagnostics: {
        baseSha: "b".repeat(40),
        findingGroups: [{
          rootCauseKey: item.code, maxSeverity: "high", findingCodes: [item.code],
          affectedTargets: [item.valid, item.invalid],
          findingTargets: [
            { code: item.code, targetPath: item.valid, severity: "high", ...(item.code === "css_asset_target_missing" ? { referenceKind: "import", referencedTargetPath: "assets/css/site.css", referenceSource: "@import url(assets/css/site.css)", referenceIndex: 1 } : { referencedTargetPath: "assets/js/app.mjs", referenceSource: "<script src=assets/js/app.mjs>", referenceIndex: 1, referenceTag: "script", referenceAttribute: "src" }) },
            { code: item.code, targetPath: item.invalid, severity: "high" }
          ]
        }]
      }});
      assert.equal(result.queued, true, item.code);
      const file = readdirSync("intelligence/github-native/tasks/queued")[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
      assert.deepEqual(task.payload.paths, [item.valid]);
      assert.equal(task.payload.diagnostic.targetPath, item.valid);
    } finally {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("does not enqueue test-authoring failures as application-source repair inspections", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-test-failure-bridge-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "97531", diagnostics: {
      baseSha: "9".repeat(40), findingGroups: [{
        rootCauseKey: "test_authoring", maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_test_authoring_failed"],
        affectedTargets: ["scripts/application.test.mjs"],
        findingTargets: [{ code: "recent_github_native_mission_failure",
          targetPath: "scripts/application.test.mjs", targetKind: "test", severity: "medium" }]
      }]
    }});
    assert.equal(result.queued, false);
    assert.equal(result.reason, "no_actionable_path_scoped_finding");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});
test("queues all 240 exact-path homogeneous deterministic findings as one bounded batch", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-deterministic-batch-"));
  try {
    process.chdir(root);
    const targets = Array.from({ length: 240 }, (_, index) =>
      "scripts/batch-" + String(index).padStart(3, "0") + ".js");
    const result = buildDiagnosticInspectionTask({ runId: "86420", diagnostics: {
      baseSha: "a".repeat(40),
      findingGroups: [{ rootCauseKey: "finding:standalone_debugger_statement",
        maxSeverity: "medium", findingCodes: ["standalone_debugger_statement"],
        affectedTargets: targets,
        findingTargets: targets.map(targetPath => ({
          code: "standalone_debugger_statement", targetPath, severity: "medium"
        })) }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.equal(task.payload.paths.length, 240);
    assert.deepEqual(task.payload.paths, targets);
    assert.deepEqual(task.payload.diagnostic.targetPaths, targets);
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
    assert.equal(result.total_batches, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("splits 241 deterministic findings into two bounded batches without dropping targets", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-deterministic-batch-overflow-"));
  try {
    process.chdir(root);
    const targets = Array.from({ length: 241 }, (_, index) =>
      "scripts/batch-" + String(index).padStart(3, "0") + ".js");
    const result = buildDiagnosticInspectionTask({ runId: "86421", diagnostics: {
      baseSha: "a".repeat(40),
      findingGroups: [{ rootCauseKey: "finding:standalone_debugger_statement",
        maxSeverity: "medium", findingCodes: ["standalone_debugger_statement"],
        affectedTargets: targets,
        findingTargets: targets.map(targetPath => ({
          code: "standalone_debugger_statement", targetPath, severity: "medium"
        })) }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.equal(result.total_batches, 2);
    assert.equal(result.selected_batch, 1);
    assert.deepEqual(task.payload.paths, targets.slice(0, 240));
    assert.equal(task.payload.diagnostic.targetPath, targets[0]);
    assert.match(task.idempotency_key, /^diagnostic-inspection:[a-f0-9]{64}$/);
    assert.equal(task.id, "diag-" + task.payload.diagnostic.digest.slice(0, 48));
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("advances to the first non-terminal deterministic batch across different workflow run IDs", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-diagnostic-batch-lifecycle-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const targets = Array.from({ length: 241 }, (_, index) =>
      "scripts/lifecycle-" + String(index).padStart(3, "0") + ".js");
    const diagnostics = {
      baseSha,
      findingGroups: [{
        rootCauseKey: "finding:standalone_debugger_statement",
        maxSeverity: "medium",
        findingCodes: ["standalone_debugger_statement"],
        affectedTargets: targets,
        findingTargets: targets.map(targetPath => ({
          code: "standalone_debugger_statement", targetPath, severity: "medium"
        }))
      }]
    };
    const first = buildDiagnosticInspectionTask({ runId: "71001", diagnostics });
    assert.equal(first.selected_batch, 1);
    const firstQueuedPath = join("intelligence/github-native/tasks/queued", first.task_ids[0] + ".json");
    const firstTask = JSON.parse(readFileSync(firstQueuedPath, "utf8"));
    const completedDir = "intelligence/github-native/tasks/completed";
    mkdirSync(completedDir, { recursive: true });
    writeFileSync(join(completedDir, firstTask.id + ".json"), JSON.stringify({
      ...firstTask, status: "completed",
      result: { success: true, evidence: { verified: true, baseSha } }
    }));
    rmSync(firstQueuedPath);

    const second = buildDiagnosticInspectionTask({ runId: "71002", diagnostics });
    assert.equal(second.selected_batch, 2);
    assert.equal(second.total_batches, 2);
    assert.equal(second.statuses[0], "queued");
    const secondTask = JSON.parse(readFileSync(
      join("intelligence/github-native/tasks/queued", second.task_ids[0] + ".json"), "utf8"));
    assert.deepEqual(secondTask.payload.paths, [targets[240]]);
    assert.notEqual(secondTask.id, firstTask.id);

    const retry = buildDiagnosticInspectionTask({ runId: "71003", diagnostics });
    assert.equal(retry.task_ids[0], secondTask.id);
    assert.equal(retry.statuses[0], "queued");
    assert.equal(retry.duplicate, true);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps a rotated import target paired with its own missing specifier", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-import-target-pairing-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "3", diagnostics: {
      baseSha: "a".repeat(40),
      findingGroups: [{
        rootCauseKey: "multiple_missing_imports",
        maxSeverity: "high",
        findingCodes: ["relative_import_target_missing"],
        affectedTargets: ["scripts/a.mjs", "scripts/b.mjs"],
        findingTargets: [
          { code: "relative_import_target_missing", targetPath: "scripts/a.mjs",
            missingSpecifier: "./a-missing.mjs" },
          { code: "relative_import_target_missing", targetPath: "scripts/b.mjs",
            missingSpecifier: "./b-missing.mjs" }
        ]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/b.mjs"]);
    assert.equal(task.payload.diagnostic.targetPath, "scripts/b.mjs");
    assert.equal(task.payload.diagnostic.missingSpecifier, "./b-missing.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("does not let an unlinked JSON code shadow a valid exact import target in a mixed group", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-mixed-code-selection-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "31415", diagnostics: {
      baseSha: "f".repeat(40),
      findingGroups: [{
        rootCauseKey: "mixed_repository_findings",
        maxSeverity: "high",
        findingCodes: ["repository_json_invalid", "relative_import_target_missing"],
        affectedTargets: ["scripts/import-owner.mjs"],
        findingTargets: [{
          code: "relative_import_target_missing",
          targetPath: "scripts/import-owner.mjs",
          missingSpecifier: "./missing-module.mjs"
        }]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/import-owner.mjs"]);
    assert.deepEqual(task.payload.diagnostic.findingCodes, ["relative_import_target_missing"]);
    assert.equal(task.payload.diagnostic.missingSpecifier, "./missing-module.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("prioritizes repairable findings over manual-review HTML/CSS codes in mixed groups", () => {
  const cases = [
    {
      findingCodes: ["html_control_accessible_name_missing", "standalone_debugger_statement"],
      findingTargets: [
        { code: "html_control_accessible_name_missing", targetPath: "pages/index.html",
          controlIndex: 1, controlTag: "input", controlSourceSha256: "a".repeat(64) },
        { code: "standalone_debugger_statement", targetPath: "scripts/cleanup.mjs", severity: "medium" }
      ],
      expectedCode: "standalone_debugger_statement",
      expectedPath: "scripts/cleanup.mjs"
    },
    {
      findingCodes: ["css_asset_target_missing", "relative_import_target_missing"],
      findingTargets: [
        { code: "css_asset_target_missing", targetPath: "pages/index.html",
          referencedTargetPath: "assets/css/missing.css", referenceSource: "./missing.css", referenceIndex: 1 },
        { code: "relative_import_target_missing", targetPath: "scripts/import-owner.mjs",
          missingSpecifier: "./missing-module.mjs" }
      ],
      expectedCode: "relative_import_target_missing",
      expectedPath: "scripts/import-owner.mjs"
    }
  ];
  for (const item of cases) {
    const previous = process.cwd();
    const root = mkdtempSync(join(tmpdir(), "mehran-repair-priority-"));
    try {
      process.chdir(root);
      const result = buildDiagnosticInspectionTask({ runId: "31415", diagnostics: {
        baseSha: "e".repeat(40),
        findingGroups: [{
          rootCauseKey: "mixed_repair_and_review_findings",
          maxSeverity: "high",
          findingCodes: item.findingCodes,
          affectedTargets: item.findingTargets.map(finding => finding.targetPath),
          findingTargets: item.findingTargets
        }]
      }});
      assert.equal(result.queued, true);
      const file = readdirSync("intelligence/github-native/tasks/queued")[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
      assert.deepEqual(task.payload.diagnostic.findingCodes, [item.expectedCode]);
      assert.deepEqual(task.payload.paths, [item.expectedPath]);
      if (item.expectedCode === "standalone_debugger_statement") {
        assert.equal(task.payload.diagnostic.severity, "medium");
      }
    } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
  }
});

test("bridges exact JSON and import findings into provenance-bound inspection tasks", () => {
  const cases = [
    { code: "repository_json_invalid", path: "scripts/broken.json" },
    { code: "relative_import_target_missing", path: "scripts/app.mjs", missingSpecifier: "./missing.mjs" },
    { code: "python_relative_import_target_missing", path: "scripts/app.py", missingSpecifier: ".missing" },
    { code: "python_absolute_import_target_missing", path: "scripts/app.py", missingSpecifier: "missing_package" }
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const previous = process.cwd();
    const root = mkdtempSync(join(tmpdir(), "mehran-exact-route-"));
    try {
      process.chdir(root);
      const result = buildDiagnosticInspectionTask({ runId: String(81000 + index), diagnostics: {
        baseSha: "a".repeat(40),
        findingGroups: [{
          rootCauseKey: item.code, maxSeverity: "high",
          findingCodes: [item.code], affectedTargets: [item.path],
          findingTargets: [{
            code: item.code, targetPath: item.path, severity: "high",
            ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {})
          }]
        }]
      }});
      assert.equal(result.queued, true, item.code);
      const file = readdirSync("intelligence/github-native/tasks/queued")[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
      assert.deepEqual(task.payload.paths, [item.path]);
      assert.deepEqual(task.payload.diagnostic.findingCodes, [item.code]);
      if (item.missingSpecifier) assert.equal(task.payload.diagnostic.missingSpecifier, item.missingSpecifier);
      assert.equal(task.requires_ai, false);
      assert.equal(task.requires_d1, false);
    } finally {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    }
  }
});


test("queues an exact per-control HTML diagnostic inspection task", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-html-control-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "65002", diagnostics: {
      baseSha, findingGroups: [{
        rootCauseKey: "finding:html_control_accessible_name_missing",
        maxSeverity: "medium",
        findingCodes: ["html_control_accessible_name_missing"],
        affectedTargets: ["pages/form.html"],
        findingTargets: [{
          code: "html_control_accessible_name_missing",
          targetPath: "pages/form.html", severity: "medium",
          controlIndex: 2, controlTag: "input", controlId: null,
          controlSourceSha256: "c".repeat(64)
        }]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["pages/form.html"]);
    assert.equal(task.payload.diagnostic.findingCodes[0], "html_control_accessible_name_missing");
    assert.equal(task.payload.diagnostic.controlIndex, 2);
    assert.equal(task.payload.diagnostic.controlTag, "input");
    assert.equal(task.payload.diagnostic.controlId, null);
    assert.equal(task.payload.diagnostic.controlSourceSha256, "c".repeat(64));
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("round-robins every actionable group instead of repeatedly choosing the first", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-diagnostic-rotation-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const groups = ["scripts/alpha.mjs", "scripts/beta.mjs"].map(targetPath => ({
      rootCauseKey: "source_syntax", maxSeverity: "high",
      findingCodes: ["critical_source_syntax_invalid"], affectedTargets: [targetPath],
      findingTargets: [{ code: "critical_source_syntax_invalid", targetPath, severity: "high" }]
    }));
    const paths = [];
    for (const runId of ["12345", "12346"]) {
      const result = buildDiagnosticInspectionTask({ runId, diagnostics: { baseSha, findingGroups: groups } });
      assert.equal(result.queued, true);
      const taskId = result.task_ids[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", taskId + ".json"), "utf8"));
      assert.equal(task.id, taskId);
      assert.equal(task.id.includes(runId), false);
      paths.push(task.payload.paths[0]);
    }
    assert.deepEqual(new Set(paths), new Set(["scripts/alpha.mjs", "scripts/beta.mjs"]));
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("bridges a missing CSS @import with its reference kind into the exact task envelope", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-css-import-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "e".repeat(40);
    const finding = {
      code: "css_asset_target_missing",
      targetPath: "assets/css/main.css",
      referencedTargetPath: "assets/css/theme.css",
      referenceSource: "./theme.css",
      referenceKind: "import",
      referenceIndex: 2,
      severity: "high"
    };
    const result = buildDiagnosticInspectionTask({ runId: "7654322", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "finding:css_asset_target_missing",
        maxSeverity: "high",
        findingCodes: ["css_asset_target_missing"],
        affectedTargets: ["assets/css/main.css"],
        findingTargets: [finding]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["assets/css/main.css"]);
    assert.equal(task.payload.diagnostic.findingCodes[0], "css_asset_target_missing");
    assert.equal(task.payload.diagnostic.targetPath, "assets/css/main.css");
    assert.equal(task.payload.diagnostic.referencedTargetPath, "assets/css/theme.css");
    assert.equal(task.payload.diagnostic.referenceSource, "./theme.css");
    assert.equal(task.payload.diagnostic.referenceKind, "import");
    assert.equal(task.payload.diagnostic.referenceIndex, 2);
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not enqueue CSS url() findings into the @import create-file lane", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-css-url-bridge-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "7654323", diagnostics: {
      baseSha: "f".repeat(40),
      findingGroups: [{
        rootCauseKey: "finding:css_asset_target_missing",
        maxSeverity: "high",
        findingCodes: ["css_asset_target_missing"],
        affectedTargets: ["pages/home.html"],
        findingTargets: [{
          code: "css_asset_target_missing",
          targetPath: "pages/home.html",
          referencedTargetPath: "assets/images/missing.webp",
          referenceSource: "./missing.webp",
          referenceKind: "url",
          referenceIndex: 1,
          inlineStyleIndex: 2,
          severity: "high"
        }]
      }]
    }});
    assert.equal(result.queued, false);
    assert.equal(result.reason, "no_actionable_path_scoped_finding");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("bridges a missing external HTML script with exact reference provenance for create-file verification", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-missing-script-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "d".repeat(40);
    const finding = {
      code: "html_script_target_missing",
      targetPath: "pages/index.html",
      referencedTargetPath: "scripts/app-entry.mjs",
      referenceSource: "../scripts/app-entry.mjs",
      referenceTag: "script",
      referenceAttribute: "src",
      referenceIndex: 3,
      severity: "high"
    };
    const result = buildDiagnosticInspectionTask({ runId: "7654321", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "finding:html_script_target_missing",
        maxSeverity: "high",
        findingCodes: ["html_script_target_missing"],
        affectedTargets: ["pages/index.html"],
        findingTargets: [finding]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, ["pages/index.html"]);
    assert.deepEqual(task.payload.diagnostic.findingCodes, ["html_script_target_missing"]);
    assert.equal(task.payload.diagnostic.targetPath, "pages/index.html");
    assert.equal(task.payload.diagnostic.referencedTargetPath, "scripts/app-entry.mjs");
    assert.equal(task.payload.diagnostic.referenceSource, "../scripts/app-entry.mjs");
    assert.equal(task.payload.diagnostic.referenceTag, "script");
    assert.equal(task.payload.diagnostic.referenceAttribute, "src");
    assert.equal(task.payload.diagnostic.referenceIndex, 3);
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("generic diagnostic intake excludes operational, protected, documentation, and test-only targets without starving valid repairs", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-generic-repair-policy-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "0", diagnostics: {
      baseSha: "c".repeat(40),
      findingGroups: [
        { rootCauseKey: "provider_quota", maxSeverity: "high",
          findingCodes: ["ai_provider_daily_quota"], affectedTargets: ["scripts/intelligence-scheduler.mjs"],
          findingTargets: [{ code: "ai_provider_daily_quota", targetPath: "scripts/intelligence-scheduler.mjs", severity: "high" }] },
        { rootCauseKey: "protected_policy", maxSeverity: "high",
          findingCodes: ["application_invariant_broken"], affectedTargets: ["scripts/intelligence-patch-policy.mjs"],
          findingTargets: [{ code: "application_invariant_broken", targetPath: "scripts/intelligence-patch-policy.mjs", severity: "high" }] },
        { rootCauseKey: "protected_import", maxSeverity: "high",
          findingCodes: ["protected_relative_import_target_missing"], affectedTargets: ["scripts/application-service.mjs"],
          findingTargets: [{ code: "protected_relative_import_target_missing", targetPath: "scripts/application-service.mjs", missingSpecifier: "../protected/module.mjs", severity: "high" }] },
        { rootCauseKey: "documentation_only", maxSeverity: "medium",
          findingCodes: ["documentation_invariant_broken"], affectedTargets: ["docs/architecture.md"],
          findingTargets: [{ code: "documentation_invariant_broken", targetPath: "docs/architecture.md", severity: "medium" }] },
        { rootCauseKey: "valid_application_source", maxSeverity: "medium",
          findingCodes: ["application_invariant_broken"], affectedTargets: ["scripts/application-service.mjs"],
          findingTargets: [{ code: "application_invariant_broken", targetPath: "scripts/application-service.mjs", severity: "medium" }] }
      ]
    }});
    assert.equal(result.queued, true);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/application-service.mjs"]);
    assert.equal(task.payload.diagnostic.rootCauseKey, "valid_application_source");
    assert.deepEqual(task.payload.diagnostic.findingCodes, ["application_invariant_broken"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not create generic repair inspection tasks when only non-repairable targets are present", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-no-generic-repair-target-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "0", diagnostics: {
      baseSha: "d".repeat(40),
      findingGroups: [
        { rootCauseKey: "provider_quota", maxSeverity: "high",
          findingCodes: ["ai_provider_daily_quota"], affectedTargets: ["scripts/app.mjs"],
          findingTargets: [{ code: "ai_provider_daily_quota", targetPath: "scripts/app.mjs", severity: "high" }] },
        { rootCauseKey: "protected_policy", maxSeverity: "high",
          findingCodes: ["application_invariant_broken"], affectedTargets: ["scripts/intelligence-patch-policy.mjs"],
          findingTargets: [{ code: "application_invariant_broken", targetPath: "scripts/intelligence-patch-policy.mjs", severity: "high" }] },
        { rootCauseKey: "documentation_only", maxSeverity: "medium",
          findingCodes: ["documentation_invariant_broken"], affectedTargets: ["docs/architecture.md"],
          findingTargets: [{ code: "documentation_invariant_broken", targetPath: "docs/architecture.md", severity: "medium" }] }
      ]
    }});
    assert.equal(result.queued, false);
    assert.equal(result.reason, "no_actionable_path_scoped_finding");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("skips a protected generic target and selects the later repairable target in the same group", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-generic-target-fallback-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "0", diagnostics: {
      baseSha: "f".repeat(40),
      findingGroups: [{
        rootCauseKey: "mixed_generic_targets",
        maxSeverity: "high",
        findingCodes: ["protected_policy_invariant", "ai_provider_daily_quota", "application_service_invariant"],
        affectedTargets: [
          "scripts/intelligence-patch-policy.mjs",
          "scripts/application-service.mjs"
        ],
        findingTargets: [
          { code: "protected_policy_invariant", targetPath: "scripts/intelligence-patch-policy.mjs", severity: "high" },
          { code: "ai_provider_daily_quota", targetPath: "scripts/application-service.mjs", severity: "high" },
          { code: "application_service_invariant", targetPath: "scripts/application-service.mjs", severity: "medium" }
        ]
      }]
    }});
    assert.equal(result.queued, true);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/application-service.mjs"]);
    assert.deepEqual(task.payload.diagnostic.findingCodes, ["application_service_invariant"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not route unsupported HTML media findings into the bounded repair lane", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-html-media-not-repairable-"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "0", diagnostics: {
      baseSha: "e".repeat(40),
      findingGroups: [{
        rootCauseKey: "html_media_target_missing",
        maxSeverity: "high",
        findingCodes: ["html_media_target_missing"],
        affectedTargets: ["pages/home.html"],
        findingTargets: [{
          code: "html_media_target_missing",
          targetPath: "pages/home.html",
          referencedTargetPath: "assets/media/missing.webp",
          referenceSource: "<img src=assets/media/missing.webp>",
          referenceIndex: 1,
          referenceTag: "img",
          referenceAttribute: "src",
          severity: "high"
        }]
      }]
    }});
    assert.equal(result.queued, false);
    assert.equal(result.reason, "no_actionable_path_scoped_finding");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("queues fixed-scope operational risk inspections even when no finding groups exist", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-operational-risk-bridge-"));
  try {
    process.chdir(root);
    const baseSha = "b".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "54321", diagnostics: {
      baseSha, findingGroups: [],
      operationalRisks: [
        { code: "legacy_worker_automatic_ai_enabled_in_config", path: "wrangler.jsonc" },
        { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" },
        { code: "legacy_worker_scheduled_handler_d1_dependency", path: "worker.js" },
        { code: "untrusted_risk", path: "../../secrets" }
      ]
    }});
    assert.equal(result.queued, true);
    assert.equal(result.operational_risks_considered, 3);
    assert.equal(result.operational_risk_tasks_queued, 3);
    assert.deepEqual(result.operational_risk_statuses, ["queued", "queued", "queued"]);
    assert.equal(result.operational_risk_task_ids.length, 3);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 3);
    const tasks = files.map(file => JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8")));
    assert.ok(tasks.every(task => task.action_type === "inspect_legacy_operational_risk"));
    assert.ok(tasks.every(task => task.requires_ai === false && task.requires_d1 === false));
    assert.deepEqual(tasks.map(task => task.payload.path).sort(), ["worker.js", "wrangler.jsonc", "wrangler.jsonc"]);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("unwraps the real tick report envelope and queues its operational risk inspections", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-diagnostic-report-envelope-"));
  try {
    process.chdir(root);
    const baseSha = "c".repeat(40);
    const result = buildDiagnosticInspectionTaskFromReport({
      runId: "67890",
      report: {
        baseSha,
        diagnostics: {
          findingGroups: [],
          operationalRisks: [
            { code: "legacy_worker_automatic_ai_enabled_in_config", path: "wrangler.jsonc" },
            { code: "legacy_worker_d1_binding_configured", path: "wrangler.jsonc" },
            { code: "legacy_worker_scheduled_handler_d1_dependency", path: "worker.js" }
          ]
        }
      }
    });
    assert.equal(result.queued, true);
    assert.equal(result.operational_risks_considered, 3);
    assert.equal(result.operational_risk_tasks_queued, 3);
    assert.equal(readdirSync("intelligence/github-native/tasks/queued").length, 3);
    const tasks = readdirSync("intelligence/github-native/tasks/queued").map(file =>
      JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8")));
    assert.ok(tasks.every(task => task.base_sha === baseSha));
    assert.ok(tasks.every(task => task.action_type === "inspect_legacy_operational_risk"));
    assert.ok(tasks.every(task => task.requires_ai === false && task.requires_d1 === false));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("queues an unknown high-severity finding only when its exact source target is linked", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-generic-diagnostic-bridge-"));
  try {
    process.chdir(root);
    const code = "custom_runtime_invariant_failed";
    const targetPath = "scripts/example.mjs";
    const result = buildDiagnosticInspectionTask({ runId: "75319", diagnostics: {
      baseSha: "c".repeat(40),
      findingGroups: [{
        rootCauseKey: "custom_runtime_invariant",
        maxSeverity: "high",
        findingCodes: [code],
        affectedTargets: [targetPath, "../../private.txt"],
        findingTargets: [{ code, targetPath, severity: "high", detail: "Custom invariant did not hold." }]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.equal(task.action_type, "diagnostic_finding_inspection");
    assert.deepEqual(task.payload.paths, [targetPath]);
    assert.equal(task.payload.diagnostic.findingCodes[0], code);
    assert.equal(task.payload.diagnostic.targetPath, targetPath);
    assert.match(task.payload.diagnostic.digest, /^[a-f0-9]{64}$/);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues exact-SHA repository test reproduction for isolated repair-test failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repair-failure-reproduction-"));
  try {
    process.chdir(root);
    const baseSha = "8".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "97532", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "isolated_repair_tests_failed",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: ["scripts/intelligence-github-native-tick.mjs", "scripts/intelligence-runner-process-restart-e2e.test.mjs"],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: "scripts/intelligence-github-native-tick.mjs",
          targetKind: "source",
          severity: "medium"
        }, {
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: "scripts/intelligence-runner-process-restart-e2e.test.mjs",
          targetKind: "test",
          severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    assert.ok(result.repair_failure_triage_task_id);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.equal(task.action_type, "diagnostic_finding_inspection");
    assert.deepEqual(task.payload.paths, ["scripts/intelligence-runner-process-restart-e2e.test.mjs"]);
    assert.equal(task.payload.diagnostic.testTargetPath, "scripts/intelligence-runner-process-restart-e2e.test.mjs");
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["isolated_repair_tests_failed"]);
    assert.equal(task.base_sha, baseSha);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
    assert.equal(task.max_attempts, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues exact-test reproduction for isolated repair-test failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repair-test-triage-"));
  try {
    process.chdir(root);
    const baseSha = "a".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "86420", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "repair_test_verification",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: ["scripts/intelligence-github-native-tick.mjs", "scripts/example.test.mjs"],
        findingTargets: [
          { code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed", targetPath: "scripts/intelligence-github-native-tick.mjs", targetKind: "source", severity: "medium" },
          { code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed", targetPath: "scripts/example.test.mjs", targetKind: "test", severity: "medium" }
        ]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", "repair-failure-repro-86420.json"), "utf8"));
    assert.equal(task.action_type, "diagnostic_finding_inspection");
    assert.deepEqual(task.payload.paths, ["scripts/example.test.mjs"]);
    assert.equal(task.payload.diagnostic.testTargetPath, "scripts/example.test.mjs");
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["isolated_repair_tests_failed"]);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues exact recovery-target diagnostics for scanner limits, protected syntax, and protected imports", () => {
  const cases = [
    { code: "queue_scan_limit_exceeded", rootCauseKey: "queue_scan_limit" },
    { code: "protected_source_syntax_invalid", rootCauseKey: "source_syntax" },
    { code: "protected_relative_import_target_missing", rootCauseKey: "module_resolution",
      missingSpecifier: "./missing-recovery-module.mjs" }
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const previous = process.cwd();
    const root = mkdtempSync(join(tmpdir(), "mehran-recovery-diagnostic-bridge-"));
    try {
      process.chdir(root);
      const targetPath = "scripts/intelligence-github-native-queue.mjs";
      const result = buildDiagnosticInspectionTask({ runId: String(81000 + index), diagnostics: {
        baseSha: "d".repeat(40),
        findingGroups: [{
          rootCauseKey: item.rootCauseKey,
          maxSeverity: "high",
          findingCodes: [item.code],
          affectedTargets: [targetPath],
          findingTargets: [{
            code: item.code, targetPath, severity: "high",
            ...(item.missingSpecifier ? { missingSpecifier: item.missingSpecifier } : {})
          }]
        }]
      }});
      assert.equal(result.queued, true, item.code);
      const file = readdirSync("intelligence/github-native/tasks/queued")[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
      assert.deepEqual(task.payload.paths, [targetPath], item.code);
      assert.equal(task.payload.diagnostic.targetPath, targetPath, item.code);
      assert.deepEqual(task.payload.diagnostic.findingCodes, [item.code], item.code);
      if (item.missingSpecifier) {
        assert.equal(task.payload.diagnostic.missingSpecifier, item.missingSpecifier);
      }
    } finally {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("routes wrapped mission findings by their exact target failure code", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-effective-target-code-"));
  try {
    process.chdir(root);
    const code = "queue_scan_limit_exceeded";
    const targetPath = "scripts/intelligence-github-native-tick.mjs";
    const result = buildDiagnosticInspectionTask({ runId: "75320", diagnostics: {
      baseSha: "d".repeat(40),
      findingGroups: [{
        rootCauseKey: "queue_integrity",
        maxSeverity: "high",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: [code],
        affectedTargets: [targetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: code,
          targetPath,
          severity: "high"
        }]
      }]
    }});
    assert.equal(result.queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.diagnostic.findingCodes, [code]);
    assert.equal(task.payload.diagnostic.targetPath, targetPath);
    assert.equal(task.payload.diagnostic.failureCodes, undefined);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("does not let completed triage replay starve queued diagnostic and risk tasks", () => {
  const input = {
    task_ids: ["diag-current-run"],
    statuses: ["queued"],
    repair_failure_triage_task_id: "repair-failure-repro-prior-run",
    repair_failure_triage_status: "completed",
    operational_risk_task_ids: ["risk-current-run"],
    operational_risk_statuses: ["queued"]
  };
  const result = prioritizeCompletedTriageTask(input);
  assert.deepEqual(result.task_ids, ["diag-current-run"]);
  assert.deepEqual(result.statuses, ["queued"]);
  assert.equal(result.repair_failure_triage_status, "completed");
});


test("does not replay completed triage ahead of queued operational-risk tasks", () => {
  const input = {
    task_ids: ["diag-prior-run"],
    statuses: ["completed"],
    repair_failure_triage_task_id: "repair-failure-repro-prior-run",
    repair_failure_triage_status: "completed",
    operational_risk_task_ids: ["risk-current-run"],
    operational_risk_statuses: ["queued"]
  };
  assert.equal(prioritizeCompletedTriageTask(input), input);
});

test("does not rewrite task ordering for failed or pending triage tasks", () => {
  const input = {
    task_ids: ["diag-current-run"],
    statuses: ["queued"],
    repair_failure_triage_task_id: "repair-failure-repro-prior-run",
    repair_failure_triage_status: "failed"
  };
  assert.equal(prioritizeCompletedTriageTask(input), input);
});

test("queues exact-SHA Python unittest reproduction for isolated repair-test failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-python-repair-failure-"));
  try {
    process.chdir(root);
    const baseSha = "9".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "86422", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "isolated_repair_tests_failed",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: ["ai-singer/dataset_audit.py", "ai-singer/test_dataset_audit.py"],
        findingTargets: [{
          code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed",
          targetPath: "ai-singer/dataset_audit.py", targetKind: "source", severity: "medium"
        }, {
          code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed",
          targetPath: "ai-singer/test_dataset_audit.py", targetKind: "test", severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", "repair-failure-repro-86422.json"), "utf8"));
    assert.deepEqual(task.payload.paths, ["ai-singer/test_dataset_audit.py"]);
    assert.equal(task.payload.diagnostic.testTargetPath, "ai-singer/test_dataset_audit.py");
    assert.equal(task.payload.diagnostic.sourceTargetPath, "ai-singer/dataset_audit.py");
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["isolated_repair_tests_failed"]);
    assert.equal(task.base_sha, baseSha);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
    assert.equal(task.max_attempts, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("queues exact repair-test reproduction when stack evidence has ambiguous source candidates", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-ambiguous-source-triage-"));
  try {
    process.chdir(root);
    const testTargetPath = "scripts/example.test.mjs";
    const result = buildDiagnosticInspectionTask({ runId: "86424", diagnostics: {
      baseSha: "9".repeat(40),
      findingGroups: [{
        rootCauseKey: "repair_test_verification",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: [testTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: testTargetPath,
          targetKind: "test",
          sourceCandidatePaths: ["scripts/first.mjs", "scripts/second.mjs"],
          sourceCandidatePathsTruncated: 2,
          severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", "repair-failure-repro-86424.json"), "utf8"));
    assert.deepEqual(task.payload.paths, [testTargetPath]);
    assert.equal(task.payload.diagnostic.testTargetPath, testTargetPath);
    assert.equal(task.payload.diagnostic.sourceTargetPath, undefined);
    assert.deepEqual(task.payload.diagnostic.sourceCandidatePaths, ["scripts/first.mjs", "scripts/second.mjs"]);
    assert.equal(task.payload.diagnostic.sourceCandidatePathsTruncated, 2);
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["isolated_repair_tests_failed"]);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});

test("queues exact-SHA test-only reproduction when a repository test failure has no patchable source target", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-protected-source-test-repro-"));
  try {
    process.chdir(root);
    const baseSha = "8".repeat(40);
    const testTargetPath = "scripts/intelligence-github-native-queue.test.mjs";
    const result = buildDiagnosticInspectionTask({ runId: "86423", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "repository_tests_failed",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["repository_tests_failed"],
        affectedTargets: [testTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "repository_tests_failed",
          targetPath: testTargetPath,
          targetKind: "test",
          severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", "repair-failure-repro-86423.json"), "utf8"));
    assert.deepEqual(task.payload.paths, [testTargetPath]);
    assert.equal(task.payload.diagnostic.testTargetPath, testTargetPath);
    assert.equal(task.payload.diagnostic.sourceTargetPath, undefined);
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["repository_tests_failed"]);
    assert.equal(task.base_sha, baseSha);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
    assert.equal(task.max_attempts, 1);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("preserves each historical test failure's own code and exact test target", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repair-failure-per-target-"));
  try {
    process.chdir(root);
    const baseSha = "7".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "97532", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "repair_test_verification",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["repository_tests_failed", "isolated_repair_tests_failed"],
        affectedTargets: ["scripts/intelligence-github-native-repair-runner.test.mjs", "scripts/intelligence-runner-process-restart-e2e.test.mjs"],
        findingTargets: [{
          code: "recent_github_native_mission_failure", failureCode: "repository_tests_failed",
          targetPath: "scripts/intelligence-github-native-repair-runner.test.mjs", targetKind: "test", severity: "medium"
        }, {
          code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed",
          targetPath: "scripts/intelligence-runner-process-restart-e2e.test.mjs", targetKind: "test", severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const files = readdirSync("intelligence/github-native/tasks/queued");
    assert.equal(files.length, 1);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", files[0]), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/intelligence-github-native-repair-runner.test.mjs"]);
    assert.deepEqual(task.payload.diagnostic.failureCodes, ["repository_tests_failed"]);
    assert.equal(task.payload.diagnostic.testTargetPath, "scripts/intelligence-github-native-repair-runner.test.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("rotates complete generic same-code groups through bounded 40-file inspection batches", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-generic-batch-bridge-"));
  try {
    process.chdir(root);
    const code = "custom_runtime_invariant_failed";
    const targetPaths = Array.from({ length: 80 }, (_, index) =>
      "scripts/generic-" + String(index).padStart(3, "0") + ".mjs");
    const result = buildDiagnosticInspectionTask({ runId: "1", diagnostics: {
      baseSha: "c".repeat(40),
      findingGroups: [{
        rootCauseKey: "custom_runtime_invariant", maxSeverity: "high",
        findingCodes: [code], affectedTargets: targetPaths,
        findingTargets: targetPaths.map(targetPath => ({ code, targetPath, severity: "high" }))
      }]
    }});
    assert.equal(result.queued, true);
    assert.equal(result.total_batches, 2);
    assert.equal(result.selected_batch, 1);
    const file = readdirSync("intelligence/github-native/tasks/queued")[0];
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.equal(task.payload.paths.length, 40);
    assert.deepEqual(task.payload.paths, targetPaths.slice(0, 40));
    assert.deepEqual(task.payload.diagnostic.targetPaths, targetPaths.slice(0, 40));
    assert.equal(task.payload.diagnostic.targetPath, targetPaths[0]);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("historical wrapped import findings retain their underlying JavaScript or Python failure code", () => {
  const cases = [
    { failureCode: "relative_import_target_missing", path: "scripts/wrapped-import.mjs", missingSpecifier: "./missing.mjs" },
    { failureCode: "python_absolute_import_target_missing", path: "scripts/wrapped-import.py", missingSpecifier: "missing_package" }
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const previous = process.cwd();
    const root = mkdtempSync(join(tmpdir(), "mehran-wrapped-import-"));
    try {
      process.chdir(root);
      const result = buildDiagnosticInspectionTask({ runId: String(92000 + index), diagnostics: {
        baseSha: "a".repeat(40),
        findingGroups: [{
          rootCauseKey: "historical_import_failure", maxSeverity: "high",
          findingCodes: ["recent_github_native_mission_failure"], affectedTargets: [item.path],
          findingTargets: [{
            code: "recent_github_native_mission_failure", failureCode: item.failureCode,
            targetPath: item.path, severity: "high", missingSpecifier: item.missingSpecifier
          }]
        }]
      }});
      assert.equal(result.queued, true, item.failureCode);
      const file = readdirSync("intelligence/github-native/tasks/queued")[0];
      const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
      assert.deepEqual(task.payload.paths, [item.path]);
      assert.deepEqual(task.payload.diagnostic.findingCodes, [item.failureCode]);
      assert.equal(task.payload.diagnostic.missingSpecifier, item.missingSpecifier);
    } finally {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    }
  }
});


test("prioritizes the newest exact repository test failure over older same-SHA failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-newest-repair-failure-"));
  try {
    process.chdir(root);
    const baseSha = "6".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "97533", diagnostics: {
      baseSha,
      findingGroups: [
        { rootCauseKey: "repair_test_verification", maxSeverity: "medium",
          findingCodes: ["recent_github_native_mission_failure"],
          failureCodes: ["repository_tests_failed"],
          affectedTargets: ["scripts/older.test.mjs"],
          findingTargets: [{ code: "recent_github_native_mission_failure",
            failureCode: "repository_tests_failed", targetPath: "scripts/older.test.mjs",
            targetKind: "test", severity: "medium", failureObservedAt: "2026-12-27T01:00:00.000Z" }] },
        { rootCauseKey: "repair_test_verification", maxSeverity: "medium",
          findingCodes: ["recent_github_native_mission_failure"],
          failureCodes: ["repository_tests_failed"],
          affectedTargets: ["scripts/current.test.mjs"],
          findingTargets: [{ code: "recent_github_native_mission_failure",
            failureCode: "repository_tests_failed", targetPath: "scripts/current.test.mjs",
            targetKind: "test", severity: "medium", failureObservedAt: "2026-12-27T02:00:00.000Z" }] }
      ]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued",
      "repair-failure-repro-97533.json"), "utf8"));
    assert.deepEqual(task.payload.paths, ["scripts/current.test.mjs"]);
    assert.equal(task.payload.diagnostic.testTargetPath, "scripts/current.test.mjs");
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("skips an already queued newest test failure and triages the next sibling", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-repair-failure-fairness-"));
  try {
    process.chdir(root);
    const baseSha = "7".repeat(40);
    const older = {
      rootCauseKey: "repair_test_verification", maxSeverity: "medium",
      findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["repository_tests_failed"],
      affectedTargets: ["scripts/older.test.mjs"],
      findingTargets: [{ code: "recent_github_native_mission_failure",
        failureCode: "repository_tests_failed", targetPath: "scripts/older.test.mjs",
        targetKind: "test", severity: "medium", failureObservedAt: "2026-12-27T01:00:00.000Z" }]
    };
    const newest = {
      rootCauseKey: "repair_test_verification", maxSeverity: "medium",
      findingCodes: ["recent_github_native_mission_failure"],
      failureCodes: ["repository_tests_failed"],
      affectedTargets: ["scripts/newest.test.mjs"],
      findingTargets: [{ code: "recent_github_native_mission_failure",
        failureCode: "repository_tests_failed", targetPath: "scripts/newest.test.mjs",
        targetKind: "test", severity: "medium", failureObservedAt: "2026-12-27T02:00:00.000Z" }]
    };
    const first = buildDiagnosticInspectionTask({ runId: "97532", diagnostics: {
      baseSha, findingGroups: [newest]
    }});
    const second = buildDiagnosticInspectionTask({ runId: "97533", diagnostics: {
      baseSha, findingGroups: [older, newest]
    }});
    assert.equal(first.repair_failure_triage_queued, true);
    assert.equal(second.repair_failure_triage_queued, true);
    assert.equal(second.repair_failure_triage_task_id, "repair-failure-repro-97533");
    const queued = readdirSync("intelligence/github-native/tasks/queued")
      .filter(name => name.startsWith("repair-failure-repro-")).sort();
    assert.deepEqual(queued, ["repair-failure-repro-97532.json", "repair-failure-repro-97533.json"]);
    const nextTask = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued",
      "repair-failure-repro-97533.json"), "utf8"));
    assert.deepEqual(nextTask.payload.paths, ["scripts/older.test.mjs"]);
    assert.equal(nextTask.payload.diagnostic.testTargetPath, "scripts/older.test.mjs");
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test("queues exact-SHA test reproduction with a paired source snapshot for unclassified failures", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-unclassified-test-triage-"));
  try {
    process.chdir(root);
    const testTargetPath = "scripts/unclassified-runtime.test.cjs";
    const sourceTargetPath = "scripts/unclassified_runtime_source.py";
    const failureCode = "unclassified_test_failure";
    const result = buildDiagnosticInspectionTask({ runId: "77441", diagnostics: {
      baseSha: "d".repeat(40),
      findingGroups: [{
        rootCauseKey: "unclassified_test_failure",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: [failureCode],
        affectedTargets: [testTargetPath, sourceTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure", failureCode,
          targetKind: "test", targetPath: testTargetPath, severity: "medium"
        }, {
          code: "recent_github_native_mission_failure", failureCode,
          targetKind: "source", targetPath: sourceTargetPath, severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const file = readdirSync("intelligence/github-native/tasks/queued")
      .find(name => name.startsWith("repair-failure-repro-"));
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", file), "utf8"));
    assert.deepEqual(task.payload.paths, [testTargetPath]);
    assert.deepEqual(task.payload.diagnostic.failureCodes, [failureCode]);
    assert.equal(task.payload.diagnostic.testTargetPath, testTargetPath);
    assert.equal(task.payload.diagnostic.sourceTargetPath, sourceTargetPath);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});


test("diagnostic bridge preserves 40 TypeScript and JSX root-cause source candidates", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-40-source-candidates-"));
  const testTargetPath = "scripts/runtime-failure.test.mjs";
  const candidates = Array.from({ length: 40 }, (_, index) =>
    "scripts/candidate-" + String(index).padStart(2, "0") + (index % 3 === 0 ? ".tsx" : index % 3 === 1 ? ".ts" : ".jsx"));
  try {
    process.chdir(root);
    const result = buildDiagnosticInspectionTask({ runId: "97534", diagnostics: {
      baseSha: "8".repeat(40),
      findingGroups: [{
        rootCauseKey: "repair_test_verification",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["repository_tests_failed"],
        affectedTargets: [testTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "repository_tests_failed",
          targetPath: testTargetPath,
          targetKind: "test",
          sourceCandidatePaths: candidates,
          severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued",
      "repair-failure-repro-97534.json"), "utf8"));
    assert.deepEqual(task.payload.diagnostic.sourceCandidatePaths, candidates);
    assert.equal(task.payload.diagnostic.sourceCandidatePaths.length, 40);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("preserves up to 40 TypeScript and JSX source candidates and accepts a TypeScript source target", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-expanded-source-candidates-"));
  try {
    process.chdir(root);
    const testTargetPath = "scripts/failure.test.mjs";
    const sourceTargetPath = "scripts/runtime.tsx";
    const sourceCandidatePaths = Array.from({ length: 40 }, (_, index) =>
      "scripts/candidate-" + String(index).padStart(2, "0") + (index % 2 ? ".tsx" : ".ts"));
    const result = buildDiagnosticInspectionTask({ runId: "86426", diagnostics: {
      baseSha: "a".repeat(40),
      findingGroups: [{
        rootCauseKey: "isolated_repair_tests_failed",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: [testTargetPath, sourceTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: testTargetPath, targetKind: "test",
          sourceCandidatePaths, severity: "medium"
        }, {
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: sourceTargetPath, targetKind: "source", severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued",
      "repair-failure-repro-86426.json"), "utf8"));
    assert.equal(task.payload.diagnostic.sourceTargetPath, sourceTargetPath);
    assert.deepEqual(task.payload.diagnostic.sourceCandidatePaths, sourceCandidatePaths);
    assert.equal(task.payload.diagnostic.sourceCandidatePaths.length, 40);
    assert.equal(task.base_sha, "a".repeat(40));
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("queues every source candidate across separate exact-SHA batches when more than 40 are found", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-source-candidate-batches-"));
  try {
    process.chdir(root);
    const testTargetPath = "scripts/failure.test.mjs";
    const sourceCandidatePaths = Array.from({ length: 81 }, (_, index) =>
      "scripts/candidate-" + String(index).padStart(3, "0") + ".ts");
    const result = buildDiagnosticInspectionTask({ runId: "86427", diagnostics: {
      baseSha: "c".repeat(40),
      findingGroups: [{
        rootCauseKey: "repair_test_verification",
        maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: [testTargetPath],
        findingTargets: [{
          code: "recent_github_native_mission_failure",
          failureCode: "isolated_repair_tests_failed",
          targetPath: testTargetPath,
          targetKind: "test",
          sourceCandidatePaths,
          severity: "medium"
        }]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    assert.deepEqual(result.repair_failure_triage_task_ids, [
      "repair-failure-repro-86427-b1",
      "repair-failure-repro-86427-b2",
      "repair-failure-repro-86427-b3"
    ]);
    const queued = result.repair_failure_triage_task_ids.map(id =>
      JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", id + ".json"), "utf8")));
    assert.deepEqual(queued.map(task => task.payload.diagnostic.sourceCandidatePaths.length), [40, 40, 1]);
    assert.deepEqual(queued.flatMap(task => task.payload.diagnostic.sourceCandidatePaths), sourceCandidatePaths);
    assert.equal(new Set(queued.map(task => task.idempotency_key)).size, 3);
    assert.ok(queued.every(task => task.payload.diagnostic.sourceCandidatePathsTruncated === undefined));
    assert.ok(queued.every(task => task.base_sha === "c".repeat(40) && task.requires_ai === false && task.requires_d1 === false));
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("does not let completed triage replays starve a pending diagnostic batch", () => {
  const result = prioritizeCompletedTriageTask({
    task_ids: ["diag-current-run", "repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2"],
    statuses: ["queued", "completed", "completed"],
    repair_failure_triage_task_ids: ["repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2"],
    repair_failure_triage_statuses: ["completed", "completed"]
  });
  assert.deepEqual(result.task_ids, [
    "diag-current-run", "repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2"
  ]);
  assert.deepEqual(result.statuses, ["queued", "completed", "completed"]);
});

test("prioritizes all completed triage batches once no queued or leased inspection remains", () => {
  const result = prioritizeCompletedTriageTask({
    task_ids: ["diag-prior-run", "repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2"],
    statuses: ["completed", "completed", "completed"],
    repair_failure_triage_task_ids: ["repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2"],
    repair_failure_triage_statuses: ["completed", "completed"]
  });
  assert.deepEqual(result.task_ids, [
    "repair-failure-repro-prior-run-b1", "repair-failure-repro-prior-run-b2", "diag-prior-run"
  ]);
  assert.deepEqual(result.statuses, ["completed", "completed", "completed"]);
});


test("routes Node-supported TypeScript test failures through the full repair-failure triage bridge", () => {
  const testTargetPath = "scripts/failure.test.ts";
  const sourceTargetPath = "scripts/runtime.ts";
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-typescript-test-triage-"));
  try {
    process.chdir(root);
    const baseSha = "b".repeat(40);
    const result = buildDiagnosticInspectionTask({ runId: "98000", diagnostics: {
      baseSha,
      findingGroups: [{
        rootCauseKey: "repair_test_verification", maxSeverity: "medium",
        findingCodes: ["recent_github_native_mission_failure"],
        failureCodes: ["isolated_repair_tests_failed"],
        affectedTargets: [testTargetPath, sourceTargetPath],
        findingTargets: [
          { code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed", targetPath: testTargetPath, targetKind: "test", severity: "medium" },
          { code: "recent_github_native_mission_failure", failureCode: "isolated_repair_tests_failed", targetPath: sourceTargetPath, targetKind: "source", severity: "medium" }
        ]
      }]
    }});
    assert.equal(result.repair_failure_triage_queued, true);
    const task = JSON.parse(readFileSync(join("intelligence/github-native/tasks/queued", "repair-failure-repro-98000.json"), "utf8"));
    assert.deepEqual(task.payload.paths, [testTargetPath]);
    assert.equal(task.payload.diagnostic.testTargetPath, testTargetPath);
    assert.equal(task.payload.diagnostic.sourceTargetPath, sourceTargetPath);
    assert.equal(task.base_sha, baseSha);
    assert.equal(task.requires_ai, false);
    assert.equal(task.requires_d1, false);
  } finally { process.chdir(previous); rmSync(root, { recursive: true, force: true }); }
});
