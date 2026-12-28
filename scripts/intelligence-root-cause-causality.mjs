import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";

const SHA256 = /^[a-f0-9]{64}$/;
const STACK_FRAME_LINE = /^\s*(?:at .+\.(?:mjs|js|cjs|py):\d+:\d+|File ".*", line \d+)/i;
const FAILURE_CLASS = /^[a-z][a-z0-9_]{0,63}$/;
const SOURCE_EXTENSION = /\.(?:mjs|js|cjs|py)$/i;
const RELEVANT_LINE = /(?:^\s*not ok \d+\b|AssertionError|ERR_ASSERTION|SyntaxError|ReferenceError|TypeError|ModuleNotFoundError|ImportError|Traceback|^\s*File ".*", line \d+|^\s*(?:E|F)\s|^FAILED \(|^ERROR:|^FAIL:|Expected:|Actual:|expected:|actual:|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|fetch failed|network error|socket hang up|TLS handshake|HTTP\s?(?:429|502|503|504)|rate.?limit|too many requests|EACCES|EPERM|permission denied|operation not permitted|ENOMEM|out of memory|no space left on device|docker daemon|container runtime|^\s*at .+\.(?:mjs|js|cjs|py):\d+:\d+)/i;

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
    /(?:\(|\s)((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^()\s]+?\.(?:mjs|js|cjs|py)):(\d+):(\d+)\)?/g,
    /(?:\(|\s)((?:scripts|src|tests|pages|components|modules|social|nexus|ai|music-studio|studio|assets|public|ai-singer|engine)\/[A-Za-z0-9_./-]+?\.(?:mjs|js|cjs|py)):(\d+):(\d+)\)?/g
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
  return [...found.values()].slice(0, 40);
}

export function buildRootCauseFailureEvidence({
  output, failureClass, total, failed, root = process.cwd()
} = {}) {
  if (typeof output !== "string" || output.length < 1 || output.length > 65536 ||
      typeof failureClass !== "string" || !FAILURE_CLASS.test(failureClass) ||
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
    .map(line => line.slice(0, 500))
    .slice(0, 40);
  if (!normalized.length) return null;
  const frames = extractFrames(output, root);
  const signatureLines = normalized.filter(line => !STACK_FRAME_LINE.test(line));
  if (!signatureLines.length) return null;
  const signature = JSON.stringify({ failureClass, total, failed, lines: signatureLines });
  return {
    schemaVersion: 1,
    failureClass,
    total,
    failed,
    signatureSha256: sha256(signature),
    frames
  };
}

export function validateRootCauseFailureEvidence(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === "failed,failureClass,frames,schemaVersion,signatureSha256,total" &&
    value.schemaVersion === 1 &&
    typeof value.failureClass === "string" && FAILURE_CLASS.test(value.failureClass) &&
    Number.isSafeInteger(value.total) && value.total > 0 &&
    Number.isSafeInteger(value.failed) && value.failed > 0 && value.failed <= value.total &&
    SHA256.test(String(value.signatureSha256 || "")) &&
    Array.isArray(value.frames) && value.frames.length <= 40 &&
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
      !Array.isArray(evidenceLines) || evidenceLines.length < 1 || evidenceLines.length > 8 ||
      !evidenceLines.every(line => Number.isSafeInteger(line) && line > 0) ||
      !Number.isSafeInteger(lineTolerance) || lineTolerance < 0 || lineTolerance > 10) {
    return { status: "inconclusive", reason: "invalid_causal_evidence" };
  }
  if (baseline.failureClass !== replay.failureClass ||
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
