const FORBIDDEN_RUNNER_PATTERNS = Object.freeze([
  /\bwrangler\s+deploy\b/i,
  /\bgit\s+push\b/i,
  /CLOUDFLARE_API_TOKEN/,
  /createOrUpdateFileContents/
]);

export function buildIntelligenceStaticSecurityAudit({ workerSource, runnerSource, protocolSource } = {}) {
  for (const value of [workerSource, runnerSource, protocolSource]) {
    if (typeof value !== "string" || value.length < 1 || Buffer.byteLength(value, "utf8") > 1024 * 1024) {
      return { ok: false, code: "audit_source_invalid" };
    }
  }
  const checks = [
    {
      id: "browser_origin_guard",
      passed: /origin\s*&&\s*origin\s*!==\s*ALLOWED_ORIGIN/.test(workerSource),
      detail: "Worker source contains an explicit browser-origin guard."
    },
    {
      id: "separate_agent_and_owner_identities",
      passed: workerSource.includes("MEHRAN_AGENT_TOKEN") && workerSource.includes("MEHRAN_ORCHESTRATOR_TOKEN"),
      detail: "Worker source references separate agent and owner identities."
    },
    {
      id: "rate_limit_enforcement",
      passed: /\bcheckRateLimit\s*\(/.test(workerSource),
      detail: "Worker source contains a rate-limit enforcement call."
    },
    {
      id: "runner_read_only_contents_permission",
      passed: /permissions:\s*\n\s*contents:\s*read/.test(runnerSource),
      detail: "Runner workflow declares read-only repository contents permission."
    },
    {
      id: "runner_has_no_deploy_or_repository_write_commands",
      passed: FORBIDDEN_RUNNER_PATTERNS.every(pattern => !pattern.test(runnerSource)),
      detail: "Runner source contains none of the fixed forbidden deployment or repository-write patterns."
    },
    {
      id: "protocol_requires_end_to_end_acceptance",
      passed: protocolSource.includes("Do not describe the protocol as active until the acceptance criteria have passed in an end-to-end test."),
      detail: "Execution protocol explicitly requires end-to-end acceptance before claiming activation."
    }
  ];
  const failed = checks.filter(item => !item.passed).length;
  return {
    ok: true,
    report: {
      type: "source_security_audit",
      mode: "deterministic_read_only_static_audit",
      summary: { checks: checks.length, passed: checks.length - failed, failed, status: failed === 0 ? "passed" : "attention_required" },
      checks,
      limitations: [
        "This is a bounded static pattern audit, not a penetration test or comprehensive security review.",
        "It checks only the three supplied source snapshots and does not access secrets, credentials, wallet data, user records, or production state.",
        "Passing checks establish only that the listed source patterns were present or absent; they do not prove runtime security."
      ]
    }
  };
}
