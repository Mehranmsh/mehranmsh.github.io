/** Shared, non-lossy classification of observed isolated-test failure signals. */
export function classifyIsolatedTestFailureClasses(evidence, fallbackClass) {
  // Inspect the complete bounded runner excerpt, not only its final 4 KB:
  // useful infrastructure causes often precede a long assertion/stack tail.
  const text = [evidence?.stderrTail, evidence?.stdoutTail]
    .filter(value => typeof value === "string").join("\n").slice(-12000);
  // Preserve every independently observed cause. Keep environmental causes
  // ahead of source/test causes so infrastructure failures are not mislabeled.
  const rules = [
    ["environment_network", /ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|fetch failed|network error|socket hang up/i],
    ["environment_dns", /ENOTFOUND|EAI_AGAIN|DNS lookup|temporary failure in name resolution/i],
    ["environment_tls", /TLS handshake|CERT_HAS_EXPIRED|certificate verify failed|unable to verify the first certificate|self[- ]signed certificate|certificate is not yet valid/i],
    ["environment_proxy", /proxy connection|proxy authentication|required proxy|tunnel connection failed|HTTP proxy/i],
    ["environment_rate_limit", /HTTP\s?429|rate.?limit|too many requests|secondary rate limit|API rate limit/i],
    ["environment_quota", /quota exceeded|daily quota|resource exhausted|insufficient quota/i],
    ["environment_http_gateway", /HTTP\s?(?:502|503|504)|bad gateway|service unavailable|gateway timeout/i],
    ["environment_permission", /EACCES|EPERM|permission denied|operation not permitted|read-only file system|HTTP\s?403|forbidden/i],
    ["environment_resource", /out of memory|ENOMEM|heap out of memory|JavaScript heap|resource temporarily unavailable|no space left on device/i],
    ["environment_container", /docker daemon|cannot connect to the docker|container runtime|runner image .* unavailable|failed to start.*container/i],
    ["environment_authentication", /HTTP\s?401|unauthorized|authentication failed|invalid credentials|token expired|bad credentials/i],
    ["environment_service", /HTTP\s?(?:500|501|505|507)|internal server error|upstream error|service temporarily unavailable/i],
    ["environment_storage", /ENOSPC|no space left on device|disk quota exceeded|read-only file system|I\/O error/i],
    ["environment_database", /SQLITE_BUSY|SQLITE_LOCKED|database is locked|connection pool exhausted|too many connections|deadlock detected/i],
    ["environment_dependency_registry", /npm ERR!.*(?:EAI_AGAIN|ECONNRESET|ETIMEDOUT)|registry .* unavailable|package registry|pypi.*(?:unavailable|timeout)|failed to fetch.*package/i],
    ["environment_clock", /clock skew|system clock.*(?:behind|ahead)|certificate is not yet valid|not yet valid.*certificate/i],
    ["build_toolchain", /ERR_OSSL_EVP_UNSUPPORTED|unsupported engine|node-gyp.*failed|compiler .* not found|fatal error:.*file not found|linker command failed/i],
    ["dependency_integrity", /integrity checksum failed|EINTEGRITY|hash mismatch|lockfile.*(?:out of date|inconsistent)|package integrity/i],
    ["configuration", /invalid config|configuration error|config parse|malformed .*config|missing required environment variable/i],
    ["migration", /migration failed|migration version conflict|schema migration|cannot migrate|migration.*already applied/i],
    ["data_integrity", /foreign key constraint failed|data integrity|checksum mismatch|corrupt(?:ed)? data|duplicate key value violates unique constraint/i],
    ["serialization", /serialization failure|could not serialize access|deserialize|invalid serialized data/i],
    ["concurrency_conflict", /deadlock|write conflict|optimistic lock|lease conflict|already claimed|concurrent update/i],
    ["race_condition", /race condition|timing-dependent|flaky due to timing|concurrent modification/i],
    ["cache_consistency", /stale cache|cache inconsistency|cache coherence|cache entry.*(?:stale|corrupt)/i],
    ["api_contract", /HTTP\s?4\d\d|unexpected response shape|API contract|response schema mismatch|unsupported API version/i],
    ["worker_runtime", /worker threw exception|worker runtime|script startup exceeded|workerd.*(?:crash|error)|uncaught exception in worker/i],
    ["platform_compatibility", /not supported on this platform|platform-specific|operation not supported|unsupported operating system|architecture mismatch/i],
    ["filesystem", /ENOENT|ENOTDIR|EISDIR|file not found|no such file or directory|path is a directory/i],
    ["configuration", /invalid config|configuration error|config parse|malformed .*config|missing required environment variable/i],
    ["database", /SQLITE_ERROR|syntax error.*SQL|relation .* does not exist|no such table|constraint failed/i],
    ["validation_failure", /schema validation|invalid payload|contract violation|validation failed|unexpected field/i],
    ["test_discovery", /no tests found|no tests to run|test files? not found|could not find.*test|collected 0 items/i],
    ["test_framework", /jest.*not found|vitest.*not found|pytest.*not found|unknown option.*(?:jest|vitest|pytest)|test runner.*not installed/i],
    ["module_import", /ModuleNotFoundError|ImportError/i],
    ["module_export_mismatch", /does not provide an export named|has no exported member|not exported by/i],
    ["module_resolution", /ERR_MODULE_NOT_FOUND|Cannot find module|Cannot resolve package/i],
    ["process_crash", /SIGSEGV|SIGABRT|segmentation fault|process exited unexpectedly|fatal process error/i],
    ["syntax", /SyntaxError|IndentationError|TabError|ERR_PARSE/i],
    ["assertion", /AssertionError|ERR_ASSERTION/i],
    ["test_framework_import_missing", /ReferenceError:\s*(?:describe|it|test|expect)\s+is not defined/i],
    ["type_error", /TypeError/i],
    ["reference_error", /ReferenceError/i],
    ["timeout", /TimeoutError|timed? out|deadline exceeded/i]
  ];
  const matched = [...new Set(rules.filter(([, pattern]) => pattern.test(text)).map(([code]) => code))];
  if (typeof fallbackClass === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(fallbackClass) &&
      !matched.includes(fallbackClass)) matched.push(fallbackClass);
  return matched;
}
