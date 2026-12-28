/** Shared, non-lossy classification of observed isolated-test failure signals. */
export function classifyIsolatedTestFailureClasses(evidence, fallbackClass) {
  const text = [evidence?.stderrTail, evidence?.stdoutTail]
    .filter(value => typeof value === "string").join("\n").slice(-4000);
  // Preserve every independently observed cause. The first item remains the
  // conservative primary classification; infrastructure causes stay first.
  const rules = [
    ["environment_network", /ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET)|ERR_NETWORK|fetch failed|network error|network unreachable|socket hang up|TLS handshake|CERT_HAS_EXPIRED/i],
    ["environment_dns", /ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|ERR_NAME_NOT_RESOLVED|getaddrinfo|DNS lookup|temporary failure in name resolution/i],
    ["environment_rate_limit", /HTTP\s?429|rate.?limit|too many requests|secondary rate limit|API rate limit/i],
    ["environment_http_gateway", /HTTP\s?(?:408|5\d\d)\b|status(?:Code)?\s*[:=]\s*(?:408|5\d\d)\b|internal server error|bad gateway|service unavailable|gateway timeout/i],
    ["environment_permission", /EACCES|EPERM|permission denied|operation not permitted|read-only file system|HTTP\s?(?:401|403)\b|status(?:Code)?\s*[:=]\s*(?:401|403)\b|unauthorized|forbidden/i],
    ["environment_resource", /out of memory|ENOMEM|heap out of memory|JavaScript heap|resource temporarily unavailable|no space left on device/i],
    ["environment_container", /docker daemon|cannot connect to the docker|container runtime|runner image .* unavailable|failed to start.*container|OCI runtime|containerd|podman/i],
    ["module_import", /ModuleNotFoundError|ImportError/i],
    ["module_export_mismatch", /does not provide an export named|has no exported member|not exported by|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_PACKAGE_IMPORT_NOT_DEFINED|ERR_REQUIRE_ESM/i],
    ["module_resolution", /ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|Cannot resolve package/i],
    ["syntax", /SyntaxError|IndentationError|TabError|ERR_PARSE|Unexpected token|Unexpected end of input|Invalid or unexpected token|Unterminated string constant/i],
    ["assertion", /AssertionError|ERR_ASSERTION/i],
    ["test_framework_import_missing", /ReferenceError:\s*(?:describe|it|test|expect)\s+is not defined|NameError:\s*name\s+["']?(?:pytest|unittest|TestCase|mock)["']?\s+is not defined/i],
    ["type_error", /TypeError/i],
    ["reference_error", /ReferenceError/i],
    ["timeout", /TimeoutError|timeout|deadline exceeded|timed? out/i]
  ];
  const matched = rules.filter(([, pattern]) => pattern.test(text)).map(([code]) => code);
  if (typeof fallbackClass === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(fallbackClass) &&
      !matched.includes(fallbackClass)) matched.push(fallbackClass);
  return matched.length ? matched : [];
}

