/**
 * D1-free GitHub task queue primitives.
 *
 * The checked-out intelligence-state worktree is the durable backing store.
 * A single workflow concurrency group serializes writers; atomic rename is
 * the claim boundary. No network, D1, AI, shell execution, or auto-merge.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAllowedInspectionPath, isSafeRelativeImportSpecifier, isSafePythonImportSpecifier } from "./intelligence-patch-policy.mjs";
import { validateRootCauseFailureEvidence } from "./intelligence-root-cause-causality.mjs";
import { isTestAuthoringFailureCode, isTestTargetFailureCode } from "./intelligence-test-failure-policy.mjs";

export const MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE = 40;
export const TASK_ROOT = "intelligence/github-native/tasks";
export const TASK_STATUSES = Object.freeze(["queued", "leased", "completed", "failed"]);
export const TASK_ACTIONS = Object.freeze([
  "repository_quality_check",
  "source_security_audit",
  "inspect_repository",
  "run_repository_tests",
  "diagnostic_finding_inspection",
  "verify_root_cause_candidate",
  "inspect_legacy_operational_risk"
]);
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const ROOT_CAUSE_SOURCE_EXTENSION = /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/i;

function dir(status) { return join(TASK_ROOT, status); }
function ensureSafeDirectory(path) {
  let current = "";
  for (const part of path.split(/[\\/]/).filter(Boolean)) {
    current = current ? join(current, part) : part;
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try { mkdirSync(current); }
      catch (mkdirError) {
        if (mkdirError?.code !== "EEXIST") throw mkdirError;
      }
      stat = lstatSync(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("unsafe_task_queue_directory");
    }
  }
}
function ensureDirs() {
  ensureSafeDirectory(TASK_ROOT);
  for (const status of TASK_STATUSES) ensureSafeDirectory(dir(status));
}
function readJson(path) { return JSON.parse(readFileSync(path, "utf8")); }
function canonicalTaskValue(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalTaskValue).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + canonicalTaskValue(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function sameGithubNativeTaskDefinition(left, right) {
  const fields = [
    "schema_version", "id", "idempotency_key", "title", "objective",
    "base_sha", "action_type", "payload", "requires_ai", "requires_d1",
    "created_at", "max_attempts"
  ];
  return Boolean(left && right) && fields.every(field =>
    canonicalTaskValue(left[field]) === canonicalTaskValue(right[field])
  );
}

function sameGithubNativeTaskIdempotencyDefinition(left, right) {
  const fields = [
    "schema_version", "idempotency_key", "title", "objective", "base_sha",
    "action_type", "payload", "requires_ai", "requires_d1", "max_attempts"
  ];
  return Boolean(left && right) && fields.every(field =>
    canonicalTaskValue(left[field]) === canonicalTaskValue(right[field])
  );
}

function writeAtomic(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  renameSync(temp, path);
}
function writeAtomicExclusive(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  try {
    // Hard-link publication is atomic and fails with EEXIST instead of
    // replacing a terminal record created by a competing worker.
    linkSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
function quarantineDir() { return join(TASK_ROOT, "quarantined"); }
function quarantineMalformedQueuedTaskRecords({ now = Date.now(), maxBytes = 1024 * 1024 } = {}) {
  const outcomes = [];
  const queuedDir = dir("queued");
  for (const name of readdirSync(queuedDir).sort()) {
    if (!name.endsWith(".json")) continue;
    const sourcePath = join(queuedDir, name);
    let stat;
    try { stat = lstatSync(sourcePath); }
    catch (error) {
      outcomes.push({ name, status: "source_unreadable", reason: String(error?.message || error).slice(0, 120) });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      outcomes.push({ name, status: "preserved", reason: "task_record_not_regular_file" });
      continue;
    }
    if (stat.size > maxBytes) {
      outcomes.push({ name, status: "preserved", reason: "task_record_exceeds_quarantine_size_limit" });
      continue;
    }
    const raw = readFileSync(sourcePath);
    try { JSON.parse(raw.toString("utf8")); continue; }
    catch (error) {
      if (!(error instanceof SyntaxError)) {
        outcomes.push({ name, status: "preserved", reason: "task_record_parse_error_unclassified" });
        continue;
      }
    }
    const leasePath = join(dir("leased"), name);
    try {
      lstatSync(leasePath);
      outcomes.push({ name, status: "preserved", reason: "matching_lease_path_exists" });
      continue;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        outcomes.push({ name, status: "preserved", reason: "matching_lease_path_unreadable" });
        continue;
      }
    }
    const sha256 = createHash("sha256").update(raw).digest("hex");
    const archivePath = join(quarantineDir(), name + "." + sha256 + ".json");
    const archive = {
      schema_version: 1, source_status: "queued", original_filename: name,
      sha256, reason: "malformed_json", quarantined_at: new Date(now).toISOString(),
      raw_content_base64: raw.toString("base64")
    };
    try {
      ensureSafeDirectory(quarantineDir());
      writeAtomicExclusive(archivePath, archive);
    } catch (error) {
      if (error?.code !== "EEXIST") {
        outcomes.push({ name, status: "quarantine_write_failed", reason: String(error?.message || error).slice(0, 120) });
        continue;
      }
      try {
        const archiveStat = lstatSync(archivePath);
        if (archiveStat.isSymbolicLink() || !archiveStat.isFile()) throw new Error("quarantine_destination_not_regular_file");
        const existing = readJson(archivePath);
        if (existing.sha256 !== sha256 || existing.raw_content_base64 !== archive.raw_content_base64 ||
            existing.original_filename !== name || existing.source_status !== "queued") {
          throw new Error("quarantine_destination_conflict");
        }
      } catch (verifyError) {
        outcomes.push({ name, status: "quarantine_conflict", reason: String(verifyError?.message || verifyError).slice(0, 120) });
        continue;
      }
    }
    try {
      unlinkSync(sourcePath);
      outcomes.push({ name, status: "quarantined", sha256 });
    } catch (error) {
      outcomes.push({ name, status: "archive_published_source_preserved", sha256,
        reason: String(error?.message || error).slice(0, 120) });
    }
  }
  return outcomes;
}

function auditQuarantinedTaskRecords() {
  const root = quarantineDir();
  let stat;
  try { stat = lstatSync(root); }
  catch (error) {
    if (error?.code === "ENOENT") return { count: 0, errors: [] };
    return { count: 0, errors: [{ status: "quarantined", name: "<directory>", reason: "quarantine_directory_unreadable" }] };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { count: 0, errors: [{ status: "quarantined", name: "<directory>", reason: "quarantine_directory_not_regular_directory" }] };
  }
  const errors = [];
  let count = 0;
  for (const name of readdirSync(root).sort()) {
    if (!name.endsWith(".json")) {
      errors.push({ status: "quarantined", name, reason: "unexpected_quarantine_directory_entry" });
      continue;
    }
    const path = join(root, name);
    try {
      const fileStat = lstatSync(path);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw new Error("quarantine_record_not_regular_file");
      if (fileStat.size > 2 * 1024 * 1024) throw new Error("quarantine_record_exceeds_audit_size_limit");
      const archive = readJson(path);
      const safeOriginalName = typeof archive.original_filename === "string" &&
        archive.original_filename.endsWith(".json") &&
        !archive.original_filename.includes("/") && !archive.original_filename.includes("\\");
      const digest = typeof archive.sha256 === "string" && /^[a-f0-9]{64}$/.test(archive.sha256);
      const expectedName = safeOriginalName && digest
        ? archive.original_filename + "." + archive.sha256 + ".json" : "";
      if (archive.schema_version !== 1 || archive.source_status !== "queued" ||
          archive.reason !== "malformed_json" || !safeOriginalName || !digest ||
          name !== expectedName || typeof archive.quarantined_at !== "string" ||
          !Number.isFinite(Date.parse(archive.quarantined_at)) ||
          typeof archive.raw_content_base64 !== "string" ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(archive.raw_content_base64)) {
        throw new Error("quarantine_archive_schema_invalid");
      }
      const raw = Buffer.from(archive.raw_content_base64, "base64");
      if (raw.toString("base64") !== archive.raw_content_base64 ||
          createHash("sha256").update(raw).digest("hex") !== archive.sha256) {
        throw new Error("quarantine_archive_digest_mismatch");
      }
      count += 1;
    } catch (error) {
      errors.push({ status: "quarantined", name, reason: String(error?.message || error).slice(0, 160) });
    }
  }
  return { count, errors };
}

function scanTaskFiles(status) {
  const paths = [];
  const errors = [];
  let names;
  try {
    const directoryStat = lstatSync(dir(status));
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new Error("task_status_directory_not_regular_directory");
    }
    names = readdirSync(dir(status)).sort();
  } catch (error) {
    return { paths, errors: [{
      status, name: "<directory>",
      reason: error?.code === "ENOENT" ? "task_status_directory_missing" :
        String(error?.message || error).slice(0, 160)
    }] };
  }
  for (const name of names) {
    if (!name.endsWith(".json")) {
      errors.push({ status, name, reason: "unexpected_task_directory_entry" });
      continue;
    }
    const path = join(dir(status), name);
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("task_record_not_regular_file");
      const record = readJson(path);
      // Keep parseable records visible to the claimant even when their
      // envelope or directory status is invalid. The claimant owns safe
      // retirement/recovery; hiding them here can strand terminal collisions.
      const validation = validateGithubNativeTask(record);
      if (!validation.valid) errors.push({ status, name, reason: validation.reason });
      if (record.status !== status) errors.push({ status, name, reason: "task_status_directory_mismatch" });
      paths.push(path);
    } catch (error) {
      errors.push({ status, name, reason: String(error?.message || error).slice(0, 160) });
    }
  }
  return { paths, errors };
}

function taskFiles(status) {
  return scanTaskFiles(status).paths;
}

/** Find one valid queued task of an exact action type on the immutable base SHA. */
export function findNextQueuedGithubNativeTask({ actionType, baseSha } = {}) {
  if (!TASK_ACTIONS.includes(actionType) || !SHA.test(String(baseSha || ""))) return null;
  ensureDirs();
  quarantineMalformedQueuedTaskRecords();
  recoverExpiredGithubNativeTaskLeases();
  for (const path of taskFiles("queued").slice().sort()) {
    let task;
    try { task = readJson(path); } catch { continue; }
    const fileTaskId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
    if (!ID.test(task?.id || "") || task.id !== fileTaskId || task.status !== "queued" ||
        task.base_sha !== baseSha || task.action_type !== actionType ||
        !validateGithubNativeTask(task).valid) continue;
    return { id: task.id, action_type: task.action_type, base_sha: task.base_sha };
  }
  return null;
}
function validatePayload(actionType, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "payload_must_be_object";
  const keys = Object.keys(payload);
  if (actionType === "inspect_repository") {
    if (keys.some(key => key !== "paths") || !Array.isArray(payload.paths) ||
        payload.paths.length < 1 || payload.paths.length > 6 ||
        new Set(payload.paths).size !== payload.paths.length ||
        !payload.paths.every(path => typeof path === "string" && isAllowedInspectionPath(path) && !path.split("/").includes(".."))) return "invalid_inspection_paths";
    return null;
  }
  if (actionType === "diagnostic_finding_inspection") {
    if (keys.length !== 2 || keys.some(key => !["paths", "diagnostic"].includes(key)) ||
        !Array.isArray(payload.paths) || payload.paths.length < 1 || payload.paths.length > 240 ||
        new Set(payload.paths).size !== payload.paths.length ||
        !payload.paths.every(path => typeof path === "string" && isAllowedInspectionPath(path) && !path.split("/").includes("..")) ||
        !payload.diagnostic || typeof payload.diagnostic !== "object" || Array.isArray(payload.diagnostic) ||
        Object.keys(payload.diagnostic).some(key => !["rootCauseKey", "findingCodes", "failureCodes", "severity", "digest", "targetPath", "targetPaths", "missingSpecifier", "testTargetPath", "sourceTargetPath", "referencedTargetPath", "referenceSource", "referenceKind", "referenceTag", "referenceAttribute", "referenceIndex", "inlineStyleIndex", "inlineScriptIndex", "inlineScriptSha256", "scriptModule", "controlIndex", "controlTag", "controlId", "controlSourceSha256", "sourceCandidatePaths", "sourceCandidatePathsTruncated"].includes(key)) ||
        !/^[a-z0-9_:-]{1,100}$/.test(payload.diagnostic.rootCauseKey || "") ||
        !Array.isArray(payload.diagnostic.findingCodes) || payload.diagnostic.findingCodes.length < 1 || payload.diagnostic.findingCodes.length > 5 ||
        !payload.diagnostic.findingCodes.every(code => /^[a-z0-9_:-]{1,100}$/.test(code)) ||
        (payload.diagnostic.failureCodes !== undefined && (!Array.isArray(payload.diagnostic.failureCodes) ||
          payload.diagnostic.failureCodes.length < 1 || payload.diagnostic.failureCodes.length > 5 ||
          !payload.diagnostic.failureCodes.every(code =>
            isTestTargetFailureCode(code)))) ||
        !["critical", "high", "medium", "low", "info"].includes(payload.diagnostic.severity) ||
        !/^[a-f0-9]{64}$/.test(payload.diagnostic.digest || "") ||
        (payload.diagnostic.sourceCandidatePaths !== undefined &&
          (!Array.isArray(payload.diagnostic.sourceCandidatePaths) ||
            payload.diagnostic.sourceCandidatePaths.length < 1 || payload.diagnostic.sourceCandidatePaths.length > 40 ||
            new Set(payload.diagnostic.sourceCandidatePaths).size !== payload.diagnostic.sourceCandidatePaths.length ||
            !payload.diagnostic.sourceCandidatePaths.every(path => typeof path === "string" && isAllowedInspectionPath(path) &&
              !path.split("/").some(part => !part || part === "." || part === "..") &&
              /\.(?:mjs|js|cjs|jsx|ts|tsx|py)$/i.test(path) &&
              !/\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/i.test(path) &&
              !/(?:^|\/)test_[A-Za-z0-9_]+\.py$/i.test(path)))) ||
        (payload.diagnostic.sourceCandidatePathsTruncated !== undefined &&
          (!Number.isSafeInteger(payload.diagnostic.sourceCandidatePathsTruncated) ||
            payload.diagnostic.sourceCandidatePathsTruncated < 1 ||
            payload.diagnostic.sourceCandidatePathsTruncated > 1000))) return "invalid_diagnostic_finding_payload";
    const htmlCssFindingCodes = new Set(["css_asset_target_missing", "html_media_target_missing", "html_script_target_missing", "embedded_html_script_syntax_invalid"]);
    const htmlControlFinding = payload.diagnostic.findingCodes.length === 1 && payload.diagnostic.findingCodes[0] === "html_control_accessible_name_missing";
    const htmlCssFinding = payload.diagnostic.findingCodes.length === 1 && htmlCssFindingCodes.has(payload.diagnostic.findingCodes[0]);
    const deterministicRuleCodes = new Set([
      "standalone_debugger_statement", "single_trailing_whitespace_line",
      "single_standalone_console_debug", "single_standalone_console_log",
      "single_standalone_console_info", "single_standalone_console_warn",
      "single_standalone_console_error"
    ]);
    const syntaxFinding = payload.diagnostic.findingCodes.length === 1 &&
      payload.diagnostic.findingCodes[0] === "critical_source_syntax_invalid";
    const jsonFinding = payload.diagnostic.findingCodes.length === 1 &&
      payload.diagnostic.findingCodes[0] === "repository_json_invalid";
    const importFindingCodes = new Set([
      "relative_import_target_missing", "python_relative_import_target_missing",
      "python_absolute_import_target_missing"
    ]);
    const importFinding = payload.diagnostic.findingCodes.length === 1 &&
      importFindingCodes.has(payload.diagnostic.findingCodes[0]);
    const deterministicFinding = payload.diagnostic.findingCodes.some(code => deterministicRuleCodes.has(code));
    const batchTargets = Array.isArray(payload.diagnostic.targetPaths)
      ? payload.diagnostic.targetPaths
      : (typeof payload.diagnostic.targetPath === "string" ? [payload.diagnostic.targetPath] : []);
    const genericBatchFinding = Array.isArray(payload.diagnostic.targetPaths) &&
      !syntaxFinding && !jsonFinding && !importFinding && !deterministicFinding &&
      !htmlControlFinding && !htmlCssFinding;
    if (!deterministicFinding && !genericBatchFinding && payload.paths.length > 6) {
      return "invalid_diagnostic_finding_payload";
    }
    if (genericBatchFinding && (
        batchTargets.length < 2 || batchTargets.length > MAX_GENERIC_DIAGNOSTIC_BATCH_SIZE ||
        payload.paths.length !== batchTargets.length ||
        [...payload.paths].sort().join("\n") !== [...batchTargets].sort().join("\n") ||
        payload.diagnostic.targetPath !== batchTargets[0] ||
        new Set(batchTargets).size !== batchTargets.length ||
        !batchTargets.every(path => typeof path === "string" && isAllowedInspectionPath(path) && payload.paths.includes(path)))) {
      return "invalid_generic_diagnostic_batch_targets";
    }
    if ((syntaxFinding || jsonFinding || importFinding || deterministicFinding) && (
        batchTargets.length < 1 || batchTargets.length > (deterministicFinding ? 240 : 1) ||
        new Set(batchTargets).size !== batchTargets.length ||
        !batchTargets.every(path => typeof path === "string" && isAllowedInspectionPath(path) && payload.paths.includes(path)) ||
        payload.paths.length !== batchTargets.length ||
        [...payload.paths].sort().join("\n") !== [...batchTargets].sort().join("\n") ||
        payload.diagnostic.findingCodes.length !== 1)) return "invalid_exact_diagnostic_target_path";
    if (syntaxFinding && (batchTargets.length !== 1 || !/\.(?:mjs|js|cjs|py)$/i.test(batchTargets[0]))) return "invalid_syntax_target_path";
    if (jsonFinding && (batchTargets.length !== 1 || !/\.jsonc?$/i.test(batchTargets[0]))) return "invalid_json_target_path";
    if (importFinding) {
      const code = payload.diagnostic.findingCodes[0];
      const pythonImport = code.startsWith("python_");
      const validSpecifier = pythonImport
        ? isSafePythonImportSpecifier(payload.diagnostic.missingSpecifier, code === "python_relative_import_target_missing")
        : isSafeRelativeImportSpecifier(payload.diagnostic.missingSpecifier);
      const validExtension = pythonImport
        ? /\.py$/i.test(batchTargets[0])
        : /\.(?:mjs|js|cjs)$/i.test(batchTargets[0]);
      if (batchTargets.length !== 1 || !validExtension || !validSpecifier ||
          typeof payload.diagnostic.targetPath !== "string" ||
          payload.diagnostic.targetPath !== batchTargets[0] ||
          payload.paths.length !== 1 || payload.paths[0] !== batchTargets[0]) {
        return "invalid_exact_import_target_evidence";
      }
    }
    if (deterministicFinding && payload.diagnostic.severity !== "medium") return "invalid_deterministic_finding_severity";
    const genericFinding = payload.diagnostic.findingCodes.length === 1 &&
      typeof payload.diagnostic.targetPath === "string" &&
      !genericBatchFinding && !syntaxFinding && !jsonFinding && !importFinding && !deterministicFinding &&
      !htmlCssFinding && !htmlControlFinding &&
      typeof payload.diagnostic.findingCodes[0] === "string" &&
      /^[a-z0-9_:-]{1,100}$/.test(payload.diagnostic.findingCodes[0]) &&
      payload.diagnostic.findingCodes[0] !== "unknown";
    if (genericFinding && (typeof payload.diagnostic.targetPath !== "string" ||
        payload.diagnostic.targetPaths !== undefined || payload.paths.length !== 1 ||
        payload.paths[0] !== payload.diagnostic.targetPath ||
        !["critical", "high", "medium", "low"].includes(payload.diagnostic.severity))) return "invalid_generic_exact_target_evidence";
    if (!syntaxFinding && !jsonFinding && !importFinding && !deterministicFinding && !htmlCssFinding && !htmlControlFinding &&
        !genericFinding && !genericBatchFinding &&
        (payload.diagnostic.targetPath !== undefined || payload.diagnostic.targetPaths !== undefined)) return "unexpected_exact_target_path";
    if (htmlControlFinding && (typeof payload.diagnostic.targetPath !== "string" ||
        !/\.html$/i.test(payload.diagnostic.targetPath) || payload.paths.length !== 1 ||
        payload.paths[0] !== payload.diagnostic.targetPath || payload.diagnostic.targetPaths !== undefined ||
        !Number.isSafeInteger(payload.diagnostic.controlIndex) || payload.diagnostic.controlIndex < 1 ||
        typeof payload.diagnostic.controlTag !== "string" ||
        !/^(?:input|select|textarea)$/i.test(payload.diagnostic.controlTag) ||
        (payload.diagnostic.controlId !== undefined && payload.diagnostic.controlId !== null && typeof payload.diagnostic.controlId !== "string") ||
        !/^[a-f0-9]{64}$/.test(String(payload.diagnostic.controlSourceSha256 || "")))) return "incomplete_html_control_evidence";
    if (htmlCssFinding && (typeof payload.diagnostic.targetPath !== "string" ||
        payload.paths.length !== 1 || payload.paths[0] !== payload.diagnostic.targetPath ||
        payload.diagnostic.targetPaths !== undefined)) return "invalid_html_css_exact_target_path";
    if (htmlCssFinding && payload.diagnostic.findingCodes[0] === "css_asset_target_missing" &&
        !["import", "url"].includes(payload.diagnostic.referenceKind)) return "invalid_css_reference_kind";
    if (htmlCssFinding && payload.diagnostic.findingCodes[0] !== "css_asset_target_missing" &&
        payload.diagnostic.referenceKind !== undefined) return "unexpected_css_reference_kind";
    if (htmlCssFinding && payload.diagnostic.referenceIndex !== undefined &&
        (!Number.isSafeInteger(payload.diagnostic.referenceIndex) || payload.diagnostic.referenceIndex < 1)) return "invalid_reference_index";
    if (htmlCssFinding && payload.diagnostic.inlineStyleIndex !== undefined &&
        (!Number.isSafeInteger(payload.diagnostic.inlineStyleIndex) || payload.diagnostic.inlineStyleIndex < 1)) return "invalid_inline_style_index";
    if (htmlCssFinding && payload.diagnostic.inlineScriptIndex !== undefined &&
        (!Number.isSafeInteger(payload.diagnostic.inlineScriptIndex) || payload.diagnostic.inlineScriptIndex < 1)) return "invalid_inline_script_index";
    if (htmlCssFinding && payload.diagnostic.inlineScriptSha256 !== undefined &&
        !/^[a-f0-9]{64}$/.test(payload.diagnostic.inlineScriptSha256)) return "invalid_inline_script_sha";
    if (htmlCssFinding && payload.diagnostic.scriptModule !== undefined &&
        typeof payload.diagnostic.scriptModule !== "boolean") return "invalid_script_module_flag";
    if (htmlCssFinding) {
      const code = payload.diagnostic.findingCodes[0];
      if (code === "embedded_html_script_syntax_invalid" &&
          (!/\.html$/i.test(payload.diagnostic.targetPath) ||
           !Number.isSafeInteger(payload.diagnostic.inlineScriptIndex) ||
           payload.diagnostic.inlineScriptIndex < 1 ||
           !/^[a-f0-9]{64}$/.test(String(payload.diagnostic.inlineScriptSha256 || "")) ||
           typeof payload.diagnostic.scriptModule !== "boolean")) return "incomplete_inline_html_script_evidence";
      if (["html_media_target_missing", "html_script_target_missing"].includes(code) &&
          (!/\.html$/i.test(payload.diagnostic.targetPath) ||
           typeof payload.diagnostic.referencedTargetPath !== "string" ||
           typeof payload.diagnostic.referenceSource !== "string" ||
           !Number.isSafeInteger(payload.diagnostic.referenceIndex) ||
           payload.diagnostic.referenceIndex < 1)) return "incomplete_html_reference_evidence";
      if (code === "html_media_target_missing" &&
          (typeof payload.diagnostic.referenceTag !== "string" ||
           typeof payload.diagnostic.referenceAttribute !== "string")) return "incomplete_html_media_evidence";
      if (code === "css_asset_target_missing" &&
          (!/\.(?:html|css)$/i.test(payload.diagnostic.targetPath) ||
           typeof payload.diagnostic.referencedTargetPath !== "string" ||
           typeof payload.diagnostic.referenceSource !== "string" ||
           !Number.isSafeInteger(payload.diagnostic.referenceIndex) ||
           payload.diagnostic.referenceIndex < 1)) return "incomplete_css_asset_evidence";
    }
    if (htmlCssFinding && payload.diagnostic.referencedTargetPath !== undefined &&
        (typeof payload.diagnostic.referencedTargetPath !== "string" || payload.diagnostic.referencedTargetPath.length > 240)) return "invalid_referenced_target_path";
    if (htmlCssFinding && ["referenceSource", "referenceTag", "referenceAttribute"].some(key =>
        payload.diagnostic[key] !== undefined && (typeof payload.diagnostic[key] !== "string" || payload.diagnostic[key].length > 240))) return "invalid_reference_metadata";
    if (payload.diagnostic.testTargetPath !== undefined &&
        (!payload.diagnostic.failureCodes?.some(isTestTargetFailureCode) ||
         typeof payload.diagnostic.testTargetPath !== "string" ||
         !/^(?:scripts\/[A-Za-z0-9_./-]{1,180}\.test\.(?:mjs|js|cjs|ts)|(?:ai-singer|engine|scripts)\/test_[A-Za-z0-9_]+\.py)$/.test(payload.diagnostic.testTargetPath) ||
         (payload.diagnostic.sourceTargetPath === undefined &&
          (payload.paths.length !== 1 || payload.paths[0] !== payload.diagnostic.testTargetPath)))) return "invalid_exact_test_target_path";
    if (payload.diagnostic.sourceTargetPath !== undefined &&
        (!payload.diagnostic.failureCodes?.some(code =>
           isTestAuthoringFailureCode(code) || code === "isolated_repair_tests_failed" || code === "unclassified_test_failure") ||
         typeof payload.diagnostic.sourceTargetPath !== "string" ||
         !/^(?:scripts\/[A-Za-z0-9_./-]{1,180}\.(?:mjs|js|cjs|jsx|ts|tsx|py)|(?:ai-singer|engine)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.py)$/.test(payload.diagnostic.sourceTargetPath) ||
         /\.test\.(?:mjs|js|cjs|jsx|ts|tsx)$/.test(payload.diagnostic.sourceTargetPath) ||
         /(?:^|\/)test_[A-Za-z0-9_]+\.py$/.test(payload.diagnostic.sourceTargetPath) ||
         payload.paths.length !== 1 ||
         (payload.diagnostic.failureCodes.includes("isolated_repair_tests_failed") ||
           payload.diagnostic.failureCodes.includes("unclassified_test_failure")
           ? payload.paths[0] !== payload.diagnostic.testTargetPath
           : payload.paths[0] !== payload.diagnostic.sourceTargetPath))) return "invalid_exact_test_source_target_path";
    if (payload.diagnostic.failureCodes?.some(isTestTargetFailureCode) &&
        payload.diagnostic.testTargetPath === undefined) return "missing_exact_test_target_path";
    return null;
  }
  if (actionType === "inspect_legacy_operational_risk") {
    const allowed = {
      legacy_worker_automatic_ai_enabled_in_config: "wrangler.jsonc",
      legacy_worker_d1_binding_configured: "wrangler.jsonc",
      legacy_worker_scheduled_handler_d1_dependency: "worker.js"
    };
    if (keys.length !== 2 || keys.some(key => !["riskCode", "path"].includes(key)) ||
        typeof payload.riskCode !== "string" || allowed[payload.riskCode] !== payload.path) {
      return "invalid_legacy_operational_risk_scope";
    }
    return null;
  }
  if (actionType === "verify_root_cause_candidate") {
    const expectedKeys = ["rootCauseId", "candidatePath", "sourceSha256", "evidenceLines", "testTargetPath", "failureCode", "baselineFailureEvidence"];
    const legacyKeys = expectedKeys.slice(0, -1);
    const validKeys = keys.length === expectedKeys.length
      ? keys.every(key => expectedKeys.includes(key)) && validateRootCauseFailureEvidence(payload.baselineFailureEvidence)
      : keys.length === legacyKeys.length && keys.every(key => legacyKeys.includes(key));
    if (!validKeys ||
        !/^root-cause-[a-f0-9]{40}$/.test(payload.rootCauseId || "") ||
        typeof payload.candidatePath !== "string" || !isAllowedInspectionPath(payload.candidatePath) ||
        !ROOT_CAUSE_SOURCE_EXTENSION.test(payload.candidatePath) ||
        !/^[a-f0-9]{64}$/.test(payload.sourceSha256 || "") ||
        !Array.isArray(payload.evidenceLines) || payload.evidenceLines.length < 1 ||
        payload.evidenceLines.length > 20 ||
        !payload.evidenceLines.every((line, index) => Number.isSafeInteger(line) && line > 0 &&
          (index === 0 || line > payload.evidenceLines[index - 1])) ||
        typeof payload.testTargetPath !== "string" ||
        !/^(?:scripts\/.+\.test\.(?:mjs|js|cjs|ts)|(?:scripts|ai-singer|engine)\/test_[A-Za-z0-9_]+\.py)$/.test(payload.testTargetPath) ||
        !["isolated_repair_tests_failed", "repository_tests_failed"].includes(payload.failureCode)) {
      return "invalid_root_cause_candidate_verification_payload";
    }
    return null;
  }
  if (actionType === "run_repository_tests") {
    if (keys.some(key => key !== "baseSha") || !SHA.test(payload.baseSha || "")) return "invalid_test_base_sha";
    return null;
  }
  if (keys.length !== 0) return "unexpected_action_payload_fields";
  return null;
}

export function validateGithubNativeTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)) return { valid: false, reason: "task_must_be_object" };
  if (task.schema_version !== 1) return { valid: false, reason: "unsupported_schema_version" };
  if (!ID.test(task.id || "") || !ID.test(task.idempotency_key || "")) return { valid: false, reason: "invalid_task_identity" };
  if (typeof task.title !== "string" || task.title.trim().length < 3 || task.title.length > 160) return { valid: false, reason: "invalid_task_title" };
  if (typeof task.objective !== "string" || task.objective.trim().length < 8 || task.objective.length > 800) return { valid: false, reason: "invalid_task_objective" };
  if (!SHA.test(task.base_sha || "")) return { valid: false, reason: "invalid_base_sha" };
  if (!TASK_ACTIONS.includes(task.action_type)) return { valid: false, reason: "action_not_allowlisted" };
  const payloadError = validatePayload(task.action_type, task.payload || {});
  if (payloadError) return { valid: false, reason: payloadError };
  if (task.action_type === "run_repository_tests" && task.payload.baseSha !== task.base_sha) return { valid: false, reason: "test_sha_mismatch" };
  if (task.requires_ai !== false || task.requires_d1 !== false) return { valid: false, reason: "quota_policy_violation" };
  return { valid: true };
}

export function createGithubNativeTask(input = {}) {
  const task = {
    schema_version: 1,
    id: input.id || randomUUID(),
    idempotency_key: input.idempotency_key,
    title: input.title,
    objective: input.objective,
    action_type: input.action_type,
    payload: input.payload || {},
    base_sha: input.base_sha,
    requires_ai: false,
    requires_d1: false,
    created_at: input.created_at || new Date().toISOString(),
    status: "queued",
    attempts: 0,
    max_attempts: Number.isInteger(input.max_attempts) ? Math.min(3, Math.max(1, input.max_attempts)) : 3
  };
  const validation = validateGithubNativeTask(task);
  if (!validation.valid) throw new TypeError(validation.reason);
  return task;
}

/** Read-only pending-work probe; unlike the queue summary it never creates directories. */
export function hasQueuedGithubNativeTasks() {
  const path = dir("queued");
  let stat;
  try { stat = lstatSync(path); }
  catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return true;
  return readdirSync(path).some(name => name.endsWith(".json"));
}

export function enqueueGithubNativeTask(input) {
  ensureDirs();
  const task = input?.schema_version === 1 ? input : createGithubNativeTask(input);
  const validation = validateGithubNativeTask(task);
  if (!validation.valid) throw new TypeError(validation.reason);
  for (const status of TASK_STATUSES) {
    for (const path of taskFiles(status)) {
      const existing = readJson(path);
      if (existing.idempotency_key === task.idempotency_key) {
        if (!sameGithubNativeTaskIdempotencyDefinition(existing, task)) {
          throw new Error("task_idempotency_definition_conflict");
        }
        // Only infrastructure-level executor failures are retryable. A failed
        // check or stale-base rejection is terminal and must not be replayed.
        const retryable = status === "failed" &&
          existing.result?.error_code === "executor_error" &&
          Number.isInteger(existing.attempts) && existing.attempts < existing.max_attempts;
        if (retryable) {
          const queuedPath = join(dir("queued"), existing.id + ".json");
          if (existsSync(queuedPath)) {
            return { created: false, duplicate: true, taskId: existing.id, status: "queued", path: queuedPath };
          }
          const history = Array.isArray(existing.retry_history) ? existing.retry_history.slice(-2) : [];
          history.push({
            attempt: existing.attempts,
            error_code: existing.result.error_code,
            finished_at: existing.finished_at || null
          });
          const retry = {
            ...existing,
            status: "queued",
            retry_history: history,
            last_retry_reason: "executor_error",
            lease_token: null,
            lease_expires_at: null
          };
          delete retry.result;
          delete retry.finished_at;
          try {
            writeAtomicExclusive(queuedPath, retry);
          } catch (error) {
            if (error?.code !== "EEXIST") throw error;
            const winner = readJson(queuedPath);
            if (!sameGithubNativeTaskDefinition(winner, existing) || winner.status !== "queued") {
              return { created: false, duplicate: true, taskId: existing.id,
                status: "recovery_conflict", path: queuedPath };
            }
          }
          unlinkSync(path);
          return { created: true, duplicate: false, retried: true, taskId: existing.id, status: "queued", path: queuedPath };
        }
        return { created: false, duplicate: true, taskId: existing.id, status: existing.status, path };
      }
    }
  }
  const path = join(dir("queued"), task.id + ".json");
  try {
    writeAtomicExclusive(path, task);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const winner = readJson(path);
    if (sameGithubNativeTaskDefinition(winner, task) && winner.status === "queued") {
      return { created: false, duplicate: true, taskId: winner.id, status: winner.status, path };
    }
    throw new Error("task_id_conflict");
  }
  return { created: true, duplicate: false, taskId: task.id, status: "queued", path };
}

export function classifyGithubNativeTaskLeaseRecovery(task, { now = Date.now() } = {}) {
  if (!task || typeof task !== "object" || Array.isArray(task)) {
    return { safe: false, reason: "lease_record_invalid" };
  }
  const hasLeaseToken = typeof task.lease_token === "string" && task.lease_token.length > 0;
  const hasLeaseMetadata = (task.lease_token !== undefined && task.lease_token !== null) ||
    (task.lease_expires_at !== undefined && task.lease_expires_at !== null);
  const expiry = Date.parse(task.lease_expires_at || "");
  if (task.status === "queued") {
    if (hasLeaseMetadata) {
      return { safe: false, reason: "incomplete_claim_lease_metadata_conflict" };
    }
    return { safe: true, action: "recover_incomplete_claim", reason: "incomplete_claim_recovered" };
  }
  if (task.status !== "leased") {
    return { safe: false, reason: "task_status_or_filename_mismatch" };
  }
  if (!Number.isFinite(expiry)) {
    return { safe: false, reason: "lease_expiry_invalid" };
  }
  if (expiry > now) {
    if (!hasLeaseToken) return { safe: false, reason: "lease_token_missing" };
    return { safe: true, action: "preserve_active_lease", reason: "lease_active" };
  }
  return { safe: true, action: "recover_expired_lease", reason: "lease_expired" };
}

function recoverLegacyFinishedTaskMarkers({ now = Date.now() } = {}) {
  const recovered = [];
  const leasedDirectory = dir("leased");
  for (const name of readdirSync(leasedDirectory).sort()) {
    const match = name.match(/^([A-Za-z0-9][A-Za-z0-9._:-]{0,95})\.json\.finished$/);
    if (!match) continue;
    const markerPath = join(leasedDirectory, name);
    const taskId = match[1];
    let stat;
    try { stat = lstatSync(markerPath); }
    catch {
      recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_unreadable" });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 1024 * 1024) {
      recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_not_regular_file" });
      continue;
    }
    let task;
    try { task = readJson(markerPath); }
    catch {
      recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_invalid_json" });
      continue;
    }
    const validation = validateGithubNativeTask(task);
    const leaseStartedAt = Date.parse(task?.lease_started_at || "");
    const expiry = Date.parse(task?.lease_expires_at || "");
    if (!validation.valid || task.id !== taskId || task.status !== "leased" ||
        typeof task.lease_token !== "string" || !task.lease_token || task.lease_token.length > 256 ||
        !Number.isSafeInteger(task.attempts) || task.attempts < 1 ||
        !Number.isSafeInteger(task.max_attempts) || task.max_attempts < 1 || task.max_attempts > 3 ||
        task.attempts > task.max_attempts || !Number.isFinite(leaseStartedAt) ||
        !Number.isFinite(expiry) || expiry <= leaseStartedAt || expiry > now) {
      recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_not_recoverable" });
      continue;
    }

    const existing = TASK_STATUSES
      .map(status => ({ status, path: join(dir(status), taskId + ".json") }))
      .filter(record => existsSync(record.path));
    if (existing.length) {
      if (existing.length === 1 && ["queued", "completed", "failed"].includes(existing[0].status)) {
        try {
          const winner = readJson(existing[0].path);
          if (winner.status === existing[0].status && sameGithubNativeTaskDefinition(winner, task)) {
            unlinkSync(markerPath);
            recovered.push({ taskId, status: existing[0].status });
            continue;
          }
        } catch {}
      }
      recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_identity_collision" });
      continue;
    }

    const nextStatus = task.attempts >= task.max_attempts ? "failed" : "queued";
    const next = {
      ...task,
      status: nextStatus,
      last_error_code: "legacy_finished_lease_marker_recovered",
      lease_token: null,
      lease_expires_at: null,
      ...(nextStatus === "failed" ? {
        finished_at: new Date(now).toISOString(),
        result: {
          error_code: "legacy_finished_lease_marker_recovered",
          detail: "An expired legacy finished-marker lease had no durable terminal result."
        }
      } : {})
    };
    const destination = join(dir(nextStatus), taskId + ".json");
    try {
      writeAtomicExclusive(destination, next);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let winner;
      try { winner = readJson(destination); } catch {}
      if (!winner || winner.status !== nextStatus || !sameGithubNativeTaskDefinition(winner, task)) {
        recovered.push({ taskId, status: "recovery_conflict", reason: "legacy_finished_marker_destination_conflict" });
        continue;
      }
    }
    unlinkSync(markerPath);
    recovered.push({ taskId, status: nextStatus });
  }
  return recovered;
}

export function recoverExpiredGithubNativeTaskLeases({ now = Date.now() } = {}) {
  ensureDirs();
  const recovered = recoverLegacyFinishedTaskMarkers({ now });
  for (const path of taskFiles("leased")) {
    let task;
    try {
      task = readJson(path);
    } catch {
      // A malformed lease is an unresolved ownership record. Preserve it and
      // block retirement of any queued duplicate until an operator repairs it.
      recovered.push({ taskId: path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, ""), status: "recovery_conflict" });
      continue;
    }
    const fileTaskId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
    const validation = validateGithubNativeTask(task);
    if (!validation.valid || task.id !== fileTaskId || !["queued", "leased"].includes(task.status)) {
      recovered.push({ taskId: fileTaskId, status: "recovery_conflict", reason: validation.valid ? "task_status_or_filename_mismatch" : validation.reason });
      continue;
    }
    const terminalRecords = ["completed", "failed"]
      .map(status => ({ status, path: join(dir(status), task.id + ".json") }))
      .filter(record => existsSync(record.path));
    // A previous process may have written one terminal record and stopped
    // before retiring its lease. Retire the lease only when that record's
    // identity and status agree; a collision or malformed record must not
    // erase a potentially live lease.
    if (terminalRecords.length) {
      const consistent = terminalRecords.length === 1 &&
        (() => {
              try {
            const terminal = readJson(terminalRecords[0].path);
            return sameGithubNativeTaskDefinition(terminal, task) &&
              terminal.status === terminalRecords[0].status;
          } catch {
            return false;
          }
        })();
      if (consistent) {
        unlinkSync(path);
      } else {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
      }
      continue;
    }
    // A terminal status stored in the leased directory is a path/status
    // mismatch, not proof that the terminal destination was durably written.
    if (["completed", "failed"].includes(task.status)) {
      recovered.push({ taskId: task.id, status: "recovery_conflict" });
      continue;
    }
    const recovery = classifyGithubNativeTaskLeaseRecovery(task, { now });
    if (!recovery.safe) {
      recovered.push({ taskId: task.id, status: "recovery_conflict", reason: recovery.reason });
      continue;
    }
    if (recovery.action === "preserve_active_lease") {
      // A crash immediately after exclusive lease publication can leave the
      // original queued file beside the live lease. Retire only an exact
      // identity match; never delete a conflicting or non-queued record.
      const queuedPath = join(dir("queued"), task.id + ".json");
      if (existsSync(queuedPath)) {
        let queued;
        try { queued = readJson(queuedPath); }
        catch {
          recovered.push({ taskId: task.id, status: "recovery_conflict", reason: "lease_queued_record_unreadable" });
          continue;
        }
        if (!sameGithubNativeTaskDefinition(queued, task) || queued.status !== "queued") {
          recovered.push({ taskId: task.id, status: "recovery_conflict", reason: "lease_queued_record_conflict" });
          continue;
        }
        unlinkSync(queuedPath);
      }
      continue;
    }
    const nextStatus = task.attempts >= task.max_attempts ? "failed" : "queued";
    const next = {
      ...task, status: nextStatus,
      last_error_code: recovery.reason,
      lease_token: null, lease_expires_at: null
    };
    const destination = join(dir(nextStatus), task.id + ".json");
    if (existsSync(destination)) {
      let existing;
      try { existing = readJson(destination); }
      catch {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
      if (!sameGithubNativeTaskDefinition(existing, task)) {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
      // Keep the already-durable destination; never overwrite another record.
      if (["completed", "failed"].includes(existing.status)) {
        unlinkSync(path);
        recovered.push({ taskId: task.id, status: existing.status });
        continue;
      }
      if (existing.status !== "queued") {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
      unlinkSync(path);
      recovered.push({ taskId: task.id, status: "queued" });
      continue;
    }
    // Publish a complete, valid destination atomically before retiring the
    // lease. If interrupted between these operations, the next recovery pass
    // recognizes the matching destination and removes the stale lease copy.
    try {
      writeAtomicExclusive(destination, next);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let winner;
      try { winner = readJson(destination); }
      catch {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
      if (!sameGithubNativeTaskDefinition(winner, task) ||
          ![nextStatus, "queued", "completed", "failed"].includes(winner.status)) {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
      if (["completed", "failed"].includes(winner.status)) {
        unlinkSync(path);
        recovered.push({ taskId: task.id, status: winner.status });
        continue;
      }
      if (winner.status !== "queued") {
        recovered.push({ taskId: task.id, status: "recovery_conflict" });
        continue;
      }
    }
    unlinkSync(path);
    recovered.push({ taskId: task.id, status: nextStatus });
  }
  return recovered;
}

export function claimNextGithubNativeTask({ now = Date.now(), leaseMs = 10 * 60 * 1000, baseSha = "", taskId = "" } = {}) {
  ensureDirs();
  quarantineMalformedQueuedTaskRecords({ now });
  recoverExpiredGithubNativeTaskLeases({ now });
  if (taskId && !ID.test(taskId)) throw new TypeError("invalid_task_identity");
  for (const path of taskFiles("queued")) {
    const task = readJson(path);
    const fileTaskId = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
    // Never use untrusted record identity in filesystem paths before checking
    // it against the queue filename and the expected queued status.
    if (!ID.test(task?.id || "") || task.id !== fileTaskId || task.status !== "queued") continue;
    // Retire stale-base work before applying the preferred-task filter.
    // Otherwise exact-task claims leave every unrelated stale task queued forever.
    // A workflow that just enqueued a diagnostic must still claim that exact task:
    // never substitute an older, same-base result with different provenance.
    if (SHA.test(baseSha) && task.base_sha !== baseSha) {
      const terminalRecords = ["completed", "failed"]
        .map(status => ({ status, path: join(dir(status), task.id + ".json") }))
        .filter(record => existsSync(record.path));
      if (terminalRecords.length) {
        let consistent = false;
        if (terminalRecords.length === 1) {
          try {
            const terminal = readJson(terminalRecords[0].path);
            consistent = sameGithubNativeTaskDefinition(terminal, task) &&
              terminal.status === terminalRecords[0].status;
          } catch { /* malformed terminal records remain unresolved conflicts */ }
        }
        if (consistent) unlinkSync(path);
        continue;
      }
      const activeLeasePath = join(dir("leased"), task.id + ".json");
      // Any extant lease-path record blocks terminal retirement. It may be
      // active, malformed, or owned by a conflicting task; only recovery may
      // resolve that state. Never publish a terminal result from the queued
      // copy while a lease-path record still exists.
      if (existsSync(activeLeasePath)) continue;
      const failedPath = join(dir("failed"), task.id + ".json");
      const failed = { ...task, status: "failed", last_error_code: "task_base_sha_stale",
        stale_against_base_sha: baseSha };
      try { writeAtomicExclusive(failedPath, failed); }
      catch (error) {
        if (error?.code !== "EEXIST") throw error;
        let winner;
        try { winner = readJson(failedPath); }
        catch { continue; }
        if (!sameGithubNativeTaskDefinition(winner, task) ||
            !["failed", "completed"].includes(winner.status)) continue;
      }
      if (existsSync(path)) unlinkSync(path);
      continue;
    }
    // Same-base tasks that are not the requested diagnostic remain untouched.
    if (taskId && task.id !== taskId) continue;
    const validation = validateGithubNativeTask(task);
    if (!validation.valid) {
      const terminalRecords = ["completed", "failed"]
        .map(status => ({ status, path: join(dir(status), task.id + ".json") }))
        .filter(record => existsSync(record.path));
      if (terminalRecords.length) {
        let consistent = false;
        if (terminalRecords.length === 1) {
          try {
            const terminal = readJson(terminalRecords[0].path);
            consistent = sameGithubNativeTaskDefinition(terminal, task) &&
              terminal.status === terminalRecords[0].status;
          } catch { /* malformed terminal records remain unresolved conflicts */ }
        }
        if (consistent) unlinkSync(path);
        continue;
      }
      const activeLeasePath = join(dir("leased"), task.id + ".json");
      // Any extant lease-path record blocks terminal retirement. It may be
      // active, malformed, or owned by a conflicting task; only recovery may
      // resolve that state. Never publish a terminal result from the queued
      // copy while a lease-path record still exists.
      if (existsSync(activeLeasePath)) continue;
      const failed = { ...task, status: "failed", last_error_code: validation.reason };
      const failedPath = join(dir("failed"), task.id + ".json");
      try { writeAtomicExclusive(failedPath, failed); }
      catch (error) {
        if (error?.code !== "EEXIST") throw error;
        let winner;
        try { winner = readJson(failedPath); }
        catch { continue; }
        if (!sameGithubNativeTaskDefinition(winner, task) ||
            !["failed", "completed"].includes(winner.status)) continue;
      }
      if (existsSync(path)) unlinkSync(path);
      continue;
    }
    const leased = {
      ...task, status: "leased", attempts: task.attempts + 1,
      lease_token: randomUUID(), lease_started_at: new Date(now).toISOString(),
      lease_expires_at: new Date(now + Math.max(30_000, Math.min(leaseMs, 30 * 60 * 1000))).toISOString()
    };
    const destination = join(dir("leased"), task.id + ".json");
    try {
      // Publish the lease with no-replace semantics. renameSync would replace
      // an existing lease file on POSIX and could steal another worker's claim.
      writeAtomicExclusive(destination, leased);
    } catch (error) {
      if (error?.code === "EEXIST") {
        let winner;
        try { winner = readJson(destination); }
        catch { continue; }
        if (sameGithubNativeTaskDefinition(winner, task) &&
            winner.status === "leased" && winner.lease_token) {
          // A competing worker already owns this task, or it published the
          // lease and stopped before retiring the queued copy.
          if (existsSync(path)) unlinkSync(path);
          continue;
        }
      }
      if (error?.code === "ENOENT" || error?.code === "EEXIST") continue;
      throw error;
    }
    // The durable lease is visible before the queued copy is removed. If the
    // process stops here, the next claimant sees the lease and cannot reclaim it.
    if (existsSync(path)) unlinkSync(path);
    return { task: leased, lease_token: leased.lease_token };
  }
  return null;
}

function finishGithubNativeTask(taskId, leaseToken, status, result = {}) {
  if (!ID.test(taskId || "") || typeof leaseToken !== "string" || !leaseToken) throw new TypeError("invalid_lease_identity");
  ensureDirs();
  const path = join(dir("leased"), taskId + ".json");
  if (!existsSync(path)) return { updated: false, reason: "lease_not_found" };
  const task = readJson(path);
  if (task.lease_token !== leaseToken) return { updated: false, reason: "lease_token_mismatch" };
  const leaseExpiry = Date.parse(task.lease_expires_at || "");
  if (!Number.isFinite(leaseExpiry) || leaseExpiry <= Date.now()) {
    return { updated: false, reason: "lease_expired" };
  }
  const existingTerminal = ["completed", "failed"].find(terminalStatus =>
    existsSync(join(dir(terminalStatus), taskId + ".json"))
  );
  if (existingTerminal) {
    return { updated: false, reason: "terminal_record_exists", terminalStatus: existingTerminal };
  }
  const safeResult = JSON.parse(JSON.stringify(result));
  if (JSON.stringify(safeResult).length > 20_000) throw new TypeError("task_result_too_large");
  const completed = {
    ...task, status, result: safeResult, finished_at: new Date().toISOString(),
    lease_token: null, lease_expires_at: null
  };
  const destination = join(dir(status), taskId + ".json");
  try {
    writeAtomicExclusive(destination, completed);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const winner = readJson(destination);
    return { updated: false, reason: "terminal_record_exists",
      terminalStatus: winner.status || status };
  }
  unlinkSync(path);
  return { updated: true, taskId, status, path: destination };
}

export function completeGithubNativeTask(taskId, leaseToken, result) {
  if (!result || typeof result !== "object" || result.success !== true || result.evidence?.verified !== true) {
    throw new TypeError("completion_requires_verified_success_evidence");
  }
  return finishGithubNativeTask(taskId, leaseToken, "completed", result);
}

export function failGithubNativeTask(taskId, leaseToken, errorCode, detail = "") {
  if (!/^[a-z0-9_]{1,80}$/.test(errorCode || "")) throw new TypeError("invalid_error_code");
  return finishGithubNativeTask(taskId, leaseToken, "failed", {
    success: false, error_code: errorCode, detail: String(detail).slice(0, 500)
  });
}

function auditTaskQueueRecords(scans, now = Date.now()) {
  const integrityErrors = [];
  const taskIds = new Map();
  const idempotencyKeys = new Map();
  for (const status of TASK_STATUSES) {
    for (const path of scans[status].paths) {
      let record;
      try { record = readJson(path); }
      catch { continue; }
      const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
      if (record.id !== name) integrityErrors.push({ status, name, reason: "task_filename_identity_mismatch" });
      const priorId = taskIds.get(record.id);
      if (priorId && priorId.status !== status) integrityErrors.push({
        status, name, reason: "duplicate_task_id_across_statuses", conflicting_status: priorId.status
      });
      else if (!priorId) taskIds.set(record.id, { status, name });
      if (typeof record.idempotency_key === "string" && record.idempotency_key) {
        const priorKey = idempotencyKeys.get(record.idempotency_key);
        if (priorKey && priorKey.id !== record.id) integrityErrors.push({
          status, name, reason: "duplicate_task_idempotency_key", conflicting_task_id: priorKey.id
        });
        else if (!priorKey) idempotencyKeys.set(record.idempotency_key, { id: record.id, status, name });
      }
      if (status === "leased") {
        const expiry = Date.parse(record.lease_expires_at || "");
        if (typeof record.lease_token !== "string" || !record.lease_token) {
          integrityErrors.push({ status, name, reason: "lease_token_missing" });
        }
        if (!Number.isFinite(expiry)) {
          integrityErrors.push({ status, name, reason: "lease_expiry_invalid" });
        } else if (expiry <= now) {
          integrityErrors.push({ status, name, reason: "expired_lease_requires_recovery" });
        }

        const terminalRecords = ["completed", "failed"]
          .filter(terminalStatus => existsSync(join(dir(terminalStatus), name + ".json")));
        if (terminalRecords.length > 1) {
          integrityErrors.push({
            status, name, reason: "lease_terminal_records_ambiguous",
            conflicting_statuses: terminalRecords
          });
        } else if (terminalRecords.length === 1) {
          const terminalStatus = terminalRecords[0];
          try {
            const terminal = readJson(join(dir(terminalStatus), name + ".json"));
            if (!sameGithubNativeTaskDefinition(terminal, record) ||
                terminal.status !== terminalStatus) {
              integrityErrors.push({
                status, name, reason: "lease_terminal_record_conflict",
                conflicting_status: terminalStatus
              });
            }
          } catch {
            integrityErrors.push({
              status, name, reason: "lease_terminal_record_unreadable",
              conflicting_status: terminalStatus
            });
          }
        }

        const queuedPath = join(dir("queued"), name + ".json");
        if (existsSync(queuedPath)) {
          try {
            const queued = readJson(queuedPath);
            if (!sameGithubNativeTaskDefinition(queued, record) ||
                queued.status !== "queued") {
              integrityErrors.push({ status, name, reason: "lease_queued_record_conflict" });
            } else {
              integrityErrors.push({
                status, name, reason: "lease_queued_copy_pending_reconciliation",
                lease_state: Number.isFinite(expiry) && expiry > now ? "active" :
                  Number.isFinite(expiry) ? "expired" : "unknown"
              });
            }
          } catch {
            integrityErrors.push({ status, name, reason: "lease_queued_record_unreadable" });
          }
        }
      }
    }
  }
  return integrityErrors;
}

export function githubNativeTaskQueueSummary({ now = Date.now() } = {}) {
  ensureDirs();
  const scans = Object.fromEntries(TASK_STATUSES.map(status => [status, scanTaskFiles(status)]));
  const summary = Object.fromEntries(TASK_STATUSES.map(status => [status, scans[status].paths.length]));
  const quarantineAudit = auditQuarantinedTaskRecords();
  const integrityErrors = [
    ...TASK_STATUSES.flatMap(status => scans[status].errors),
    ...auditTaskQueueRecords(scans, now),
    ...quarantineAudit.errors
  ];
  if (quarantineAudit.count || quarantineAudit.errors.length) summary.quarantined = quarantineAudit.count;
  if (integrityErrors.length) summary.integrity_errors = integrityErrors;
  return summary;
}
