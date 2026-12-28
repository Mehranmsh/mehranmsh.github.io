/** Shared, non-lossy classification of observed isolated-test failure signals. */
export function classifyIsolatedTestFailureClasses(evidence, fallbackClass) {
  const text = [evidence?.stderrTail, evidence?.stdoutTail]
    .filter(value => typeof value === "string").join("\n").slice(-4000);
  // Preserve every independently observed cause. The first item remains the
  // conservative primary classification; infrastructure causes stay first.
  const rules = [
    ["environment_network", /ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|fetch failed|network error|socket hang up|TLS handshake|CERT_HAS_EXPIRED/i],
    ["environment_dns", /ENOTFOUND|EAI_AGAIN|DNS lookup|temporary failure in name resolution/i],
    ["environment_rate_limit", /HTTP\s?429|rate.?limit|too many requests|secondary rate limit|API rate limit/i],
    ["environment_http_gateway", /HTTP\s?(?:502|503|504)|bad gateway|service unavailable|gateway timeout/i],
    ["environment_permission", /EACCES|EPERM|permission denied|operation not permitted|read-only file system/i],
    ["environment_resource", /out of memory|ENOMEM|heap out of memory|JavaScript heap|resource temporarily unavailable|no space left on device/i],
    ["environment_container", /docker daemon|cannot connect to the docker|container runtime|runner image .* unavailable|failed to start.*container/i],
    ["module_import", /ModuleNotFoundError|ImportError/i],
    ["module_export_mismatch", /does not provide an export named|has no exported member|not exported by/i],
    ["module_resolution", /ERR_MODULE_NOT_FOUND|Cannot find module|Cannot resolve package/i],
    ["syntax", /SyntaxError|IndentationError|TabError|ERR_PARSE/i],
    ["assertion", /AssertionError|ERR_ASSERTION/i],
    ["test_framework_import_missing", /ReferenceError:\s*(?:describe|it|test|expect)\s+is not defined/i],
    ["type_error", /TypeError/i],
    ["reference_error", /ReferenceError/i],
    ["timeout", /TimeoutError|timed? out/i]
  ];
  const matched = rules.filter(([, pattern]) => pattern.test(text)).map(([code]) => code);
  if (typeof fallbackClass === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(fallbackClass) &&
      !matched.includes(fallbackClass)) matched.push(fallbackClass);
  return matched.length ? matched : [];
}

