import test from "node:test";
import assert from "node:assert/strict";
import { buildIntelligenceStaticSecurityAudit } from "./intelligence-static-security-audit.mjs";

const workerSource = [
  "const ALLOWED_ORIGIN = 'https://example.invalid';",
  "if (origin && origin !== ALLOWED_ORIGIN) return new Response('forbidden');",
  "const agent = env.MEHRAN_AGENT_TOKEN;",
  "const owner = env.MEHRAN_ORCHESTRATOR_TOKEN;",
  "checkRateLimit(request);"
].join("\n");
const runnerSource = "permissions:\n  contents: read\n";
const protocolSource = "Do not describe the protocol as active until the acceptance criteria have passed in an end-to-end test.";

test("bounded static security audit reports six deterministic checks without AI", () => {
  const result = buildIntelligenceStaticSecurityAudit({ workerSource, runnerSource, protocolSource });
  assert.equal(result.ok, true);
  assert.equal(result.report.type, "source_security_audit");
  assert.equal(result.report.mode, "deterministic_read_only_static_audit");
  assert.equal(result.report.summary.checks, 6);
  assert.equal(result.report.summary.passed, 6);
  assert.equal(result.report.summary.failed, 0);
  assert.equal(result.report.summary.status, "passed");
});

test("audit flags deploy and repository-write commands", () => {
  const result = buildIntelligenceStaticSecurityAudit({
    workerSource, runnerSource: "permissions:\n  contents: write\nrun: git push origin main",
    protocolSource
  });
  assert.equal(result.report.summary.status, "attention_required");
  assert.equal(result.report.summary.failed, 2);
});

test("audit rejects missing, empty, and oversized source snapshots", () => {
  assert.equal(buildIntelligenceStaticSecurityAudit({ workerSource, runnerSource, protocolSource: "" }).code, "audit_source_invalid");
  assert.equal(buildIntelligenceStaticSecurityAudit({ workerSource, runnerSource, protocolSource: "x".repeat(1024 * 1024 + 1) }).code, "audit_source_invalid");
});

test("audit output makes its limited static scope explicit", () => {
  const result = buildIntelligenceStaticSecurityAudit({ workerSource, runnerSource, protocolSource });
  assert.match(result.report.limitations.join(" "), /not a penetration test/);
  assert.match(result.report.limitations.join(" "), /does not prove runtime security/);
});
