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
    ["environment_authentication", /HTTP\\s?401|unauthorized|authentication failed|invalid credentials|token expired|permission denied.*api/i],
    ["environment_service", /HTTP\\s?(?:500|501|505|507)|internal server error|upstream error|service temporarily unavailable/i],
    ["environment_storage", /ENOSPC|no space left on device|disk quota exceeded|read-only file system|I\\/O error/i],
    ["environment_database", /SQLITE_BUSY|SQLITE_LOCKED|database is locked|connection pool exhausted|too many connections|deadlock detected/i],
    ["environment_dependency_registry", /npm ERR!.*(?:EAI_AGAIN|ECONNRESET|ETIMEDOUT)|registry .* unavailable|package registry|pypi.*(?:unavailable|timeout)|failed to fetch.*package/i],
    ["environment_clock", /clock skew|system clock.*(?:behind|ahead)|certificate is not yet valid|not yet valid.*certificate/i],
    ["build_toolchain", /ERR_OSSL_EVP_UNSUPPORTED|unsupported engine|node-gyp.*failed|compiler .* not found|fatal error:.*file not found|linker command failed/i],
    ["configuration", /invalid config|configuration error|config parse|malformed .*config|missing required environment variable/i],
    ["database", /SQLITE_ERROR|syntax error.*SQL|relation .* does not exist|no such table|constraint failed/i],
    ["concurrency_conflict", /deadlock|serialization failure|write conflict|optimistic lock|lease conflict|already claimed/i],
    ["validation_failure", /schema validation|invalid payload|contract violation|validation failed|unexpected field/i],
    ["test_discovery", /no tests found|no tests to run|test files? not found|could not find.*test|collected 0 items/i],
    ["test_framework", /jest.*not found|vitest.*not found|pytest.*not found|unknown option.*(?:jest|vitest|pytest)|test runner.*not installed/i],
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

