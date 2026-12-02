import test from "node:test";
import assert from "node:assert/strict";

// Imported as a library: the agent's CLI entry point must not run in this test.
const { inspectRepository } = await import("./intelligence-agent.mjs");

test("full tracked application inventory produces a Worker-compatible inspection report", (t) => {
  const baseSha = String(process.env.GITHUB_SHA || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(baseSha)) {
    t.skip("An immutable GitHub checkout SHA is required for the full-inventory acceptance test.");
    return;
  }
  const outcome = inspectRepository({ paths: ["@app-inventory"] });
  assert.equal(outcome.status, "completed", outcome.result);
  const report = JSON.parse(outcome.result);
  assert.equal(report.type, "inspect_repository");
  assert.equal(report.mode, "bounded_read_only_repository_inspection");
  assert.equal(report.commitSha, baseSha);
  assert.equal(report.inventory, true);
  assert.ok(report.files.length >= 1 && report.files.length <= 6);
  assert.ok(report.files.every(file => file.bytes <= 700000 && /^[a-f0-9]{40}$/.test(file.blobSha)));
  assert.equal(report.summary.filesInspected, report.files.length);
  assert.ok(report.inventorySummary.filesInspected > report.files.length);
  assert.ok(report.inventorySummary.filesInspected <= 5000);
  assert.ok(report.inventorySummary.totalBytes <= 32 * 1024 * 1024);
  assert.ok(/^[a-f0-9]{64}$/.test(report.inventorySummary.inventorySha256));
  assert.ok(report.sourceFileEvidence["worker.js"]);
  assert.ok(report.sourceFileEvidence[".github/workflows/mehran-intelligence-runner.yml"]);
  assert.equal(report.dependencyAudit.status, "completed");
  assert.equal(report.toolchainAudit.status, "completed");
  assert.equal(report.safetyBoundaryAudit.status, "completed");
  assert.equal(report.autonomyReadiness.status, "completed");
  assert.equal(report.autonomyReadiness.applicationModuleAudit.modules.social, true);
  assert.equal(report.autonomyReadiness.applicationModuleAudit.modules.nexus, true);
  assert.equal(report.autonomyReadiness.applicationModuleAudit.modules.ai, true);
  assert.equal(report.autonomyReadiness.applicationModuleAudit.modules.music, true);
  assert.ok(report.autonomyReadiness.applicationModuleAudit.details.every(module =>
    Number.isInteger(module.sourceFileCount) && Number.isInteger(module.testFileCount) &&
    Array.isArray(module.entrypoints) && typeof module.coverageAssessment === "string"));
  assert.equal(report.platformAudit.status, "completed");
  assert.ok(report.analysis.findings.every(item =>
    ["critical","high","medium","low","info"].includes(item.severity) &&
    typeof item.title === "string" && typeof item.rootCause === "string" &&
    typeof item.recommendation === "string" && Array.isArray(item.evidence) &&
    Array.isArray(item.regressionTests)));
});
