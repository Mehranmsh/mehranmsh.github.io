import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";

const SHA256 = /^[a-f0-9]{64}$/;
const STACK_FRAME_LINE = /^\s*(?:at .+\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py):\d+:\d+|File ".*", line \d+)/i;
const FAILURE_CLASS = /^[a-z][a-z0-9_]{0,63}$/;
const SOURCE_EXTENSION = /\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py)$/i;
const RELEVANT_LINE = /(?:^\s*not ok \d+\b|AssertionError|ERR_ASSERTION|\bexpected\b|Unterminated|Invalid character|Unexpected token|SyntaxError|ReferenceError|TypeError|ModuleNotFoundError|ImportError|Traceback|^\s*File ".*", line \d+|^\s*(?:E|F)\s|^FAILED \(|^ERROR:|^FAIL:|Expected:|Actual:|expected:|actual:|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|fetch failed|network error|socket hang up|TLS handshake|CERT_HAS_EXPIRED|certificate verify failed|proxy connection|proxy authentication|HTTP\s?(?:4\d\d|5\d\d)|rate.?limit|quota exceeded|too many requests|internal server error|upstream error|service unavailable|resource temporarily unavailable|data integrity|checksum mismatch|schema validation|invalid payload|contract violation|validation failed|unexpected field|jest.*not found|vitest.*not found|pytest.*not found|test runner.*not installed|unknown option.*(?:jest|vitest|pytest)|EACCES|EPERM|permission denied|operation not permitted|ENOMEM|out of memory|no space left on device|docker daemon|container runtime|unauthorized|authentication failed|invalid credentials|token expired|d1_internal_error|d1_json1_unsupported|d1_schema_mismatch|d1_quota_exceeded|d1_binding_missing|d1_query_timeout|d1_transaction_conflict|recover_expired_max_attempts|task_claim|json_each|SQLITE_(?:BUSY|LOCKED|ERROR)|database is locked|connection pool exhausted|too many connections|deadlock detected|ENOSPC|disk quota exceeded|read-only file system|I\/O error|registry .* unavailable|package registry|integrity checksum failed|EINTEGRITY|migration failed|foreign key constraint failed|serialization failure|race condition|stale cache|worker runtime|segmentation fault|ENOENT|ENOTDIR|unsupported engine|node-gyp.*failed|compiler .* not found|linker command failed|invalid config|configuration error|missing required environment variable|no tests found|no tests to run|collected 0 items|clock skew|certificate is not yet valid|SIGSEGV|SIGABRT|process exited unexpectedly|fatal process error|not supported on this platform|platform-specific|operation not supported|unsupported operating system|architecture mismatch|cache inconsistency|cache coherence|concurrent modification|timing-dependent|flaky due to timing|worker threw exception|script startup exceeded|workerd.*(?:crash|error)|uncaught exception in worker|migration version conflict|schema migration|cannot migrate|duplicate key value violates unique constraint|corrupt(?:ed)? data|invalid serialized data|unexpected response shape|API contract|unsupported API version|^\s*at .+\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py):\d+)/i;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeRepoPath(value, root) {
  let path = String(value || "").replace(/^file:\/\//, "").replaceAll("\\", "/");
  const absoluteRoot = resolve(root).replaceAll("\\", "/").replace(/\/$/, "");
  if (path.startsWith(absoluteRoot + "/")) path = path.slice(absoluteRoot.length + 1);
  else if (path.startsWith("/") || /^[A-Za-z]:\//.test(path)) return null;
  path = path.replace(/^\.\//, "");
  if (!path || path.split("/").some(part => !part || part === "." || part === "..") ||
      !SOURCE_EXTENSION.test(path)) return null;
  return path;
}

function extractFrames(output, root) {
  const found = new Map();
  const patterns = [
    /(?:\(|\s)((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^()\s]+?\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py)):(\d+):(\d+)\)?/g,
    /(?:^|\(|\s)((?:(?:scripts|src|tests|api|lib|server|services|functions|routes|utils|hooks|store|state|config|styles|themes|data|locales|i18n|workers|pages|components|modules|social|nexus|ai|music-studio|studio|assets|public|ai-singer|engine)\/[A-Za-z0-9_./-]+?\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|py)|(?:worker|instrument-sampler)\.js)):(\d+):(\d+)\)?/g
  ];
  for (const pattern of patterns) {
    for (const match of output.matchAll(pattern)) {
      const path = safeRepoPath(match[1], root);
      const line = Number(match[2]);
      const column = Number(match[3]);
      if (!path || !Number.isSafeInteger(line) || line < 1 ||
          !Number.isSafeInteger(column) || column < 1) continue;
      found.set(path + ":" + line + ":" + column, { path, line, column });
    }
  }
  const python = /File "([^"]+)", line (\d+)/g;
  for (const match of output.matchAll(python)) {
    const path = safeRepoPath(match[1], root);
    const line = Number(match[2]);
    if (!path || !Number.isSafeInteger(line) || line < 1) continue;
    found.set(path + ":" + line + ":0", { path, line, column: 0 });
  }
  const frames = [...found.values()];
  return frames.length > 80 ? null : frames;
}


/**
 * Collect a bounded, cycle-safe dependency graph. Any dropped node or resolver
 * failure marks the graph incomplete so callers cannot present partial evidence
 * as a complete root-cause analysis.
 */
export function collectBoundedDependencyPaths({
  seedPaths, resolveDependencies, maxPaths = 40, maxPending = 160
} = {}) {
  if (!Array.isArray(seedPaths) || seedPaths.length < 1 ||
      !seedPaths.every(path => typeof path === "string" && path.length > 0) ||
      typeof resolveDependencies !== "function" ||
      !Number.isSafeInteger(maxPaths) || maxPaths < 0 || maxPaths > 200 ||
      !Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 200) {
    return { paths: [], complete: false, reason: "invalid_dependency_graph_input" };
  }
  const visited = new Set(seedPaths);
  const queued = new Set();
  const pending = [];
  const paths = [];
  let overflow = false;
  let resolutionFailed = false;
  const enqueue = children => {
    if (!Array.isArray(children)) {
      resolutionFailed = true;
      return;
    }
    for (const child of children) {
      if (typeof child !== "string" || child.length < 1) {
        resolutionFailed = true;
        continue;
      }
      if (visited.has(child) || queued.has(child)) continue;
      if (pending.length >= maxPending) {
        overflow = true;
        continue;
      }
      pending.push(child);
      queued.add(child);
    }
  };
  for (const seed of seedPaths) {
    try { enqueue(resolveDependencies(seed)); }
    catch { resolutionFailed = true; }
  }
  while (pending.length && paths.length < maxPaths) {
    const next = pending.shift();
    queued.delete(next);
    if (visited.has(next)) continue;
    visited.add(next);
    paths.push(next);
    try { enqueue(resolveDependencies(next)); }
    catch { resolutionFailed = true; }
  }
  if (pending.length) overflow = true;
  return {
    paths,
    complete: !overflow && !resolutionFailed,
    ...(overflow ? { reason: "dependency_graph_limit_reached" } : {}),
    ...(resolutionFailed ? { resolverFailed: true } : {})
  };
}

export function buildRootCauseFailureEvidence({
  output, failureClass, failureClasses, total, failed, root = process.cwd()
} = {}) {
  const normalizedFailureClasses = failureClasses === undefined ? [failureClass] : failureClasses;
  if (typeof output !== "string" || output.length < 1 || output.length > 65536 ||
      typeof failureClass !== "string" || !FAILURE_CLASS.test(failureClass) ||
      !Array.isArray(normalizedFailureClasses) || normalizedFailureClasses.length < 1 ||
      normalizedFailureClasses.length > 32 || normalizedFailureClasses[0] !== failureClass ||
      new Set(normalizedFailureClasses).size !== normalizedFailureClasses.length ||
      !normalizedFailureClasses.every(item => typeof item === "string" && FAILURE_CLASS.test(item)) ||
      !Number.isSafeInteger(total) || total < 1 ||
      !Number.isSafeInteger(failed) || failed < 1 || failed > total) return null;
  const absoluteRoot = resolve(root).replaceAll("\\", "/");
  const normalized = output
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replaceAll("\\", "/")
    .replaceAll(absoluteRoot, "<repo>")
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => RELEVANT_LINE.test(line))
    .map(line => line.slice(0, 500));
  if (!normalized.length || normalized.length > 80) return null;
  const frames = extractFrames(output, root);
  if (!frames) return null;
  const signatureLines = normalized.filter(line => !STACK_FRAME_LINE.test(line));
  if (!signatureLines.length) return null;
  const signature = JSON.stringify({ failureClass, failureClasses: normalizedFailureClasses, total, failed, lines: signatureLines });
  return {
    schemaVersion: 2,
    failureClass,
    failureClasses: normalizedFailureClasses,
    total,
    failed,
    signatureSha256: sha256(signature),
    frames
  };
}

export function validateRootCauseFailureEvidence(value) {
  const keys = Object.keys(value || {}).sort().join(",");
  const legacyShape = value?.schemaVersion === 1 &&
    keys === "failed,failureClass,frames,schemaVersion,signatureSha256,total";
  const currentShape = value?.schemaVersion === 2 &&
    keys === "failed,failureClass,failureClasses,frames,schemaVersion,signatureSha256,total";
  const failureClasses = value?.failureClasses || [value?.failureClass];
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    (legacyShape || currentShape) &&
    typeof value.failureClass === "string" && FAILURE_CLASS.test(value.failureClass) &&
    Array.isArray(failureClasses) && failureClasses.length >= 1 && failureClasses.length <= 32 &&
    failureClasses[0] === value.failureClass && new Set(failureClasses).size === failureClasses.length &&
    failureClasses.every(item => typeof item === "string" && FAILURE_CLASS.test(item)) &&
    Number.isSafeInteger(value.total) && value.total > 0 &&
    Number.isSafeInteger(value.failed) && value.failed > 0 && value.failed <= value.total &&
    SHA256.test(String(value.signatureSha256 || "")) &&
    Array.isArray(value.frames) && value.frames.length <= 80 &&
    value.frames.every(frame => frame && typeof frame === "object" && !Array.isArray(frame) &&
      Object.keys(frame).sort().join(",") === "column,line,path" &&
      typeof frame.path === "string" && SOURCE_EXTENSION.test(frame.path) &&
      !frame.path.startsWith("/") && !frame.path.split("/").some(part => !part || part === "." || part === "..") &&
      Number.isSafeInteger(frame.line) && frame.line > 0 &&
      Number.isSafeInteger(frame.column) && frame.column >= 0));
}

export function evaluateRootCauseCausality({
  baseline, replay, candidatePath, evidenceLines, lineTolerance = 3
} = {}) {
  if (!validateRootCauseFailureEvidence(baseline) ||
      !validateRootCauseFailureEvidence(replay) ||
      typeof candidatePath !== "string" || !SOURCE_EXTENSION.test(candidatePath) ||
      !Array.isArray(evidenceLines) || evidenceLines.length < 1 || evidenceLines.length > 20 ||
      !evidenceLines.every(line => Number.isSafeInteger(line) && line > 0) ||
      !Number.isSafeInteger(lineTolerance) || lineTolerance < 0 || lineTolerance > 10) {
    return { status: "inconclusive", reason: "invalid_causal_evidence" };
  }
  if (baseline.failureClass !== replay.failureClass ||
      JSON.stringify(baseline.failureClasses || [baseline.failureClass]) !== JSON.stringify(replay.failureClasses || [replay.failureClass]) ||
      baseline.total !== replay.total || baseline.failed !== replay.failed ||
      baseline.signatureSha256 !== replay.signatureSha256) {
    return { status: "inconclusive", reason: "failure_signature_changed" };
  }
  const matchesCandidate = frame => frame.path === candidatePath &&
    evidenceLines.some(line => Math.abs(frame.line - line) <= lineTolerance);
  const originFrame = evidence => candidatePath.endsWith(".py")
    ? [...evidence.frames].reverse().find(frame => frame.path.endsWith(".py")) || null
    : evidence.frames[0] || null;
  const baselineOrigin = originFrame(baseline);
  const replayOrigin = originFrame(replay);
  if (!baselineOrigin || !matchesCandidate(baselineOrigin)) {
    return {
      status: "inconclusive",
      reason: baseline.frames.some(matchesCandidate)
        ? "candidate_not_initial_exception_origin"
        : "candidate_not_in_initial_failure_trace"
    };
  }
  if (!replayOrigin || !matchesCandidate(replayOrigin)) {
    return {
      status: "inconclusive",
      reason: replay.frames.some(matchesCandidate)
        ? "candidate_not_reproduced_exception_origin"
        : "candidate_not_in_reproduced_failure_trace"
    };
  }
  return {
    status: "causal_link_supported",
    reason: "same_failure_signature_reproduced_with_candidate_at_exception_origin",
    signatureSha256: baseline.signatureSha256,
    baselineCandidateFrames: [baselineOrigin],
    replayCandidateFrames: [replayOrigin],
    semanticDefectConfirmed: false,
    patchAuthorized: false
  };
}
