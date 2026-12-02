import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSourceSecurityAudit } from "./intelligence-source-security-audit.mjs";

test("source security audit requires complete bounded evidence", () => {
  const result = summarizeSourceSecurityAudit({ status: "blocked", result: "partial" });
  assert.equal(result.status, "blocked");
});

test("source security audit emits the exact Worker-accepted deterministic report contract", () => {
  const report = {
    type: "inspect_repository",
    inventory: true,
    commitSha: "a".repeat(40),
    inventorySummary: { filesInspected: 12, totalBytes: 1200, inventorySha256: "b".repeat(64) },
    sourceFileEvidence: {
      "worker.js": { sha: "c".repeat(64), bytes: 800 },
      ".github/workflows/mehran-intelligence-runner.yml": { sha: "d".repeat(64), bytes: 400 }
    },
    safetyBoundaryAudit: { status: "completed", findingCount: 0 },
    platformAudit: {
      status: "completed", findingCount: 1,
      routeSurface: { status: "completed" },
      migrationInventory: { status: "completed" },
      workflowSafety: { status: "completed" },
      frontendSurface: { status: "completed" },
      ciIsolation: { status: "completed" },
      outboundCalls: { status: "completed" }
    },
    toolchainAudit: { status: "completed", findingCount: 0 },
    dependencyAudit: { status: "completed", unresolvedCount: 0, cycleCount: 0 }
  };
  const result = summarizeSourceSecurityAudit({ status: "completed", result: JSON.stringify(report) });
  assert.equal(result.status, "completed");
  const parsed = JSON.parse(result.result);
  assert.equal(parsed.type, "source_security_audit");
  assert.equal(parsed.mode, "deterministic_read_only_static_audit");
  assert.equal(parsed.summary.checks, 6);
  assert.equal(parsed.summary.failed, 1);
  assert.equal(parsed.summary.status, "attention_required");
  assert.ok(parsed.files["worker.js"]);
  assert.ok(parsed.files[".github/workflows/mehran-intelligence-runner.yml"]);
  assert.equal(parsed.checks.length, parsed.summary.checks);
});

test("source security audit rejects missing audit sections and malformed reports", () => {
  assert.equal(summarizeSourceSecurityAudit({ status: "completed", result: "{}" }).status, "blocked");
  assert.equal(summarizeSourceSecurityAudit({ status: "completed", result: "not-json" }).status, "blocked");
});

test("source security audit rejects a completed parent with a blocked platform sub-audit", () => {
  const report = {
    inventory: true,
    commitSha: "a".repeat(40),
    inventorySummary: { filesInspected: 12, inventorySha256: "b".repeat(64) },
    sourceFileEvidence: {
      "worker.js": { sha: "c".repeat(64), bytes: 800 },
      ".github/workflows/mehran-intelligence-runner.yml": { sha: "d".repeat(64), bytes: 400 }
    },
    safetyBoundaryAudit: { status: "completed", findingCount: 0 },
    platformAudit: {
      status: "completed", findingCount: 0,
      routeSurface: { status: "completed" },
      migrationInventory: { status: "blocked" },
      workflowSafety: { status: "completed" },
      frontendSurface: { status: "completed" },
      ciIsolation: { status: "completed" },
      outboundCalls: { status: "completed" }
    },
    toolchainAudit: { status: "completed", findingCount: 0 },
    dependencyAudit: { status: "completed", unresolvedCount: 0, cycleCount: 0 }
  };
  assert.equal(summarizeSourceSecurityAudit({ status: "completed", result: JSON.stringify(report) }).status, "blocked");
});
