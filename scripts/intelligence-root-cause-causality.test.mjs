import test from "node:test";
import { isSupportedGithubNativeRootCauseTestPath, createGithubNativeRootCauseCacheKey, analyzeGithubNativeRootCause } from "./intelligence-github-native-root-cause-analysis.mjs";
import { createHash } from "node:crypto";
import { classifyIsolatedTestFailureClasses } from "./intelligence-test-failure-classifier.mjs";
import assert from "node:assert/strict";
import { buildRootCauseFailureEvidence, collectBoundedDependencyPaths, evaluateRootCauseCausality, validateRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";

const root = "/workspace/repo";
const candidatePath = "scripts/runtime.mjs";
const output = [
  "not ok 1 - runtime operation",
  "  error: AssertionError [ERR_ASSERTION]: expected true",
  "      at run (/workspace/repo/scripts/runtime.mjs:42:9)",
  "      at TestContext.<anonymous> (/workspace/repo/scripts/runtime.test.mjs:18:5)"
].join("\n");

function evidence(overrides = {}) {
  return buildRootCauseFailureEvidence({
    output, failureClass: "assertion", total: 1, failed: 1, root, ...overrides
  });
}


test("dependency graph traversal is cycle-safe and visits each node once", () => {
  const graph = {
    "scripts/a.mjs": ["scripts/b.mjs", "scripts/c.mjs"],
    "scripts/b.mjs": ["scripts/a.mjs", "scripts/d.mjs"],
    "scripts/c.mjs": ["scripts/d.mjs"],
    "scripts/d.mjs": ["scripts/a.mjs"]
  };
  const result = collectBoundedDependencyPaths({
    seedPaths: ["scripts/a.mjs"],
    resolveDependencies: path => graph[path] || []
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.paths, ["scripts/b.mjs", "scripts/c.mjs", "scripts/d.mjs"]);
});

test("dependency graph traversal reports incomplete when pending-node bound is exceeded", () => {
  const children = Array.from({ length: 41 }, (_, index) => "scripts/module-" + index + ".mjs");
  const result = collectBoundedDependencyPaths({
    seedPaths: ["scripts/root.mjs"],
    resolveDependencies: path => path === "scripts/root.mjs" ? children : [],
    maxPaths: 40,
    maxPending: 40
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "dependency_graph_limit_reached");
  assert.equal(result.paths.length, 40);
});

test("dependency graph traversal reports incomplete when node bound leaves queued dependencies", () => {
  const graph = {
    "scripts/root.mjs": ["scripts/a.mjs", "scripts/b.mjs"],
    "scripts/a.mjs": ["scripts/c.mjs"]
  };
  const result = collectBoundedDependencyPaths({
    seedPaths: ["scripts/root.mjs"],
    resolveDependencies: path => graph[path] || [],
    maxPaths: 1
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "dependency_graph_limit_reached");
  assert.deepEqual(result.paths, ["scripts/a.mjs"]);
});

test("dependency graph traversal reports resolver failures instead of claiming completeness", () => {
  const result = collectBoundedDependencyPaths({
    seedPaths: ["scripts/root.mjs"],
    resolveDependencies: () => { throw new Error("resolver failed"); }
  });
  assert.equal(result.complete, false);
  assert.equal(result.resolverFailed, true);
});


test("default dependency graph bounds cover a broad source graph without silently truncating", () => {
  const children = Array.from({ length: 45 }, (_, index) => "scripts/dependency-" + index + ".mjs");
  const result = collectBoundedDependencyPaths({
    seedPaths: ["scripts/root.mjs"],
    resolveDependencies: path => path === "scripts/root.mjs" ? children : []
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "dependency_graph_limit_reached");
  assert.equal(result.paths.length, 40);
});

test("root-cause evidence retains expanded platform, crash, concurrency, cache, migration, and API signals", () => {
  const signals = [
    "SIGSEGV: process exited unexpectedly",
    "operation not supported on this platform: architecture mismatch",
    "cache inconsistency detected during concurrent modification",
    "worker runtime uncaught exception",
    "migration version conflict; schema migration failed",
    "API contract response schema mismatch",
    "serialization failure: invalid serialized data"
  ];
  const result = buildRootCauseFailureEvidence({
    output: signals.join("\n"),
    failureClass: "process_crash",
    failureClasses: ["process_crash", "platform_compatibility", "cache_consistency", "worker_runtime", "migration", "api_contract", "serialization"],
    total: 1,
    failed: 1,
    root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.equal(result.frames.length, 0);
  assert.equal(result.signatureSha256.length, 64);
});

test("root-cause evidence retains expanded HTTP service and resource failure lines", () => {
  const signals = [
    "HTTP 500 internal server error",
    "HTTP 501 service unavailable",
    "HTTP 505 upstream error",
    "HTTP 507 resource temporarily unavailable",
    "pypi package registry timeout",
    "data integrity checksum mismatch",
    "schema validation failed: unexpected field",
    "vitest not found in workspace"
  ];
  const result = buildRootCauseFailureEvidence({
    output: signals.join("\n"),
    failureClass: "environment_service",
    failureClasses: ["environment_service", "environment_http_gateway", "environment_resource", "environment_dependency_registry"],
    total: 1, failed: 1, root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.match(result.signatureSha256, /^[a-f0-9]{64}$/);
});

test("failure evidence extracts TypeScript and expanded-root stack frames", () => {
  const result = buildRootCauseFailureEvidence({
    output: [
      "not ok 1 - typed component failure",
      "  error: AssertionError: failed",
      "      at render (/workspace/repo/lib/view.tsx:19:7)",
      "      at load (/workspace/repo/api/adapter.ts:31:4)"
    ].join("\n"),
    failureClass: "assertion", total: 1, failed: 1, root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.ok(result.frames.some(frame => frame.path === "lib/view.tsx" && frame.line === 19));
  assert.ok(result.frames.some(frame => frame.path === "api/adapter.ts" && frame.line === 31));
});


test("failure evidence captures TypeScript parser diagnostics and MTS/CTS stack frames", () => {
  const result = buildRootCauseFailureEvidence({
    output: [
      "src/components/App.tsx:1:14 Type expected.",
      "not ok 1 - TypeScript syntax check",
      "  error: syntax validation failed",
      "    at parse (src/runtime.mts:12:5)",
      "    at load (engine/runtime.cts:8:2)"
    ].join("\\n"),
    failureClass: "syntax", total: 1, failed: 1, root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.ok(result.frames.some(frame => frame.path === "src/components/App.tsx" && frame.line === 1));
  assert.ok(result.frames.some(frame => frame.path === "src/runtime.mts" && frame.line === 12));
  assert.ok(result.frames.some(frame => frame.path === "engine/runtime.cts" && frame.line === 8));
});

test("failure evidence stores a stable signature and normalized repository stack frames", () => {
  const result = evidence();
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.match(result.signatureSha256, /^[a-f0-9]{64}$/);
  assert.ok(result.frames.some(frame => frame.path === candidatePath && frame.line === 42));
  assert.ok(result.frames.some(frame => frame.path === "scripts/runtime.test.mjs" && frame.line === 18));
});


test("failure evidence rejects logs with more relevant lines than the bounded excerpt can preserve", () => {
  const output = Array.from({ length: 81 }, (_, index) =>
    "AssertionError: failure signal " + index).join("\n");
  assert.equal(buildRootCauseFailureEvidence({
    output, failureClass: "assertion", total: 1, failed: 1, root
  }), null);
});

test("failure evidence rejects stack traces whose frame count exceeds the evidence bound", () => {
  const output = [
    "not ok 1 - excessive stack",
    "  error: AssertionError: failed",
    ...Array.from({ length: 81 }, (_, index) =>
      "    at run (/workspace/repo/scripts/runtime.mjs:" + (index + 1) + ":1)")
  ].join("\n");
  assert.equal(buildRootCauseFailureEvidence({
    output, failureClass: "assertion", total: 1, failed: 1, root
  }), null);
});

test("retains infrastructure failure signatures even when no source stack frame exists", () => {
  const result = buildRootCauseFailureEvidence({
    output: "Error: ECONNRESET while contacting private registry",
    failureClass: "environment_network",
    total: 1,
    failed: 1,
    root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.equal(result.failureClass, "environment_network");
  assert.deepEqual(result.frames, []);
  assert.match(result.signatureSha256, /^[a-f0-9]{64}$/);
});


test("failure evidence recognizes allowlisted root-level Worker stack frames", () => {
  const result = buildRootCauseFailureEvidence({
    output: [
      "not ok 1 - root Worker failure",
      "  error: AssertionError: failed",
      "      at run (worker.js:120:8)",
      "      at sample (instrument-sampler.js:33:4)"
    ].join("\n"),
    failureClass: "assertion", total: 1, failed: 1, root
  });
  assert.equal(validateRootCauseFailureEvidence(result), true);
  assert.ok(result.frames.some(frame => frame.path === "worker.js" && frame.line === 120));
  assert.ok(result.frames.some(frame => frame.path === "instrument-sampler.js" && frame.line === 33));
});


test("causal signatures preserve all co-occurring failure classes across replay", () => {
  const baseline = evidence({ failureClasses: ["assertion", "environment_network", "environment_http_gateway"] });
  const replay = evidence({ failureClasses: ["assertion", "environment_network"] });
  assert.equal(validateRootCauseFailureEvidence(baseline), true);
  assert.deepEqual(baseline.failureClasses, ["assertion", "environment_network", "environment_http_gateway"]);
  assert.notEqual(baseline.signatureSha256, replay.signatureSha256);
  assert.equal(evaluateRootCauseCausality({
    baseline, replay, candidatePath, evidenceLines: [42]
  }).reason, "failure_signature_changed");
});

test("failure evidence rejects malformed or reordered co-occurring failure classes", () => {
  assert.equal(evidence({ failureClasses: ["environment_network", "assertion"] }), null);
  assert.equal(evidence({ failureClasses: ["assertion", "assertion"] }), null);
  assert.equal(evidence({ failureClasses: [] }), null);
  assert.equal(evidence({ failureClasses: Array.from({ length: 33 }, () => "assertion") }), null);
});

test("causal verification requires the same reproduced failure signature and candidate frame", () => {
  const baseline = evidence();
  const replay = evidence();
  const result = evaluateRootCauseCausality({
    baseline, replay, candidatePath, evidenceLines: [41, 42, 43]
  });
  assert.equal(result.status, "causal_link_supported");
  assert.equal(result.semanticDefectConfirmed, false);
  assert.equal(result.patchAuthorized, false);
});

test("candidate must be the exception origin, not merely a later caller frame", () => {
  const baseline = evidence();
  const callPathOnly = evidence({
    output: [
      "not ok 1 - runtime operation",
      "  error: AssertionError [ERR_ASSERTION]: expected true",
      "      at TestContext.<anonymous> (/workspace/repo/scripts/runtime.test.mjs:18:5)",
      "      at run (/workspace/repo/scripts/runtime.mjs:42:9)"
    ].join("\n")
  });
  assert.equal(evaluateRootCauseCausality({
    baseline, replay: callPathOnly, candidatePath, evidenceLines: [42]
  }).reason, "candidate_not_reproduced_exception_origin");
});

test("causal verification remains inconclusive when the replay signature changes", () => {
  const baseline = evidence();
  const replay = evidence({ output: output.replace("expected true", "expected false") });
  assert.deepEqual(evaluateRootCauseCausality({
    baseline, replay, candidatePath, evidenceLines: [42]
  }), { status: "inconclusive", reason: "failure_signature_changed" });
});

test("causal verification remains inconclusive when candidate is absent from either failure trace", () => {
  const baseline = evidence();
  const replay = evidence({ output: output.replace("/scripts/runtime.mjs:42:9", "/scripts/other.mjs:42:9") });
  assert.equal(evaluateRootCauseCausality({
    baseline, replay, candidatePath, evidenceLines: [42]
  }).reason, "candidate_not_in_reproduced_failure_trace");
  const noInitialFrame = evidence({ output: output.replace("/scripts/runtime.mjs:42:9", "/scripts/other.mjs:42:9") });
  assert.equal(evaluateRootCauseCausality({
    baseline: noInitialFrame, replay: baseline, candidatePath, evidenceLines: [42]
  }).reason, "candidate_not_in_initial_failure_trace");
});

test("causal verification rejects stale evidence line ranges and malformed baseline records", () => {
  const baseline = evidence();
  assert.equal(evaluateRootCauseCausality({
    baseline, replay: baseline, candidatePath, evidenceLines: [80]
  }).reason, "candidate_not_in_initial_failure_trace");
  assert.equal(validateRootCauseFailureEvidence({ ...baseline, signatureSha256: "bad" }), false);
  assert.equal(evidence({ output: "no failure markers", failureClass: "assertion" }), null);
});


test("root-cause intake validates and fingerprints all co-occurring failure classes", async () => {
  const content = [
    'import test from "node:test";',
    'test("gateway failure", () => {});'
  ].join("\n");
  const contentSha256 = createHash("sha256").update(content, "utf8").digest("hex");
  const body = {
    baseSha: "a".repeat(40),
    requestId: "b".repeat(64),
    failureCode: "repository_tests_failed",
    testTargetPath: "scripts/example.test.mjs",
    testSourceSha256: "c".repeat(64),
    failureClass: "environment_network",
    failureClasses: ["environment_network", "environment_http_gateway", "assertion"],
    testSummary: { total: 1, passed: 0, failed: 1 },
    failureOutput: "ECONNRESET; HTTP 503; AssertionError",
    files: [{
      path: "scripts/example.test.mjs",
      sourceSha256: "c".repeat(64),
      content,
      contentSha256,
      truncated: false
    }]
  };
  const key = await createGithubNativeRootCauseCacheKey(body);
  assert.match(key, /^[a-f0-9]{64}$/);
  const changed = await createGithubNativeRootCauseCacheKey({
    ...body, failureClasses: ["environment_network", "assertion"]
  });
  assert.match(changed, /^[a-f0-9]{64}$/);
  assert.notEqual(changed, key);
});


function rootCauseAnalysisBody() {
  const testContent = 'import test from "node:test";\ntest("reproduced failure", () => {});\n';
  const sourceContent = "export function run() { return false; }\n";
  const digest = value => createHash("sha256").update(value, "utf8").digest("hex");
  return {
    baseSha: "a".repeat(40),
    requestId: "b".repeat(64),
    failureCode: "repository_tests_failed",
    testTargetPath: "scripts/example.test.mjs",
    testSourceSha256: digest(testContent),
    failureClass: "assertion",
    failureClasses: ["assertion"],
    testSummary: { total: 1, passed: 0, failed: 1 },
    failureOutput: "not ok 1 - reproduced failure\nAssertionError: expected true",
    files: [
      {
        path: "scripts/example.test.mjs",
        sourceSha256: digest(testContent),
        content: testContent,
        contentSha256: digest(testContent),
        truncated: false
      },
      {
        path: "scripts/runtime.mjs",
        sourceSha256: digest(sourceContent),
        content: sourceContent,
        contentSha256: digest(sourceContent),
        truncated: false
      }
    ]
  };
}

test("root-cause evidence intake accepts a broad bounded source graph beyond the former 12-file ceiling", async () => {
  const body = rootCauseAnalysisBody();
  const content = "export const evidence = " + JSON.stringify("x".repeat(900)) + ";";
  const digest = value => createHash("sha256").update(value, "utf8").digest("hex");
  for (let index = 0; index < 18; index += 1) {
    const path = "scripts/diagnosis-evidence-" + index + ".mjs";
    body.files.push({ path, sourceSha256: digest(content), content, contentSha256: digest(content), truncated: false });
  }
  const key = await createGithubNativeRootCauseCacheKey(body);
  assert.match(key, /^[a-f0-9]{64}$/);
});

test("root-cause analysis rejects source_defect without a same-SHA candidate target", async () => {
  const result = await analyzeGithubNativeRootCause({
    body: rootCauseAnalysisBody(),
    runAI: async () => ({ ok: true, text: JSON.stringify({
      schemaVersion: 1,
      classification: "source_defect",
      confidence: 0.98,
      summary: "The evidence indicates a source defect without a cited source target.",
      causalChain: ["The reproduced assertion failure was observed."],
      candidateTargets: [],
      missingEvidence: [],
      repairDisposition: "no_repair"
    }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "root_cause_analysis_evidence_validation_failed");
});

test("high-confidence source_defect requires cited same-SHA source evidence and separate verification", async () => {
  const body = rootCauseAnalysisBody();
  const source = body.files.find(file => file.path === "scripts/runtime.mjs");
  const result = await analyzeGithubNativeRootCause({
    body,
    runAI: async () => ({ ok: true, text: JSON.stringify({
      schemaVersion: 1,
      classification: "source_defect",
      confidence: 0.91,
      summary: "The cited source line is the reproduced failure origin.",
      causalChain: ["The test reaches the cited source operation."],
      candidateTargets: [{
        path: source.path,
        sourceSha256: source.sourceSha256,
        rationale: "The source line performs the failing operation.",
        evidenceLines: [1]
      }],
      missingEvidence: [],
      repairDisposition: "separate_source_verification_required"
    }) })
  });
  assert.equal(result.ok, true);
  assert.equal(result.patchAuthorized, false);
  assert.equal(result.sourceVerificationRequired, true);
});

test("root-cause analysis accepts 40 same-SHA source candidate targets", async () => {
  const body = rootCauseAnalysisBody();
  const digest = value => createHash("sha256").update(value, "utf8").digest("hex");
  for (let index = 0; index < 39; index += 1) {
    const path = "scripts/diagnosis-candidate-" + index + ".mjs";
        const content = "export const candidate" + index + " = " + JSON.stringify("x".repeat(2700)) + ";\n";
    body.files.push({
      path, sourceSha256: digest(content), content,
      contentSha256: digest(content), truncated: false
    });
  }
  const candidateTargets = body.files
    .filter(file => file.path !== body.testTargetPath)
    .map(file => ({
      path: file.path, sourceSha256: file.sourceSha256,
      rationale: "The supplied source is in the reproduced dependency graph.",
      evidenceLines: [1]
    }));
  assert.equal(candidateTargets.length, 40);
  assert.equal(body.files.length, 41);
  // Keep room for a full bounded dependency closure in addition to the test
  // source and all 40 candidate files.
  for (let index = 0; index < 40; index += 1) {
    const path = "scripts/dependency-" + index + ".mjs";
    const content = "export const dependency" + index + " = " + JSON.stringify("d".repeat(1500)) + ";\\n";
    body.files.push({
      path, sourceSha256: digest(content), content,
      contentSha256: digest(content), truncated: false
    });
  }
  assert.equal(body.files.length, 81);
  const result = await analyzeGithubNativeRootCause({
    body,
    runAI: async () => ({ ok: true, text: JSON.stringify({
      schemaVersion: 1,
      classification: "source_defect",
      confidence: 0.91,
      summary: "The supplied same-SHA candidates contain the reproduced source defect.",
      causalChain: ["The reproduced test reaches the supplied source dependency graph."],
      candidateTargets,
      missingEvidence: [],
      repairDisposition: "separate_source_verification_required"
    }) })
  });
  assert.equal(result.ok, true);
  assert.equal(result.analysis.candidateTargets.length, 40);
  assert.equal(result.patchAuthorized, false);
});

test("failure classifier covers expanded infrastructure, toolchain, configuration, data, and test-discovery causes", () => {
  const cases = [
    ["HTTP 401 unauthorized: credentials rejected", "environment_authentication"],
    ["HTTP 500 internal server error", "environment_service"],
    ["ENOSPC: no space left on device", "environment_storage"],
    ["SQLITE_BUSY: database is locked", "environment_database"],
    ["npm ERR! ECONNRESET while fetching package", "environment_dependency_registry"],
    ["clock skew: certificate is not yet valid", "environment_clock"],
    ["node-gyp failed: compiler not found", "build_toolchain"],
    ["invalid config: missing required environment variable", "configuration"],
    ["SQLITE_ERROR: no such table", "database"],
    ["deadlock detected during write", "concurrency_conflict"],
    ["schema validation failed: unexpected field", "validation_failure"],
    ["pytest: collected 0 items", "test_discovery"],
    ["vitest not found in workspace", "test_framework"]
  ];
  for (const [signal, expected] of cases) {
    const classes = classifyIsolatedTestFailureClasses({ stderrTail: signal });
    assert.ok(classes.includes(expected), signal + " should classify as " + expected);
  }
});

test("root-cause intake accepts supported Python test layouts including ai-singer/tests", () => {
  for (const path of [
    "scripts/test_quality_check.py",
    "ai-singer/test_server.py",
    "ai-singer/tests/test_server.py",
    "engine/test_server.py",
    "scripts/intelligence-agent.test.mjs"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), true, path);
  for (const path of [
    "ai-singer/tests/not_a_test.py",
    "ai-singer/tests/test_nested/helper.py",
    "../ai-singer/tests/test_escape.py",
    "unknown/test_server.py"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), false, path);
});


test("failure classifier scans the full bounded excerpt and recognizes expanded platform causes", () => {
  const cases = [
    ["TLS handshake failed: CERT_HAS_EXPIRED", "environment_tls"],
    ["proxy connection failed: tunnel connection failed", "environment_proxy"],
    ["HTTP 429: daily quota exceeded", "environment_rate_limit"],
    ["daily quota exceeded for provider", "environment_quota"],
    ["EINTEGRITY: integrity checksum failed", "dependency_integrity"],
    ["HTTP 422 response schema mismatch", "api_contract"],
    ["ENOENT: no such file or directory", "filesystem"],
    ["foreign key constraint failed", "data_integrity"],
    ["migration version conflict", "migration"],
    ["could not serialize access due to concurrent update", "serialization"],
    ["race condition during concurrent modification", "race_condition"],
    ["stale cache entry detected", "cache_consistency"],
    ["worker runtime uncaught exception", "worker_runtime"],
    ["operation not supported on this platform", "platform_compatibility"],
    ["process exited unexpectedly with SIGSEGV", "process_crash"],
    ["stage=recover_expired_max_attempts code=d1_internal_error operation=task_claim", "d1_internal_error"],
    ["no such function: json_each", "d1_json1_unsupported"],
    ["D1 daily read quota exceeded", "d1_quota_exceeded"],
    ["D1 binding missing: env.DB", "d1_binding_missing"],
    ["D1 query timed out", "d1_query_timeout"],
    ["D1 schema mismatch: no such table", "d1_schema_mismatch"],
    ["D1 database is locked during transaction", "d1_transaction_conflict"]
  ];
  for (const [signal, expected] of cases) {
    const classes = classifyIsolatedTestFailureClasses({ stderrTail: signal });
    assert.ok(classes.includes(expected), signal + " should classify as " + expected);
  }
  const longExcerpt = "TLS handshake failed: CERT_HAS_EXPIRED\n" + "diagnostic context ".repeat(260) + "\nAssertionError: trailing test assertion";
  const longClasses = classifyIsolatedTestFailureClasses({ stderrTail: longExcerpt });
  assert.ok(longClasses.includes("environment_tls"), "early TLS evidence must survive long excerpts");
  assert.ok(longClasses.includes("assertion"), "later assertion evidence must also be retained");
  assert.ok(longClasses.indexOf("environment_tls") < longClasses.indexOf("assertion"));
});


test("root-cause intake accepts every newly expanded diagnostic class", async () => {
  const classes = [
    "environment_tls", "environment_proxy", "environment_quota", "dependency_integrity",
    "migration", "data_integrity", "serialization", "race_condition", "cache_consistency",
    "api_contract", "worker_runtime", "platform_compatibility", "filesystem", "process_crash",
    "d1_internal_error", "d1_json1_unsupported", "d1_schema_mismatch", "d1_quota_exceeded",
    "d1_binding_missing", "d1_query_timeout", "d1_transaction_conflict"
  ];
  for (const failureClass of classes) {
    const body = rootCauseAnalysisBody();
    body.failureClass = failureClass;
    body.failureClasses = [failureClass];
    const key = await createGithubNativeRootCauseCacheKey(body);
    assert.match(key, /^[a-f0-9]{64}$/, failureClass + " should pass the root-cause intake taxonomy");
  }
});


test("causal verification accepts the full 20-line source evidence window", () => {
  const baseline = evidence();
  const replay = evidence();
  const evidenceLines = Array.from({ length: 20 }, (_, index) => index + 23);
  const result = evaluateRootCauseCausality({
    baseline, replay, candidatePath, evidenceLines
  });
  assert.equal(result.status, "causal_link_supported");
});
