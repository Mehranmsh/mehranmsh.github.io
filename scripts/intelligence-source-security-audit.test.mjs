import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSourceSecurityAudit } from "./intelligence-source-security-audit.mjs";

test("source security audit requires complete bounded evidence", () => {
  const result = summarizeSourceSecurityAudit({ status: "blocked", result: "partial" });
  assert.equal(result.status, "blocked");
});

test("source security audit reports only complete inventory audit sections", () => {
  const report = {
    inventory: true,
    commitSha: "a".repeat(40),
    inventorySummary: { filesInspected: 12, totalBytes: 1200 },
    safetyBoundaryAudit: { status: "completed", findingCount: 0 },
    platformAudit: { status: "completed", findingCount: 1 },
    dependencyAudit: { status: "completed", unresolvedCount: 0 }
  };
  const result = summarizeSourceSecurityAudit({ status: "completed", result: JSON.stringify(report) });
  assert.equal(result.status, "completed");
  const parsed = JSON.parse(result.result);
  assert.equal(parsed.mode, "bounded_read_only_source_security_audit");
  assert.equal(parsed.platformAudit.findingCount, 1);
  assert.equal(parsed.limitations.length, 2);
});

test("source security audit rejects missing audit sections and malformed reports", () => {
  assert.equal(summarizeSourceSecurityAudit({ status: "completed", result: "{}" }).status, "blocked");
  assert.equal(summarizeSourceSecurityAudit({ status: "completed", result: "not-json" }).status, "blocked");
});
