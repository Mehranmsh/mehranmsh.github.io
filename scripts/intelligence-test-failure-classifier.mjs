/** Shared, non-lossy classification of observed isolated-test failure signals. */
export function classifyIsolatedTestFailureClasses(evidence, fallbackClass) {
  // Bound each stream independently so a large stdout tail cannot evict
  // the more diagnostic stderr tail from classification.
  const text = [evidence?.stderrTail, evidence?.stdoutTail]
    .filter(value => typeof value === "string")
    .map(value => value.slice(-12000)).join("\n");
  // Preserve every independently observed cause. The first item remains the
  // conservative primary classification; infrastructure causes stay first.
  const rules = [
    ["d1_internal_error", /d1_internal_error|D1 internal error|D1_ERROR/i],
    ["d1_json1_unsupported", /d1_json1_unsupported|D1.*json_each|no such function:\s*json_each|JSON1.*(?:unsupported|not available)/i],
    ["d1_schema_mismatch", /d1_schema_mismatch|D1.*(?:no such table|no such column|schema mismatch)/i],
    ["d1_quota_exceeded", /d1_quota_exceeded|D1.*(?:quota|limit)|database (?:read|write) limit|exceeded.*D1/i],
    ["d1_binding_missing", /d1_binding_missing|D1 binding.*(?:missing|not configured)|binding.*D1.*not found|env\.DB.*undefined/i],
    ["d1_query_timeout", /d1_query_timeout|D1.*(?:timeout|timed out)|query execution timed out/i],
    ["d1_transaction_conflict", /d1_transaction_conflict|D1.*(?:busy|locked|transaction conflict)/i],
    ["environment_network", /ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET)|ERR_NETWORK|fetch failed|network error|network unreachable|socket hang up/i],
    ["environment_dns", /ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|ERR_NAME_NOT_RESOLVED|getaddrinfo|DNS lookup|temporary failure in name resolution/i],
    ["environment_tls", /TLS handshake|CERT_HAS_EXPIRED|certificate verify failed|unable to verify the first certificate|self[- ]signed certificate|certificate is not yet valid/i],
    ["environment_proxy", /proxy connection|proxy authentication|required proxy|tunnel connection failed|HTTP proxy/i],
    ["environment_rate_limit", /HTTP\s?429|rate.?limit|too many requests|secondary rate limit|API rate limit/i],
    ["environment_quota", /quota exceeded|daily quota|resource exhausted|insufficient quota/i],
    ["environment_http_gateway", /HTTP\s?(?:408|5(?!00|01|05|07)\d\d)\b|status(?:Code)?\s*[:=]\s*(?:408|5(?!00|01|05|07)\d\d)\b|bad gateway|service unavailable|gateway timeout/i],
    ["environment_service", /HTTP\s?(?:500|501|505|507)\b|status(?:Code)?\s*[:=]\s*(?:500|501|505|507)\b|upstream error|internal server error/i],
    ["environment_permission", /EACCES|EPERM|permission denied|operation not permitted|HTTP\s?403\b|status(?:Code)?\s*[:=]\s*403\b|forbidden/i],
    ["environment_authentication", /HTTP\s?401\b|status(?:Code)?\s*[:=]\s*401\b|unauthorized|authentication failed|invalid credentials|token expired|bad credentials/i],
    ["environment_resource", /out of memory|ENOMEM|heap out of memory|JavaScript heap|resource temporarily unavailable/i],
    ["environment_storage", /ENOSPC|no space left on device|disk quota exceeded|read-only file system|I\/O error/i],
    ["environment_database", /SQLITE_BUSY|SQLITE_LOCKED|database is locked|connection pool exhausted|too many connections/i],
    ["environment_dependency_registry", /npm ERR!.*(?:EAI_AGAIN|ECONNRESET|ETIMEDOUT)|registry .* unavailable|package registry|pypi.*(?:unavailable|timeout)|failed to fetch.*package/i],
    ["environment_clock", /clock skew|system clock.*(?:behind|ahead)/i],
    ["environment_container", /docker daemon|cannot connect to the docker|container runtime|runner image .* unavailable|failed to start.*container|OCI runtime|containerd|podman/i],
    ["configuration", /invalid config|configuration error|config parse|malformed .*config|missing required environment variable/i],
    ["migration", /migration failed|migration version conflict|schema migration|cannot migrate|migration.*already applied/i],
    ["data_integrity", /foreign key constraint failed|data integrity|checksum mismatch|corrupt(?:ed)? data|duplicate key value violates unique constraint/i],
    ["serialization", /serialization failure|could not serialize access|deserialize|invalid serialized data/i],
    ["concurrency_conflict", /deadlock|write conflict|optimistic lock|lease conflict|already claimed|concurrent update/i],
    ["race_condition", /race condition|timing-dependent|flaky due to timing|concurrent modification/i],
    ["cache_consistency", /stale cache|cache inconsistency|cache coherence|cache entry.*(?:stale|corrupt)/i],
    ["api_contract", /HTTP\s?(?:400|404|405|406|409|410|412|415|416|417|422|424|428|431|451)\b|unexpected response shape|API contract|response schema mismatch|unsupported API version/i],
    ["worker_runtime", /worker threw exception|worker runtime|script startup exceeded|workerd.*(?:crash|error)|uncaught exception in worker/i],
    ["platform_compatibility", /not supported on this platform|platform-specific|operation not supported|unsupported operating system|architecture mismatch/i],
    ["filesystem", /ENOENT|ENOTDIR|EISDIR|file not found|no such file or directory|path is a directory/i],
    ["validation_failure", /schema validation|invalid payload|contract violation|validation failed|unexpected field/i],
    ["test_discovery", /no tests found|no tests to run|test files? not found|could not find.*test|collected 0 items/i],
    ["test_framework", /jest.*not found|vitest.*not found|pytest.*not found|unknown option.*(?:jest|vitest|pytest)|test runner.*not installed/i],
    ["database", /SQLITE_ERROR|syntax error.*SQL|relation .* does not exist|no such table|constraint failed/i],
    ["process_crash", /SIGSEGV|SIGABRT|segmentation fault|process exited unexpectedly|fatal process error/i],
    ["build_toolchain", /ERR_OSSL_EVP_UNSUPPORTED|unsupported engine|node-gyp.*failed|compiler .* not found|fatal error:.*file not found|linker command failed/i],
    ["dependency_integrity", /integrity checksum failed|EINTEGRITY|hash mismatch|lockfile.*(?:out of date|inconsistent)|package integrity/i],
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

