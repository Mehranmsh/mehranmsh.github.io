import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

const BLOCKED_FAILURE = /secret|token|credential|auth(?:entication|orization)?|wallet|transaction|permission|security|network|timeout|quota|rate.?limit|docker.*(?:missing|unavailable)|container.*(?:missing|unavailable)/i;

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
  const pass = combined.match(/# pass (\d+)/);
  const fail = combined.match(/# fail (\d+)/);
  if (!fail || Number(fail[1]) < 1) {
    return { retry: false, reason: "test_failure_not_confirmed" };
  }
  const failed = Math.min(100, Number(fail[1]));
  const passed = Math.min(10000, Number(pass?.[1] || 0));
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
