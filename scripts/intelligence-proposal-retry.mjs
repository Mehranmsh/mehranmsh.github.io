import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

const BLOCKED_FAILURE = /secret|token|credential|auth(?:entication|orization)?|wallet|transaction|permission|security|network|timeout|quota|rate.?limit|docker.*(?:missing|unavailable)|container.*(?:missing|unavailable)/i;

function readFinalTapSummary(output) {
  const text = String(output || "").replace(/\r\n/g, "\n").trimEnd();
  // Node's TAP reporter emits one ordered summary block at the very end.
  // Requiring the suffix prevents arbitrary test output from impersonating
  // a TAP failure summary.
  if ((text.match(/(?:^|\n)# tests [0-9]+\n/g) || []).length !== 1) return null;
  const match = text.match(/(?:^|\n)# tests ([0-9]+)\n(?:# suites ([0-9]+)\n)?# pass ([0-9]+)\n# fail ([0-9]+)\n# cancelled ([0-9]+)\n(?:# skipped ([0-9]+)\n)?(?:# todo ([0-9]+)\n)?(?:# duration_ms ([0-9]+(?:\.[0-9]+)?)\n?)?$/);
  if (!match) return null;
  return {
    total: Number(match[1]),
    suites: Number(match[2] || 0),
    passed: Number(match[3]),
    failed: Number(match[4]),
    cancelled: Number(match[5]),
    skipped: Number(match[6] || 0),
    todo: Number(match[7] || 0)
  };
}

export function planBoundedProposalRetry({ proposalId, baseSha, targetPath, stdout = "", stderr = "", exitCode } = {}) {
  if (!/^[a-f0-9]{8}-[a-f0-9-]{27,35}$/i.test(String(proposalId || "")) ||
      !/^[a-f0-9]{40}$/.test(String(baseSha || "")) ||
      !isAllowedPatchPath(targetPath) ||
      !Number.isInteger(exitCode) || exitCode === 0) {
    return { retry: false, reason: "invalid_retry_evidence" };
  }
  const combined = (String(stdout).slice(-12000) + "\n" + String(stderr).slice(-12000)).slice(-24000);
  if (!combined || BLOCKED_FAILURE.test(combined)) {
    return { retry: false, reason: "unsafe_or_non_test_failure" };
  }
  const summary = readFinalTapSummary(stdout);
  if (!summary || summary.failed < 1 ||
      summary.total !== summary.passed + summary.failed + summary.cancelled + summary.skipped + summary.todo) {
    return { retry: false, reason: "test_failure_not_confirmed" };
  }
  const failed = Math.min(100, summary.failed);
  const passed = Math.min(10000, summary.passed);
  const failureClass = /AssertionError|assertion/i.test(combined)
    ? "test_assertion_failure"
    : /ERR_MODULE_NOT_FOUND|Cannot find module/i.test(combined)
      ? "module_resolution_failure"
      : "isolated_test_suite_failure";
  const requestId = String(proposalId).toLowerCase() + ".retry1";
  const objective = [
    "One bounded self-repair retry. The previous proposal failed its network-disabled isolated Node test suite.",
    "Sanitized evidence: " + failureClass + "; passed=" + passed + "; failed=" + failed + "; exitCode=" + exitCode + ".",
    "Inspect the immutable source and make at most one minimal evidence-supported correction for this test failure.",
    "Do not change authentication, permissions, security policy, secrets, workflows, deployment, wallet, transactions, user data, or protected configuration.",
    "If the cause is not directly supported by the evidence, do not invent a fix; return no proposal."
  ].join(" ").slice(0, 800);
  return {
    retry: true,
    reason: failureClass,
    requestId,
    objective,
    baseSha,
    targetPath,
    maxRetries: 1
  };
}

export function canRetryProposalRequest(requestId) {
  return typeof requestId === "string" &&
    /^[A-Za-z0-9._:-]{8,160}$/.test(requestId) &&
    !/\.retry[0-9]+$/i.test(requestId);
}
