/**
 * GitHub-native bounded repair executor.
 * Deterministic repairs bypass AI; eligible complex single-file repairs request a
 * quota-guarded Worker proposal. Every accepted patch is tested offline before PR creation.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { planIntelligenceRepairRoute } from "./intelligence-repair-routing.mjs";
import { buildDeterministicRepairPatch, listDeterministicRepairRules } from "./intelligence-deterministic-repair.mjs";
import { buildDeterministicRepairBatch } from "./intelligence-deterministic-repair-batch.mjs";
import { applyValidatedCreateFileInMemory, applyValidatedPatchInMemory, applyValidatedPatchesInMemory } from "./intelligence-patch-apply.mjs";
import { isAllowedPatchPath, isAllowedAIPatchTarget, isAllowedUIAIPatchTarget, isAllowedControlPlaneRecoveryTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";
import { validateInlineHtmlScriptPatch } from "./intelligence-html-inline-script-validator.mjs";
import { extractExternalHtmlScripts, extractCssAssetReferences, extractInlineHtmlStyles } from "./intelligence-github-native-tick.mjs";
import { generateGithubNativeAIProposal, safeWorkerDiagnostic } from "./intelligence-github-native-ai-transport.mjs";
import {
  GITHUB_NATIVE_QUEUE_DIR, GITHUB_NATIVE_AWAITING_MERGE_DIR, GITHUB_NATIVE_COMPLETED_DIR, GITHUB_NATIVE_FAILED_DIR, GITHUB_NATIVE_REVIEW_REQUIRED_DIR,
  listGithubNativeMissions
} from "./intelligence-github-native-queue.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";

export function shouldUseGithubNativeRepairAI({ mission, baseSha, targetPaths, currentSources } = {}) {
  if (mission?.scope?.ai_patch_allowed === true) return true;
  if (mission?.ai_required !== true) return false;
  const ruleId = mission?.scope?.deterministic_rule_id;
  if (typeof ruleId !== "string" || !Array.isArray(targetPaths) || !currentSources) return true;
  if (targetPaths.length === 1) {
    const targetPath = targetPaths[0];
    const proposal = buildDeterministicRepairPatch({
      ruleId, baseSha, targetPath, source: currentSources.get(targetPath)
    });
    return proposal.ok !== true;
  }
  if (targetPaths.length >= 2 && targetPaths.length <= 240) {
    const proposal = buildDeterministicRepairBatch({
      ruleId, baseSha,
      files: targetPaths.map(targetPath => ({ targetPath, source: currentSources.get(targetPath) }))
    });
    return proposal.ok !== true;
  }
  return true;
}

const REPOSITORY = "Mehranmsh/mehranmsh.github.io";
const IMAGE = process.env.MEHRAN_REPAIR_DOCKER_IMAGE || "public.ecr.aws/docker/library/node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const DOCKER = process.env.MEHRAN_REPAIR_DOCKER_BIN || "docker";

function run(command, args, { cwd, timeout = 120000, allowFailure = false } = {}) {
  const childEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // The orchestration bearer token is used only by the in-process HTTPS transport.
  // Never inherit it into Git, Docker, gh, or other child processes.
  delete childEnv.MEHRAN_ORCHESTRATOR_TOKEN;
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout, maxBuffer: 2 * 1024 * 1024,
    env: childEnv
  });
  if (!allowFailure && (result.error || result.status !== 0)) {
    const error = new Error(String(result.error?.message || result.stderr || result.stdout || command + "_failed").slice(-1800));
    error.code = result.error?.code || (result.error?.name === "TimeoutError" ? "ETIMEDOUT" : "REPAIR_COMMAND_FAILED");
    error.command = command;
    throw error;
  }
  return result;
}

export function isRetryableRepairInfrastructureFailure(error, { branchPushed = false } = {}) {
  if (branchPushed || !error || typeof error !== "object") return false;
  const code = String(error.code || "");
  if (["ENOENT", "ETIMEDOUT", "EAGAIN", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "REPAIR_TEST_RUNNER_INTERRUPTED", "REPAIR_TEST_RUNNER_TIMEOUT"].includes(code)) return true;
  const message = String(error.message || "");
  return /cannot connect to the docker daemon|docker daemon is not running|could not resolve host|connection timed out|connection reset by peer|failed to connect to .* port \d+|remote end hung up unexpectedly/i.test(message);
}

export function isAllowedGithubNativeRepairTarget(path, findingCode, lane = "repair") {
  if (lane !== "repair") return lane === "control_plane_recovery" && isAllowedControlPlaneRecoveryTarget(path);
  // HTML is admitted only for the exact embedded-script syntax finding. A
  // missing external script may target only an allowlisted JS/MJS create path.
  const verifiedAccessibleNameHtmlTarget = findingCode === "html_control_accessible_name_missing" &&
    typeof path === "string" && /\.html?$/i.test(path) && isAllowedUIAIPatchTarget(path);
  const verifiedInlineHtmlTarget = findingCode === "embedded_html_script_syntax_invalid" &&
    typeof path === "string" && /\.html$/i.test(path) && isAllowedUIAIPatchTarget(path);
  const verifiedMissingScriptTarget = findingCode === "html_script_target_missing" &&
    typeof path === "string" && /\.(?:mjs|js)$/i.test(path) && isAllowedAIPatchTarget(path);
  const verifiedMissingCssImportTarget = findingCode === "css_asset_target_missing" &&
    typeof path === "string" && /\.css$/i.test(path) && isAllowedPatchPath(path);
  const verifiedCssStructureTarget = findingCode === "css_structure_invalid" &&
    typeof path === "string" && /\.css$/i.test(path) &&
    /^(?:assets\/css|public\/css)\//i.test(path) && isAllowedUIAIPatchTarget(path);
  if (findingCode === "css_structure_invalid") {
    return verifiedCssStructureTarget && isAllowedPatchPath(path) &&
      !isTestSourcePath(path);
  }
  return typeof path === "string" &&
    (isAllowedAIPatchTarget(path) || verifiedInlineHtmlTarget || verifiedMissingScriptTarget ||
      verifiedMissingCssImportTarget || verifiedCssStructureTarget || verifiedAccessibleNameHtmlTarget) &&
    isAllowedPatchPath(path) &&
    !isTestSourcePath(path);
}

export function validateHtmlControlAccessibleNamePatch(originalHtml, patchedHtml, evidence = {}) {
  if (typeof originalHtml !== "string" || typeof patchedHtml !== "string" ||
      !originalHtml.trim() || !patchedHtml.trim()) return { ok: false, code: "html_source_unreadable" };
  const index = evidence.control_index;
  if (!Number.isSafeInteger(index) || index < 1 ||
      !["input", "select", "textarea"].includes(evidence.control_tag) ||
      !/^[a-f0-9]{64}$/.test(String(evidence.control_source_sha256 || ""))) {
    return { ok: false, code: "html_control_evidence_invalid" };
  }
  const parse = html => {
    const controls = [];
    const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    const hiddenAncestors = [];
    const source = String(html)
      .replace(/<!--[\s\S]*?-->/g, whole => " ".repeat(whole.length))
      .replace(/<(script|style|textarea|title)\b(("[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?(?:<\/\1\s*>|$)/gi,
        (whole, tag, attributes) => {
          if (tag.toLowerCase() !== "textarea") return " ".repeat(whole.length);
          const opening = "<" + tag + attributes + ">";
          const closingAt = whole.toLowerCase().lastIndexOf("</" + tag.toLowerCase());
          const closing = closingAt >= 0 ? whole.slice(closingAt) : "";
          return opening + " ".repeat(Math.max(0, whole.length - opening.length - closing.length)) + closing;
        });
    const pattern = /<(\/)?([a-z][a-z0-9:-]*)\b(("[^"]*"|'[^']*'|[^'">])*)>/gi;    for (const match of source.matchAll(pattern)) {
      const closing = Boolean(match[1]);
      const tag = match[2].toLowerCase();
      if (closing) {
        const index = hiddenAncestors.map(item => item.tag).lastIndexOf(tag);
        if (index >= 0) hiddenAncestors.length = index;
        continue;
      }
      const attrs = new Map();
      for (const attr of (match[3] || "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+)))?/g)) {
        attrs.set(attr[1].toLowerCase(), String(attr[2] ?? attr[3] ?? attr[4] ?? "").trim());
      }
      const style = (attrs.get("style") || "").toLowerCase().replace(/\s+/g, "");
      const hiddenSelf = attrs.has("hidden") || attrs.get("aria-hidden") === "true" ||
        /(?:^|;)display:none(?:;|$)/.test(style) ||
        /(?:^|;)visibility:hidden(?:;|$)/.test(style);
      const hiddenByAncestor = hiddenAncestors.some(item => item.hidden);
      if (["input", "select", "textarea"].includes(tag)) {
        const hiddenInput = tag === "input" && (attrs.get("type") || "").toLowerCase() === "hidden";
        if (!hiddenSelf && !hiddenByAncestor && !hiddenInput) {
          controls.push({ tag, attrs, opening: match[0], offset: match.index });
        }
      }
      if (!voidTags.has(tag) && !/\/\s*$/.test(match[3] || "")) {
        hiddenAncestors.push({ tag, hidden: hiddenSelf || hiddenByAncestor });
      }
    }
    return controls;
  };
  const before = parse(originalHtml);
  const originalMatches = before.filter(control =>
    control.tag === evidence.control_tag &&
    createHash("sha256").update(control.opening).digest("hex") === evidence.control_source_sha256 &&
    (evidence.control_id || null) === (control.attrs.get("id") || null) &&
    (evidence.control_type || null) === (control.attrs.get("type") || null) &&
    (evidence.control_name || null) === (control.attrs.get("name") || null) &&
    (evidence.control_placeholder || null) === (control.attrs.get("placeholder") || null));
  if (originalMatches.length !== 1) {
    return { ok: false, code: "html_control_original_identity_ambiguous_or_missing" };
  }
  const target = originalMatches[0];
  const after = parse(patchedHtml);
  const repairedMatches = after.filter(control =>
    control.tag === target.tag &&
    (target.attrs.get("id") || null) === (control.attrs.get("id") || null) &&
    (target.attrs.get("type") || null) === (control.attrs.get("type") || null) &&
    (target.attrs.get("name") || null) === (control.attrs.get("name") || null) &&
    (target.attrs.get("placeholder") || null) === (control.attrs.get("placeholder") || null));
  if (repairedMatches.length !== 1) {
    return { ok: false, code: "html_control_target_changed_or_ambiguous" };
  }
  const repaired = repairedMatches[0];
  const nonempty = value => typeof value === "string" && value.trim().length > 0;
  let named = nonempty(repaired.attrs.get("aria-label")) || nonempty(repaired.attrs.get("title"));
  const ids = (repaired.attrs.get("aria-labelledby") || "").split(/\s+/).filter(Boolean);
  if (!named && ids.length) {
    for (const match of String(patchedHtml).matchAll(/<([a-z][a-z0-9:-]*)\b(("[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>/gi)) {
      const attrs = new Map();
      for (const attr of (match[2] || "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+)))?/g)) {
        attrs.set(attr[1].toLowerCase(), String(attr[2] ?? attr[3] ?? attr[4] ?? "").trim());
      }
      if (ids.includes(attrs.get("id")) && nonempty(match[4].replace(/<[^>]*>/g, " ").trim())) named = true;
    }
  }
  const id = repaired.attrs.get("id");
  if (!named && id) {
    for (const match of String(patchedHtml).matchAll(/<label\b(("([^"]*)"|'([^']*)'|[^'">])*)>([\s\S]*?)<\/label\s*>/gi)) {
      const attrs = new Map();
      for (const attr of (match[1] || "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+)))?/g)) {
        attrs.set(attr[1].toLowerCase(), String(attr[2] ?? attr[3] ?? attr[4] ?? "").trim());
      }
      if (attrs.get("for") === id && nonempty(match[5].replace(/<[^>]*>/g, " ").trim())) named = true;
    }
  }
  if (!named) {
    const before = String(patchedHtml).slice(0, repaired.offset);
    const openLabels = [...before.matchAll(/<label\b[^>]*>/gi)].length;
    const closedLabels = [...before.matchAll(/<\/label\s*>/gi)].length;
    if (openLabels > closedLabels) {
      const openAt = before.toLowerCase().lastIndexOf("<label");
      const closeAt = String(patchedHtml).toLowerCase().indexOf("</label", repaired.offset);
      if (openAt >= 0 && closeAt > repaired.offset) {
        const labelText = String(patchedHtml).slice(openAt, closeAt)
          .replace(/^<label\b[^>]*>/i, "")
          .replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").trim();
        if (nonempty(labelText)) named = true;
      }
    }
  }
  if (!named) return { ok: false, code: "html_control_accessible_name_still_missing" };
  return { ok: true, code: "html_control_accessible_name_verified" };
}

export function buildRepairTargetValidationCommand(targetPath, {
  findingCode, inlineScriptIndex, scriptModule, createFileOwnerPath,
  createFileReferenceSource, createFileReferenceIndex, createFileInlineStyleIndex, lane = "repair"
} = {}) {
  if (!isAllowedGithubNativeRepairTarget(targetPath, findingCode, lane)) return null;
  const extension = targetPath.slice(targetPath.lastIndexOf(".")).toLowerCase();
  if (extension === ".css") {
    if (findingCode === "css_structure_invalid") {
      const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
      return "node scripts/intelligence-css-structure-validator.mjs " + quote(targetPath);
    }
    const htmlOwner = typeof createFileOwnerPath === "string" && /\.html?$/i.test(createFileOwnerPath);
    if (findingCode !== "css_asset_target_missing" ||
        typeof createFileOwnerPath !== "string" ||
        !(htmlOwner || /\.css$/i.test(createFileOwnerPath)) ||
        typeof createFileReferenceSource !== "string" || !/\.css$/i.test(createFileReferenceSource) ||
        !Number.isSafeInteger(createFileReferenceIndex) || createFileReferenceIndex < 1 ||
        (htmlOwner
          ? !Number.isSafeInteger(createFileInlineStyleIndex) || createFileInlineStyleIndex < 1
          : createFileInlineStyleIndex !== undefined)) return null;
    const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
    return "node scripts/intelligence-css-create-file-validator.mjs " +
      [targetPath, createFileOwnerPath, createFileReferenceSource, createFileReferenceIndex,
        ...(Number.isSafeInteger(createFileInlineStyleIndex) ? [createFileInlineStyleIndex] : [])].map(quote).join(" ");
  }
  if (extension === ".html") {
    if (findingCode === "html_control_accessible_name_missing") return "node -e 'process.exit(0)'";
    if (findingCode !== "embedded_html_script_syntax_invalid" ||
        !Number.isSafeInteger(inlineScriptIndex) || inlineScriptIndex < 1 || typeof scriptModule !== "boolean") return null;
    return "node --experimental-vm-modules scripts/intelligence-html-inline-script-validator.mjs " +
      targetPath + " " + inlineScriptIndex + " " + (scriptModule ? "1" : "0");
  }
  if ([".mjs", ".js", ".cjs"].includes(extension)) return "node --check " + targetPath;
  if ([".jsx", ".ts", ".tsx"].includes(extension)) {
    return "node scripts/intelligence-typescript-syntax-validator.mjs " + targetPath;
  }
  if (extension === ".py") {
    return "python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); compile(p.read_text(encoding=\"utf-8\"), str(p), \"exec\")' " + targetPath;
  }
  if (extension === ".json") {
    return "node -e 'JSON.parse(require(\"node:fs\").readFileSync(process.argv[1], \"utf8\"))' " + targetPath;
  }
  if (extension === ".jsonc") {
    return "node --input-type=module -e 'import { readFileSync } from \"node:fs\"; import { parseJsoncSource } from \"./scripts/intelligence-jsonc-parser.mjs\"; parseJsoncSource(readFileSync(process.argv[1], \"utf8\"));' " + targetPath;
  }
  return null;
}

function missionHasFindingProvenance(mission, findingCode, targetPath) {
  return Array.isArray(mission?.findings) && mission.findings.some(finding =>
    finding?.targetPath === targetPath &&
    (finding?.code === findingCode || finding?.failureCode === findingCode)
  );
}

export function isBoundedGithubNativeRepairMission(mission) {
  const verification = mission?.diagnostic_verification;
  const targetPath = mission?.scope?.patch_target_path;
  const patchLane = mission?.scope?.patch_lane ?? "repair";
  const recoveryLane = patchLane === "control_plane_recovery";
  const laneValid = ["repair", "control_plane_recovery"].includes(patchLane);
  const targetPaths = Array.isArray(mission?.scope?.patch_target_paths)
    ? mission.scope.patch_target_paths : (typeof targetPath === "string" ? [targetPath] : []);
  const verifiedTargets = Array.isArray(verification?.targets) ? verification.targets : [{
    target_path: verification?.target_path, finding_code: verification?.finding_code
  }];
  const createEvidence = mission?.scope?.create_file_evidence;
  const cssImportCreate = verification?.finding_code === "css_asset_target_missing" &&
    verification?.reference_kind === "import" && createEvidence?.reference_kind === "import" &&
    createEvidence?.reference_tag === "css" && createEvidence?.reference_attribute === "import" &&
    /\.css$/i.test(String(targetPaths[0] || "")) &&
    /\.css$/i.test(String(verification?.reference_source || "")) &&
    (/\.css$/i.test(String(createEvidence?.owner_path || ""))
      ? createEvidence?.inline_style_index === undefined
      : /\.html?$/i.test(String(createEvidence?.owner_path || "")) &&
        Number.isSafeInteger(createEvidence?.inline_style_index) && createEvidence.inline_style_index >= 1);
  const scriptCreate = verification?.finding_code === "html_script_target_missing" &&
    createEvidence?.reference_tag === "script" && createEvidence?.reference_attribute === "src";
  const createFileEvidence = mission?.scope?.operation === "create_file" &&
    targetPaths.length === 1 && (scriptCreate || cssImportCreate) &&
    createEvidence?.owner_path === verification?.target_path &&
    createEvidence?.owner_sha256 === verification?.owner_sha256 &&
    createEvidence?.reference_source === verification?.reference_source &&
    createEvidence?.reference_index === verification?.reference_index &&
    createEvidence?.reference_kind === verification?.reference_kind &&
    createEvidence?.inline_style_index === verification?.inline_style_index &&
    verification?.referenced_target_path === targetPaths[0] &&
    /^[a-f0-9]{64}$/.test(String(verification?.owner_sha256 || "")) &&
    typeof verification?.reference_source === "string" &&
    Number.isSafeInteger(verification?.reference_index) && verification.reference_index >= 1 &&
    mission?.findings?.some(finding =>
      finding?.code === verification.finding_code && finding?.targetPath === verification.target_path &&
      finding?.referencedTargetPath === targetPaths[0] &&
      finding?.referenceSource === verification.reference_source &&
      finding?.referenceIndex === verification.reference_index &&
      (cssImportCreate
        ? finding?.referenceKind === "import" &&
          (finding?.inlineStyleIndex || undefined) === (verification?.inline_style_index || undefined)
        : finding?.referenceTag === "script" && finding?.referenceAttribute === "src")
    );
  const accessibleNameEvidence = verification?.finding_code === "html_control_accessible_name_missing" &&
    Number.isSafeInteger(verification?.control_index) && verification.control_index >= 1 &&
    ["input", "select", "textarea"].includes(verification?.control_tag) &&
    /^[a-f0-9]{64}$/.test(String(verification?.control_source_sha256 || "")) &&
    mission?.findings?.some(finding => {
      const control = Array.isArray(finding?.controlEvidence)
        ? finding.controlEvidence.find(item => item?.controlIndex === verification.control_index)
        : null;
      return finding?.code === "html_control_accessible_name_missing" &&
        finding?.targetPath === verification?.target_path &&
        control?.tag === verification.control_tag &&
        control?.sourceSha256 === verification.control_source_sha256 &&
        (control?.id || null) === (verification.control_id || null) &&
        (control?.type || null) === (verification.control_type || null) &&
        (control?.name || null) === (verification.control_name || null) &&
        (control?.placeholder || null) === (verification.control_placeholder || null);
    });
  const legacySingleEvidence = !Array.isArray(verification?.targets) && !createFileEvidence && targetPaths.length === 1 &&
    verification?.target_path === targetPaths[0] &&
    missionHasFindingProvenance(mission, verification?.finding_code, verification?.target_path) &&
    (verification?.finding_code !== "html_control_accessible_name_missing" ||
      (targetPaths.length === 1 && accessibleNameEvidence));
  const aiVerifiedFindingCodes = new Set([
    "critical_source_syntax_invalid", "repository_json_invalid",
    "relative_import_target_missing", "python_relative_import_target_missing",
    "python_absolute_import_target_missing", "embedded_html_script_syntax_invalid", "html_control_accessible_name_missing"
  ]);
  const isVerifiedGenericAiFinding = target =>
    verification?.verification_method === "same_sha_source_identity" &&
    target?.rule_id === undefined &&
    typeof target?.finding_code === "string" &&
    /^[a-z0-9_:-]{1,100}$/.test(target.finding_code) &&
    target.finding_code !== "unknown" &&
    missionHasFindingProvenance(mission, target.finding_code, target.target_path) &&
    mission.findings.some(finding =>
      finding?.targetPath === target.target_path &&
      (finding?.code === target.finding_code || finding?.failureCode === target.finding_code) &&
      ["low", "medium", "high", "critical"].includes(String(finding?.severity || "").toLowerCase()));
  const batchEvidenceValid = createFileEvidence || legacySingleEvidence || (
    verifiedTargets.length === targetPaths.length &&
    verifiedTargets.length >= 1 && verifiedTargets.length <= 240 &&
    verifiedTargets.every((target, index) => {
      const hasDeterministicRule = typeof target?.rule_id === "string" &&
        /^[a-z0-9-]{1,100}$/.test(target.rule_id) &&
        listDeterministicRepairRules().includes(target.rule_id) &&
        (target.rule_id === mission?.scope?.deterministic_rule_id ||
          (targetPaths.length === 1 && typeof mission?.scope?.deterministic_rule_id !== "string"));
      const isVerifiedAiFinding = target?.rule_id === undefined &&
        aiVerifiedFindingCodes.has(target?.finding_code);
      return target?.target_path === targetPaths[index] &&
        typeof target?.finding_code === "string" &&
        target.finding_code === verification?.finding_code &&
        (hasDeterministicRule || isVerifiedAiFinding || isVerifiedGenericAiFinding(target)) &&
        /^[a-f0-9]{64}$/.test(String(target?.source_sha256 || "")) &&
        missionHasFindingProvenance(mission, target.finding_code, target.target_path);
    })
  );
  return Boolean(mission && ["bounded_app_repair", "auto_classify"].includes(mission.mode) &&
    Array.isArray(mission.scope?.allowed_actions) &&
    mission.scope.allowed_actions.includes("propose_code_patch") &&
    verification?.status === "confirmed" &&
    /^[a-f0-9]{40}$/.test(String(mission.base_sha || "")) &&
    verification.base_sha === mission.base_sha &&
    /^[a-f0-9]{64}$/.test(String(verification.digest || "")) &&
    Array.isArray(targetPaths) && targetPaths.length >= 1 && targetPaths.length <= 240 &&
    new Set(targetPaths).size === targetPaths.length &&
    laneValid && (!recoveryLane || targetPaths.length === 1) &&
    targetPaths.every(path => isAllowedGithubNativeRepairTarget(path, verification?.finding_code, patchLane)) &&
    (verification?.finding_code !== "embedded_html_script_syntax_invalid" ||
      (targetPaths.length === 1 && Number.isSafeInteger(verification.inline_script_index) &&
       verification.inline_script_index >= 1 && /^[a-f0-9]{64}$/.test(String(verification.inline_script_sha256 || "")) &&
       typeof verification.script_module === "boolean" &&
       verifiedTargets.length === 1 && verifiedTargets[0]?.finding_code === "embedded_html_script_syntax_invalid" &&
       verifiedTargets[0]?.target_path === targetPaths[0] &&
       /^[a-f0-9]{64}$/.test(String(verifiedTargets[0]?.source_sha256 || "")))) &&
    batchEvidenceValid &&
    (!recoveryLane || (targetPaths.length === 1 && mission.ai_required === true &&
      mission.scope?.ai_patch_allowed === true && !createEvidence &&
      verification?.verification_method === "same_sha_source_identity" &&
      verifiedTargets.length === 1 && verifiedTargets[0]?.target_path === targetPaths[0] &&
      verifiedTargets[0]?.finding_code === verification?.finding_code &&
      /^[a-f0-9]{64}$/.test(String(verifiedTargets[0]?.source_sha256 || "")))) &&
    (targetPaths.length === 1 || typeof mission.scope?.deterministic_rule_id === "string" ||
      (mission.ai_required === true && mission.scope?.ai_patch_allowed === true &&
       verifiedTargets.every(target => target?.rule_id === undefined &&
         (aiVerifiedFindingCodes.has(target?.finding_code) || isVerifiedGenericAiFinding(target))))));
}

export function assertNoSymlinkPathComponents(root, relativePath, { allowMissingLeaf = false } = {}) {
  if (typeof relativePath !== "string" || !relativePath || relativePath.startsWith("/") ||
      relativePath.includes("\\") || relativePath.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("create_path_not_canonical");
  }
  const rootReal = realpathSync(root);
  const segments = relativePath.split("/");
  let current = rootReal;
  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index]);
    const leaf = index === segments.length - 1;
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (allowMissingLeaf && leaf && error?.code === "ENOENT") return current;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error("create_path_symlink_component");
    if (!leaf && !stat.isDirectory()) throw new Error("create_path_parent_not_directory");
    if (leaf && !allowMissingLeaf && !stat.isFile()) throw new Error("create_path_leaf_not_regular_file");
  }
  const parent = segments.length > 1 ? join(rootReal, ...segments.slice(0, -1)) : rootReal;
  const resolvedParent = realpathSync(parent);
  if (resolvedParent !== rootReal && !resolvedParent.startsWith(rootReal + sep)) {
    throw new Error("create_path_escapes_checkout");
  }
  return current;
}

export function inspectSafeCreateFileTargetPath(root, relativePath) {
  if (typeof relativePath !== "string" || !relativePath || relativePath.startsWith("/") ||
      relativePath.includes("\\") || relativePath.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("create_path_not_canonical");
  }
  const rootReal = realpathSync(root);
  const segments = relativePath.split("/");
  let current = rootReal;
  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index]);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      return join(current, ...segments.slice(index + 1));
    }
    if (stat.isSymbolicLink()) throw new Error("create_path_symlink_component");
    const leaf = index === segments.length - 1;
    if (!leaf && !stat.isDirectory()) throw new Error("create_path_parent_not_directory");
    if (leaf && !stat.isFile()) throw new Error("create_path_leaf_not_regular_file");
    const resolved = realpathSync(current);
    if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
      throw new Error("create_path_escapes_checkout");
    }
  }
  return current;
}

export function ensureSafeCreateFileParentDirectories(root, relativePath) {
  if (typeof relativePath !== "string" || !relativePath || relativePath.startsWith("/") ||
      relativePath.includes("\\") || relativePath.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("create_path_not_canonical");
  }
  const rootReal = realpathSync(root);
  const segments = relativePath.split("/");
  let current = rootReal;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try { mkdirSync(current, { mode: 0o755 }); }
      catch (createError) { if (createError?.code !== "EEXIST") throw createError; }
      stat = lstatSync(current);
    }
    if (stat.isSymbolicLink()) throw new Error("create_path_symlink_component");
    if (!stat.isDirectory()) throw new Error("create_path_parent_not_directory");
    const resolved = realpathSync(current);
    if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
      throw new Error("create_path_escapes_checkout");
    }
  }
  return assertNoSymlinkPathComponents(rootReal, relativePath, { allowMissingLeaf: true });
}

function safeTargetSource(workspace, targetPath) {
  if (!isAllowedPatchPath(targetPath)) throw new Error("target_path_not_allowlisted");
  const absolute = join(workspace, targetPath);
  const real = realpathSync(absolute);
  const stat = lstatSync(absolute);
  const root = realpathSync(workspace);
  if (!real.startsWith(root + sep) || !stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("target_must_be_regular_file_inside_worktree");
  }
  return readFileSync(real, "utf8");
}

function ensureSafeMissionStateDirectory(targetDir) {
  const root = realpathSync(process.cwd());
  const relativeDir = relative(root, targetDir);
  if (!relativeDir || relativeDir.startsWith("..") || relativeDir.includes("\\\\")) {
    throw new Error("mission_state_directory_outside_workspace");
  }
  let current = root;
  for (const segment of relativeDir.split(sep)) {
    if (!segment || segment === "." || segment === "..") throw new Error("mission_state_directory_not_canonical");
    current = join(current, segment);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try { mkdirSync(current, { mode: 0o755 }); }
      catch (createError) { if (createError?.code !== "EEXIST") throw createError; }
      stat = lstatSync(current);
    }
    if (stat.isSymbolicLink()) throw new Error("mission_state_symlink_component");
    if (!stat.isDirectory()) throw new Error("mission_state_parent_not_directory");
    const resolved = realpathSync(current);
    if (resolved !== root && !resolved.startsWith(root + sep)) throw new Error("mission_state_path_escapes_workspace");
  }
  return current;
}

function sameRepairProvenance(prior, outcome) {
  const priorPaths = Array.isArray(prior?.target_paths) ? [...prior.target_paths].sort() : [];
  const nextPaths = Array.isArray(outcome?.target_paths) ? [...outcome.target_paths].sort() : [];
  return Boolean(prior && outcome &&
    prior.branch === outcome.branch &&
    prior.branch_commit_sha === outcome.branch_commit_sha &&
    prior.base_ref === outcome.base_ref &&
    prior.head_repository === outcome.head_repository &&
    priorPaths.length > 0 && priorPaths.length === nextPaths.length &&
    priorPaths.every((path, index) => path === nextPaths[index]));
}

function missionTerminalOutcomeMatches(existing, outcome, status) {
  const prior = existing?.outcome;
  if (!prior || typeof prior !== "object" || Array.isArray(prior)) return false;
  if (status === "awaiting_merge") {
    return prior.proposal_created === true && outcome?.proposal_created === true &&
      sameRepairProvenance(prior, outcome) &&
      prior.pr_number === outcome.pr_number && prior.pr_url === outcome.pr_url;
  }
  if (status === "review_required") {
    return prior.manual_review_required === true && outcome?.manual_review_required === true &&
      sameRepairProvenance(prior, outcome) &&
      prior.error === outcome.error && prior.review_reason === outcome.review_reason;
  }
  if (status === "completed" && outcome?.repair_merged === true) {
    return prior.success === true && prior.repair_merged === true &&
      sameRepairProvenance(prior, outcome) &&
      prior.pr_number === outcome.pr_number;
  }
  return prior.success === (status === "completed") &&
    String(prior.error || "") === String(outcome?.error || "") &&
    (status !== "completed" || prior.repair_merged !== true);
}

function moveMissionState(entry, status, outcome) {
  const directories = {
    awaiting_merge: GITHUB_NATIVE_AWAITING_MERGE_DIR,
    completed: GITHUB_NATIVE_COMPLETED_DIR,
    failed: GITHUB_NATIVE_FAILED_DIR,
    review_required: GITHUB_NATIVE_REVIEW_REQUIRED_DIR
  };
  const targetDir = directories[status];
  if (!targetDir) throw new Error("invalid_repair_mission_state");
  const safeTargetDir = ensureSafeMissionStateDirectory(targetDir);
  const destination = join(safeTargetDir, entry.name);
  let destinationStat;
  try { destinationStat = lstatSync(destination); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
  // Never follow or replace a symlink/non-regular destination. A pre-existing
  // record is idempotent only when its outcome proves the same transition.
  if (destinationStat) {
    if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
      throw new Error("mission_terminal_destination_not_regular");
    }
    let existing;
    try { existing = JSON.parse(readFileSync(destination, "utf8")); }
    catch { throw new Error("mission_terminal_destination_unreadable"); }
    if (!existing || typeof existing !== "object" || Array.isArray(existing) ||
        existing.id !== entry.mission?.id || existing.status !== status ||
        existing.base_sha !== entry.mission?.base_sha ||
        !missionTerminalOutcomeMatches(existing, outcome, status)) {
      throw new Error("mission_terminal_destination_conflict");
    }
    if (entry.path !== destination) {
      let sourceStat;
      try { sourceStat = lstatSync(entry.path); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (sourceStat) {
        if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new Error("mission_source_not_regular");
        rmSync(entry.path);
      }
    }
    return;
  }
  const temporaryPath = destination + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporaryPath, JSON.stringify({
      ...entry.mission, status, outcome
    }, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, destination);
  } finally {
    if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
  }
  // The terminal record is durable before the queued copy is retired.
  if (entry.path !== destination) {
    let sourceStat;
    try { sourceStat = lstatSync(entry.path); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    if (sourceStat) {
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new Error("mission_source_not_regular");
      rmSync(entry.path);
    }
  }
}

function finishMission(entry, outcome) {
  // A created PR is not a completed repair. Keep it awaiting authoritative
  // GitHub merge confirmation, whether auto-merge is enabled or not.
  if (outcome.success === true && outcome.proposal_created === true) {
    outcome = {
      ...outcome,
      repair_status: outcome.auto_merge_queued === true ? "awaiting_merge" : "pr_created_pending_merge",
      repair_merged: false
    };
    moveMissionState(entry, "awaiting_merge", outcome);
    return;
  }
  moveMissionState(entry, outcome.success === true ? "completed" : "failed", outcome);
}

function persistQueuedMission(entry, mission) {
  const temporaryPath = entry.path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporaryPath, JSON.stringify({ ...mission, status: "queued" }, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, entry.path);
  } finally {
    if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
  }
}

function persistAwaitingMergeMission(entry, mission) {
  const temporaryPath = entry.path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporaryPath, JSON.stringify({ ...mission, status: "awaiting_merge" }, null, 2) + "\n", { flag: "wx" });
    renameSync(temporaryPath, entry.path);
  } finally {
    if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
  }
}

export function parseVerifiedRepairPullRequestUrl(value) {
  const url = String(value || "").trim();
  const match = url.match(/^https:\/\/github\.com\/Mehranmsh\/mehranmsh\.github\.io\/pull\/([1-9][0-9]*)\/?$/);
  if (!match) throw new Error("pull_request_url_unverified");
  const number = Number(match[1]);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("pull_request_url_unverified");
  return { url: "https://github.com/Mehranmsh/mehranmsh.github.io/pull/" + number, number };
}

export function selectVerifiedExistingRepairPullRequest(stdout, expectedHeadBranch, expectedHeadSha = "") {
  let listed;
  try { listed = JSON.parse(String(stdout || "[]")); }
  catch { throw new Error("pull_request_lookup_unverified"); }
  if (!Array.isArray(listed)) throw new Error("pull_request_lookup_unverified");
  if (listed.length === 0) return null;
  // More than one result is ambiguous: never choose an arbitrary PR and risk
  // treating another repair's proposal as this mission's durable checkpoint.
  if (listed.length !== 1 || typeof expectedHeadBranch !== "string" || !expectedHeadBranch) {
    throw new Error("pull_request_lookup_ambiguous");
  }
  const candidate = listed[0];
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate) ||
      candidate.headRefName !== expectedHeadBranch || candidate.baseRefName !== "main" ||
      (expectedHeadSha && (!/^[a-f0-9]{40}$/.test(expectedHeadSha) || candidate.headRefOid !== expectedHeadSha)) ||
      !["OPEN", "CLOSED", "MERGED"].includes(String(candidate.state || "").toUpperCase())) {
    throw new Error("pull_request_lookup_unverified");
  }
  const verified = parseVerifiedRepairPullRequestUrl(candidate.url);
  if (candidate.number !== verified.number) throw new Error("pull_request_lookup_unverified");
  return verified;
}

function createOrFindRepairPullRequest({ branch, missionId, baseSha, summary, targetPaths, aiRequired, testsPassed, expectedHeadSha }) {
  const existing = run("gh", ["pr", "list", "--repo", REPOSITORY, "--head", REPOSITORY.split("/")[0] + ":" + branch,
    "--state", "all", "--json", "url,number,headRefName,headRefOid,baseRefName,state"], { timeout: 60000 });
  const found = selectVerifiedExistingRepairPullRequest(existing.stdout, branch, expectedHeadSha);
  let pr = found;
  if (!pr) {
    const body = [
      "## GitHub-native " + (aiRequired ? "AI-assisted bounded repair" : "deterministic repair"),
      "", summary, "",
      "- Mission: \`" + missionId + "\`",
      "- Immutable base: \`" + baseSha + "\`",
      "- Targets: " + targetPaths.map(path => "\`" + path + "\`").join(", "),
      "- Repair route: \`" + (aiRequired ? "worker_ai_assisted_quota_gated" : "deterministic_no_ai") + "\`",
      "- Isolated validation: " + testsPassed + " passed, 0 failed",
      "- D1: not used; AI: " + (aiRequired ? "used for a complex bounded patch" : "not used"),
      "",
      "This PR was generated from a validated, allowlisted patch. Auto-merge is disabled; merge requires independent review and required GitHub checks."
    ].join("\n");
    const created = run("gh", ["pr", "create", "--repo", REPOSITORY, "--base", "main",
      "--head", branch, "--title", "[INTELLIGENCE] " + summary.slice(0, 110),
      "--body", body], { timeout: 60000 });
    pr = parseVerifiedRepairPullRequestUrl(created.stdout);
  }
  return pr.url;
}

function validateRepairCheckpoint(entry, checkpoint) {
  const safeId = String(entry.mission?.id || "").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
  const expectedBranch = "intelligence/github-native-" + safeId;
  if (!checkpoint || !["branch_push_pending", "branch_pushed"].includes(checkpoint.status) ||
      typeof checkpoint.branch !== "string" || checkpoint.branch !== expectedBranch ||
      !/^intelligence\/github-native-[a-z0-9-]{1,48}$/.test(checkpoint.branch) ||
      !/^[a-f0-9]{40}$/.test(String(checkpoint.base_sha || "")) ||
      (typeof entry.mission?.base_sha === "string" && checkpoint.base_sha !== entry.mission.base_sha) ||
      !/^[a-f0-9]{40}$/.test(String(checkpoint.branch_commit_sha || "")) ||
      !Array.isArray(checkpoint.target_paths) || checkpoint.target_paths.length < 1 ||
      checkpoint.target_paths.length > 240 ||
      !checkpoint.target_paths.every(path => isAllowedGithubNativeRepairTarget(path, entry.mission?.diagnostic_verification?.finding_code, entry.mission?.scope?.patch_lane)) ||
      (Array.isArray(entry.mission?.scope?.patch_target_paths) &&
        (checkpoint.target_paths.length !== entry.mission.scope.patch_target_paths.length ||
         checkpoint.target_paths.some((path, index) => path !== entry.mission.scope.patch_target_paths[index]))) ||
      (typeof entry.mission?.scope?.patch_target_path === "string" &&
        (checkpoint.target_paths.length !== 1 || checkpoint.target_paths[0] !== entry.mission.scope.patch_target_path)) ||
      typeof checkpoint.summary !== "string" || !checkpoint.summary ||
      !Number.isSafeInteger(checkpoint.tests_passed) || checkpoint.tests_passed < 1) {
    throw new Error("repair_checkpoint_invalid");
  }
  if (checkpoint.test_summary !== undefined) {
    const evidence = checkpoint.test_summary;
    const counters = ["total", "suites", "passed", "failed", "cancelled", "skipped", "todo"];
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
        counters.some(key => !Number.isSafeInteger(evidence[key]) || evidence[key] < 0) ||
        evidence.total !== evidence.passed + evidence.failed + evidence.cancelled + evidence.skipped + evidence.todo ||
        evidence.passed !== checkpoint.tests_passed || evidence.total < 1 ||
        evidence.failed !== 0 || evidence.cancelled !== 0 || evidence.skipped !== 0 || evidence.todo !== 0) {
      throw new Error("repair_checkpoint_test_evidence_invalid");
    }
  }
  return checkpoint;
}

export function isStaleQueuedRepairMission(mission, baseSha) {
  return isBoundedGithubNativeRepairMission(mission) &&
    !["branch_push_pending", "branch_pushed"].includes(mission?.repair_checkpoint?.status) &&
    mission.base_sha !== baseSha;
}

export function quarantineConflictingRepairPush(entry, remoteSha) {
  const checkpoint = validateRepairCheckpoint(entry, entry.mission?.repair_checkpoint);
  const observedSha = String(remoteSha || "").trim().toLowerCase();
  if (checkpoint.status !== "branch_push_pending" || !/^[a-f0-9]{40}$/.test(observedSha) ||
      observedSha === checkpoint.branch_commit_sha) {
    throw new Error("repair_push_conflict_not_confirmed");
  }
  const outcome = {
    success: false,
    repair_status: "manual_review_required",
    repair_merged: false,
    error: "repair_branch_commit_sha_conflict",
    expected_branch_commit_sha: checkpoint.branch_commit_sha,
    observed_remote_sha: observedSha,
    branch: checkpoint.branch,
    target_paths: checkpoint.target_paths,
    failed_at: new Date().toISOString()
  };
  moveMissionState(entry, "failed", outcome);
  return outcome;
}

export function extractRemoteBranchSha(output) {
  const text = String(output || "").trim();
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  if (lines.length !== 1) throw new Error("remote_branch_lookup_unverified");
  const match = lines[0].trim().match(/^([a-f0-9]{40})\s+(refs\/heads\/[A-Za-z0-9._/-]+)$/);
  if (!match) throw new Error("remote_branch_lookup_unverified");
  return match[1];
}

export function reconcilePendingRepairPush(entry, remoteSha) {
  const checkpoint = validateRepairCheckpoint(entry, entry.mission?.repair_checkpoint);
  if (checkpoint.status !== "branch_push_pending") return "not_pending";
  const observedSha = String(remoteSha || "").trim().toLowerCase();
  if (!observedSha) {
    delete entry.mission.repair_checkpoint;
    return "remote_branch_absent";
  }
  if (observedSha !== checkpoint.branch_commit_sha) return "remote_branch_sha_mismatch";
  checkpoint.status = "branch_pushed";
  return "push_confirmed";
}

export function validateRepairCommitEvidence({ baseSha, commitSha, parentShas, changedPaths, changeStatuses, targetPaths } = {}) {
  const expected = Array.isArray(targetPaths) ? [...targetPaths] : [];
  const changed = Array.isArray(changedPaths) ? [...changedPaths] : [];
  const statuses = Array.isArray(changeStatuses) ? [...changeStatuses] : [];
  if (!/^[a-f0-9]{40}$/.test(String(baseSha || "")) ||
      !/^[a-f0-9]{40}$/.test(String(commitSha || "")) || commitSha === baseSha ||
      !Array.isArray(parentShas) || parentShas.length !== 1 ||
      parentShas[0] !== baseSha ||
      expected.length < 1 || expected.length > 240 ||
      new Set(expected).size !== expected.length ||
      changed.length !== expected.length ||
      new Set(changed).size !== changed.length ||
      statuses.length !== changed.length ||
      !statuses.every(status => status === "M" || status === "A")) return false;
  const sort = values => [...values].sort();
  return sort(changed).every((path, index) => path === sort(expected)[index]);
}

function verifyRemoteRepairCommit(checkpoint) {
  run("git", ["fetch", "--no-tags", "--depth=2", "origin", "refs/heads/" + checkpoint.branch], { timeout: 120000 });
  const commit = run("git", ["rev-list", "--parents", "-n", "1", "FETCH_HEAD"], { timeout: 30000 }).stdout.trim().split(/\s+/);
  const commitSha = commit[0] || "";
  const parentShas = commit.slice(1);
  const changeRecords = run("git", ["diff-tree", "--no-commit-id", "--name-status", "--no-renames", "-r",
    parentShas[0] || checkpoint.base_sha, commitSha], { timeout: 30000 }).stdout
    .split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .map(line => line.split(/\s+/));
  const changeStatuses = changeRecords.map(record => record[0] || "");
  const changedPaths = changeRecords.map(record => record[1] || "");
  if (commitSha !== checkpoint.branch_commit_sha ||
      !validateRepairCommitEvidence({
        baseSha: checkpoint.base_sha, commitSha, parentShas,
        changedPaths, changeStatuses, targetPaths: checkpoint.target_paths
      })) throw new Error("repair_commit_provenance_invalid");
  return true;
}

function resumePushedRepairMission(entry) {
  const checkpoint = validateRepairCheckpoint(entry, entry.mission?.repair_checkpoint);
  if (checkpoint.status !== "branch_pushed") throw new Error("repair_checkpoint_not_pushed");
  const remote = run("git", ["ls-remote", "origin", "refs/heads/" + checkpoint.branch], { timeout: 60000 });
  const observedRemoteSha = extractRemoteBranchSha(remote.stdout);
  if (observedRemoteSha !== checkpoint.branch_commit_sha) {
    throw new Error("repair_branch_commit_sha_mismatch");
  }
  verifyRemoteRepairCommit(checkpoint);
  const prUrl = createOrFindRepairPullRequest({
    branch: checkpoint.branch, missionId: entry.mission.id,
    baseSha: checkpoint.base_sha, summary: checkpoint.summary,
    targetPaths: checkpoint.target_paths, aiRequired: checkpoint.ai_required === true,
    testsPassed: checkpoint.tests_passed, expectedHeadSha: checkpoint.branch_commit_sha
  });
  const outcome = {
    success: true, proposal_created: true, mission_id: entry.mission.id,
    mode: checkpoint.ai_required ? "github_native_ai_repair" : "github_native_deterministic_repair",
    d1_required: false, ai_required: checkpoint.ai_required === true,
    target_path: checkpoint.target_paths[0], target_paths: checkpoint.target_paths,
    branch: checkpoint.branch, branch_commit_sha: checkpoint.branch_commit_sha,
    base_ref: "main", head_repository: REPOSITORY,
    base_sha: checkpoint.base_sha, pr_url: prUrl,
    pr_number: Number(prUrl.match(/\/pull\/(\d+)/)?.[1] || 0),
    isolated_tests: checkpoint.test_summary ? { ...checkpoint.test_summary } : { passed: checkpoint.tests_passed, failed: 0 },
    auto_merge_queued: false, repair_status: "pr_created_pending_merge",
    repair_merged: false, run_id: String(checkpoint.run_id || "").slice(0, 40),
    started_at: checkpoint.started_at, finished_at: new Date().toISOString(),
    recovered_after_branch_push: true
  };
  delete entry.mission.repair_checkpoint;
  finishMission(entry, outcome);
  return outcome;
}

/**
 * Reconcile queued PRs against GitHub's authoritative merge state.
 * Lookup failures are non-terminal: the mission remains awaiting_merge.
 */
function expectedTestAuthoringTargetPath(sourcePath) {
  if (typeof sourcePath !== "string" || sourcePath.startsWith("/") ||
      sourcePath.split("/").some(part => !part || part === "." || part === "..")) return null;
  if (/^(?:ai-singer|engine)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.py$/.test(sourcePath)) {
    const parts = sourcePath.split("/");
    const filename = parts.pop().replace(/-/g, "_").replace(/\.py$/i, "");
    return [...parts, "test_" + filename + ".py"].join("/");
  }
  if (/^scripts\/[A-Za-z0-9_-]+\.mjs$/i.test(sourcePath)) {
    return sourcePath.replace(/\.mjs$/i, ".test.mjs");
  }
  return null;
}

function isSelfEvolutionTestAuthoringMission(mission) {
  return mission?.source === "github_native_self_evolution_test_authoring" ||
    mission?.mode === "bounded_test_authoring" || mission?.scope?.lane === "test_authoring";
}

function reconcileTestAuthoringAwaitingMergeMission(entry, mission, pr, normalizedState) {
  const outcome = mission.outcome || {};
  const number = Number(outcome.pr_number);
  const sourcePath = String(mission.scope?.source_target_path || outcome.source_path || "");
  const targetPath = String(mission.scope?.test_target_path || outcome.target_path || "");
  const baseSha = String(mission.base_sha || outcome.base_sha || "").toLowerCase();
  const missionId = String(mission.id || "");
  const expectedBranch = missionId.startsWith("evolution-")
    ? "intelligence/github-native-evolution-" + missionId.slice("evolution-".length)
    : "";
  const expectedUrl = Number.isSafeInteger(number) && number > 0
    ? "https://github.com/" + REPOSITORY + "/pull/" + number
    : "";
  const expectedHeadSha = String(outcome.branch_commit_sha || outcome.head_sha || "").toLowerCase();
  const actualPaths = Array.isArray(pr?.files)
    ? pr.files.map(file => typeof file === "string" ? file : file?.path)
      .filter(path => typeof path === "string").sort()
    : [];
  const expectedTarget = expectedTestAuthoringTargetPath(sourcePath);
  const valid = Number.isSafeInteger(number) && number > 0 &&
    /^[a-f0-9]{40}$/.test(baseSha) && outcome.base_sha === baseSha &&
    expectedTarget === targetPath && outcome.source_path === sourcePath &&
    outcome.target_path === targetPath && outcome.pr_url === expectedUrl &&
    pr?.url === expectedUrl && pr?.baseRefName === "main" &&
    String(pr?.baseRefOid || "").toLowerCase() === baseSha &&
    pr?.headRepository?.nameWithOwner === REPOSITORY &&
    (pr?.author?.login === REPOSITORY.split("/")[0] || pr?.author?.login === "github-actions[bot]") &&
    expectedBranch !== "" && pr?.headRefName === expectedBranch &&
    /^[a-f0-9]{40}$/.test(String(pr?.headRefOid || "").toLowerCase()) &&
    (!expectedHeadSha || expectedHeadSha === String(pr.headRefOid).toLowerCase()) &&
    (!outcome.branch || outcome.branch === pr.headRefName) &&
    (!outcome.head_repository || outcome.head_repository === REPOSITORY) &&
    (!outcome.base_ref || outcome.base_ref === "main") &&
    (!Array.isArray(outcome.target_paths) ||
      (outcome.target_paths.length === 1 && outcome.target_paths[0] === targetPath)) &&
    actualPaths.length === 1 && actualPaths[0] === targetPath;
  if (!valid) {
    moveMissionState(entry, "review_required", {
      ...outcome, success: false, manual_review_required: true,
      authoring_status: "manual_review_required",
      error: "test_authoring_pull_request_provenance_mismatch",
      review_reason: "The test-authoring PR, branch, base SHA, repository, author, or single generated-test path does not match its durable mission."
    });
    return { status: "review_required" };
  }

  const boundOutcome = {
    ...outcome,
    branch_commit_sha: String(pr.headRefOid).toLowerCase(),
    branch: pr.headRefName,
    head_repository: REPOSITORY,
    base_ref: "main",
    target_paths: [targetPath]
  };
  if (normalizedState === "merged" || (typeof pr.mergedAt === "string" && pr.mergedAt.length > 0)) {
    moveMissionState(entry, "completed", {
      ...boundOutcome, success: true, authoring_status: "merged",
      authoring_merged: true, merged_at: pr.mergedAt || new Date().toISOString()
    });
    return { status: "completed" };
  }
  if (normalizedState === "closed") {
    moveMissionState(entry, "failed", {
      ...boundOutcome, success: false, authoring_status: "closed_unmerged",
      authoring_merged: false, error: "test_authoring_pull_request_closed_without_merge"
    });
    return { status: "failed" };
  }
  mission.outcome = boundOutcome;
  persistAwaitingMergeMission(entry, mission);
  return { status: "still_open" };
}

/**
 * Reconcile queued PRs against GitHub's authoritative merge state.
 * Lookup failures are non-terminal: the mission remains awaiting_merge.
 */
export function reconcileAwaitingMergeMissions({ lookupPullRequest } = {}) {
  const lookup = lookupPullRequest || (number => {
    const result = run("gh", ["pr", "view", String(number), "--repo", REPOSITORY,
      "--json", "state,mergedAt,url,headRefOid,headRefName,baseRefName,baseRefOid,headRepository,author,files"], { allowFailure: true, timeout: 60000 });
    if (result.error || result.status !== 0) throw new Error("pull_request_state_unavailable");
    return JSON.parse(result.stdout || "{}");
  });
  const entries = listGithubNativeMissions("awaiting_merge");
  const summary = { checked: 0, completed: 0, failed: 0, still_open: 0, deferred_test_authoring: 0, unavailable: 0 };
  const testAuthoringSummary = { checked: 0, completed: 0, failed: 0, still_open: 0 };
  let manualReviewRequired = 0;
  for (const entry of entries) {
    const mission = entry.mission || {};
    const outcome = mission.outcome || {};
    const isTestAuthoring = isSelfEvolutionTestAuthoringMission(mission);
    const number = Number(outcome.pr_number);
    if (!Number.isSafeInteger(number) || number < 1) {
      moveMissionState(entry, "review_required", {
        ...outcome, success: false, manual_review_required: true,
        repair_status: "manual_review_required",
        error: "pull_request_number_missing_or_invalid",
        review_reason: "The repair proposal has no verifiable pull request number."
      });
      manualReviewRequired += 1;
      continue;
    }
    let pr;
    try {
      pr = lookup(number);
    } catch (error) {
      summary.unavailable += 1;
      mission.pr_lookup_failures = Math.min(100, (Number.isSafeInteger(mission.pr_lookup_failures) ? mission.pr_lookup_failures : 0) + 1);
      mission.last_pr_lookup_error = String(error?.message || error).slice(0, 160);
      mission.last_pr_lookup_at = new Date().toISOString();
      if (mission.pr_lookup_failures >= 3) {
        moveMissionState(entry, "review_required", {
          ...outcome, success: false, manual_review_required: true,
          repair_status: "manual_review_required",
          error: "pull_request_lookup_repeatedly_unavailable",
          review_reason: "GitHub could not verify this PR after three reconciliation attempts.",
          pr_lookup_failures: mission.pr_lookup_failures,
          last_pr_lookup_error: mission.last_pr_lookup_error
        });
        manualReviewRequired += 1;
      } else {
        persistAwaitingMergeMission(entry, mission);
      }
      continue;
    }
    const normalizedState = String(pr?.state || "").toLowerCase();
    if (!pr || !["open", "closed", "merged"].includes(normalizedState)) {
      moveMissionState(entry, "review_required", {
        ...outcome, success: false, manual_review_required: true,
        repair_status: "manual_review_required",
        error: "pull_request_state_invalid",
        review_reason: "GitHub returned a PR record without a recognized state."
      });
      manualReviewRequired += 1;
      continue;
    }
    if (isTestAuthoring) {
      testAuthoringSummary.checked += 1;
      summary.checked += 1;
      const reconciled = reconcileTestAuthoringAwaitingMergeMission(entry, mission, pr, normalizedState);
      if (reconciled.status === "completed") {
        summary.completed += 1;
        testAuthoringSummary.completed += 1;
      } else if (reconciled.status === "failed") {
        summary.failed += 1;
        testAuthoringSummary.failed += 1;
      } else if (reconciled.status === "still_open") {
        summary.still_open += 1;
        testAuthoringSummary.still_open += 1;
      } else {
        manualReviewRequired += 1;
      }
      continue;
    }
    const expectedSha = String(outcome.branch_commit_sha || "").toLowerCase();
    if (!pr || !["open", "closed", "merged"].includes(normalizedState)) {
      moveMissionState(entry, "review_required", {
        ...outcome, success: false, manual_review_required: true,
        repair_status: "manual_review_required",
        error: "pull_request_state_invalid",
        review_reason: "GitHub returned a PR record without a recognized state."
      });
      manualReviewRequired += 1;
      continue;
    }
    pr = { ...pr, state: normalizedState };
    const expectedSha = String(outcome.branch_commit_sha || "").toLowerCase();
    const expectedBranch = String(outcome.branch || "");
    const expectedPaths = Array.isArray(outcome.target_paths) ? [...outcome.target_paths].sort() : [];
    const actualPaths = Array.isArray(pr.files)
      ? pr.files.map(file => typeof file === "string" ? file : file?.path).filter(path => typeof path === "string").sort()
      : [];
    if (!/^[a-f0-9]{40}$/.test(expectedSha) ||
        !/^intelligence\/github-native-[a-z0-9-]{1,48}$/.test(expectedBranch) ||
        outcome.base_ref !== "main" || outcome.head_repository !== REPOSITORY ||
        pr.headRepository?.nameWithOwner !== REPOSITORY || pr.headRefOid !== expectedSha || pr.headRefName !== expectedBranch ||
        pr.baseRefName !== "main" || expectedPaths.length < 1 ||
        actualPaths.length !== expectedPaths.length ||
        actualPaths.some((path, index) => path !== expectedPaths[index])) {
      moveMissionState(entry, "review_required", {
        ...outcome, success: false, manual_review_required: true,
        repair_status: "manual_review_required",
        error: "pull_request_provenance_mismatch",
        review_reason: "The PR identity, branch SHA, base branch, repository, or changed paths do not match the repair mission."
      });
      manualReviewRequired += 1;
      continue;
    }
    summary.checked += 1;
    if (pr.merged === true || (typeof pr.mergedAt === "string" && pr.mergedAt.length > 0)) {
      const mergedOutcome = {
        ...outcome, success: true, repair_status: "merged", repair_merged: true,
        merged_at: pr.mergedAt || new Date().toISOString()
      };
      moveMissionState(entry, "completed", mergedOutcome);
      summary.completed += 1;
    } else if (pr.state === "closed") {
      const failedOutcome = {
        ...outcome, success: false, repair_status: "closed_unmerged",
        repair_merged: false, error: "pull_request_closed_without_merge"
      };
      moveMissionState(entry, "failed", failedOutcome);
      summary.failed += 1;
    } else {
      summary.still_open += 1;
    }
  }
  return {
    ...summary,
    ...(testAuthoringSummary.checked ? {
      test_authoring_checked: testAuthoringSummary.checked,
      test_authoring_completed: testAuthoringSummary.completed,
      test_authoring_failed: testAuthoringSummary.failed,
      test_authoring_still_open: testAuthoringSummary.still_open
    } : {}),
    ...(manualReviewRequired ? { manual_review_required: manualReviewRequired } : {})
  };
}

export function isGithubNativeRepairMissionDue(mission, now = Date.now()) {
  const retryAt = Date.parse(String(mission?.retry_after || ""));
  return !Number.isFinite(retryAt) || retryAt <= now;
}

export function prioritizeGithubNativeRepairCandidates(entries = [], now = Date.now()) {
  return entries.filter(entry => isGithubNativeRepairMissionDue(entry?.mission, now))
    .sort((left, right) => {
      const leftAI = left?.mission?.ai_required === true || left?.mission?.scope?.ai_patch_allowed === true;
      const rightAI = right?.mission?.ai_required === true || right?.mission?.scope?.ai_patch_allowed === true;
      if (leftAI !== rightAI) return leftAI ? 1 : -1;
      const leftCreated = Date.parse(String(left?.mission?.created_at || ""));
      const rightCreated = Date.parse(String(right?.mission?.created_at || ""));
      return (Number.isFinite(leftCreated) ? leftCreated : 0) -
        (Number.isFinite(rightCreated) ? rightCreated : 0);
    });
}

export function hasQueuedGithubNativeRepairMission() {
  return listGithubNativeMissions("queued").some(entry => {
    const mission = entry.mission;
    if (!isGithubNativeRepairMissionDue(mission)) return false;
    if (["branch_push_pending", "branch_pushed"].includes(mission?.repair_checkpoint?.status)) return true;
    if (!isBoundedGithubNativeRepairMission(mission)) return false;
    const targetPaths = Array.isArray(mission.scope?.patch_target_paths)
      ? mission.scope.patch_target_paths : [mission.scope?.patch_target_path];
    return targetPaths.length >= 1 && targetPaths.length <= 240 &&
      targetPaths.every(path => isAllowedGithubNativeRepairTarget(path, mission.diagnostic_verification?.finding_code, mission.scope?.patch_lane));
  });
}

export async function executeNextGithubNativeRepair({ baseSha, runId = "" } = {}) {
  if (/^[a-f0-9]{40}$/.test(String(baseSha || ""))) {
    const staleMissions = listGithubNativeMissions("queued").filter(entry =>
      isStaleQueuedRepairMission(entry.mission, baseSha));
    for (const entry of staleMissions) {
      moveMissionState(entry, "failed", {
        success: false, error: "stale_mission_base_sha",
        stale_against_base_sha: baseSha, failed_at: new Date().toISOString()
      });
    }
  }
  const queuedEntries = listGithubNativeMissions("queued");
  // A checkpoint that cannot be reconciled in this run must not block
  // independent queued repairs. Skip only that mission for this invocation;
  // its durable state remains available to the next scheduled recovery run.
  const deferredCheckpointMissionIds = new Set(queuedEntries
    .filter(entry => ["branch_push_pending", "branch_pushed"].includes(entry.mission?.repair_checkpoint?.status) &&
      !isGithubNativeRepairMissionDue(entry.mission))
    .map(entry => String(entry.mission?.id)));
  const checkpointEntry = queuedEntries.find(entry =>
    isGithubNativeRepairMissionDue(entry.mission) &&
    ["branch_push_pending", "branch_pushed"].includes(entry.mission?.repair_checkpoint?.status));
  if (checkpointEntry) {
    try {
      if (checkpointEntry.mission.repair_checkpoint.status === "branch_push_pending") {
        validateRepairCheckpoint(checkpointEntry, checkpointEntry.mission.repair_checkpoint);
        const remote = run("git", ["ls-remote", "origin", "refs/heads/" + checkpointEntry.mission.repair_checkpoint.branch],
          { timeout: 60000 });
        const remoteSha = extractRemoteBranchSha(remote.stdout);
        const recovery = reconcilePendingRepairPush(checkpointEntry, remoteSha);
        if (recovery === "remote_branch_sha_mismatch") {
          const conflict = quarantineConflictingRepairPush(checkpointEntry,
            extractRemoteBranchSha(remote.stdout));
          return { ...conflict, mission_id: checkpointEntry.mission.id, skipped: true };
        }
        persistQueuedMission(checkpointEntry, checkpointEntry.mission);
        if (recovery === "remote_branch_absent") {
          const attempts = Math.min(20, (Number.isSafeInteger(checkpointEntry.mission.checkpoint_recovery_attempts)
            ? checkpointEntry.mission.checkpoint_recovery_attempts : 0) + 1);
          checkpointEntry.mission.checkpoint_recovery_attempts = attempts;
          checkpointEntry.mission.retry_after = new Date(Date.now() + 5 * 60 * 1000).toISOString();
          checkpointEntry.mission.last_checkpoint_recovery_error = "remote_branch_absent";
          persistQueuedMission(checkpointEntry, checkpointEntry.mission);
          deferredCheckpointMissionIds.add(String(checkpointEntry.mission.id));
        } else {
          return resumePushedRepairMission(checkpointEntry);
        }
      } else {
        return resumePushedRepairMission(checkpointEntry);
      }
    } catch (error) {
      const attempts = Math.min(20, (Number.isSafeInteger(checkpointEntry.mission.checkpoint_recovery_attempts)
        ? checkpointEntry.mission.checkpoint_recovery_attempts : 0) + 1);
      checkpointEntry.mission.checkpoint_recovery_attempts = attempts;
      checkpointEntry.mission.retry_after = new Date(Date.now() + Math.min(30 * 60 * 1000,
        60 * 1000 * (2 ** Math.min(attempts - 1, 5)))).toISOString();
      checkpointEntry.mission.last_checkpoint_recovery_error =
        String(error?.code || error?.message || "checkpoint_recovery_unavailable").slice(0, 120);
      try { persistQueuedMission(checkpointEntry, checkpointEntry.mission); } catch {}
      deferredCheckpointMissionIds.add(String(checkpointEntry.mission.id));
    }
  }
  const boundedCandidates = queuedEntries
    .filter(entry => !deferredCheckpointMissionIds.has(String(entry.mission?.id)) &&
      isBoundedGithubNativeRepairMission(entry.mission) &&
      (Array.isArray(entry.mission.scope?.patch_target_paths)
        ? entry.mission.scope.patch_target_paths.length >= 1 && entry.mission.scope.patch_target_paths.length <= 240 && entry.mission.scope.patch_target_paths.every(path => isAllowedGithubNativeRepairTarget(path, entry.mission.diagnostic_verification?.finding_code, entry.mission.scope?.patch_lane))
        : isAllowedGithubNativeRepairTarget(entry.mission.scope?.patch_target_path, entry.mission.diagnostic_verification?.finding_code, entry.mission.scope?.patch_lane)));
  // Stale bounded missions have already been retired; only current-base
  // executable repair missions can remain eligible here.
  const currentBaseCandidates = boundedCandidates.filter(entry => entry.mission.base_sha === baseSha);
  const candidates = prioritizeGithubNativeRepairCandidates(
    currentBaseCandidates.length ? currentBaseCandidates : boundedCandidates);
  if (!candidates.length) {
    const deferredMissions = boundedCandidates.filter(entry =>
      !isGithubNativeRepairMissionDue(entry.mission)).length;
    return {
      success: true, skipped: true,
      reason: deferredMissions ? "all_bounded_repair_missions_deferred" : "no_bounded_repair_mission",
      ...(deferredMissions ? { deferred_missions: deferredMissions } : {})
    };
  }

  const entry = candidates[0];
  const mission = entry.mission;
  const startedAt = new Date().toISOString();
  let workspace = "";
  let tempRoot = "";
  let providerDiagnostic = null;
  let branchPushed = false;
  let selectedAiRequired = mission.ai_required === true || mission.scope?.ai_patch_allowed === true;
  let stage = "validate_mission";
  try {
    if (!/^[a-f0-9]{40}$/.test(String(baseSha || ""))) throw new Error("invalid_checked_out_base_sha");
    if (mission.base_sha !== baseSha) throw new Error("stale_mission_base_sha");
    const targetPaths = Array.isArray(mission.scope?.patch_target_paths)
      ? mission.scope.patch_target_paths : [mission.scope?.patch_target_path];
    if (!Array.isArray(targetPaths) || targetPaths.length < 1 || targetPaths.length > 240 ||
        new Set(targetPaths).size !== targetPaths.length ||
        !targetPaths.every(path => isAllowedGithubNativeRepairTarget(path, mission.diagnostic_verification?.finding_code, mission.scope?.patch_lane))) {
      throw new Error("repair_requires_one_to_240_allowlisted_target_paths");
    }
    const targetPath = targetPaths[0];
    const createFileOperation = mission.scope?.operation === "create_file";
    const checkoutRoot = realpathSync(process.cwd());
    const currentSources = new Map();
    if (createFileOperation) {
      const evidence = mission.scope?.create_file_evidence;
      const ownerPath = evidence?.owner_path;
      const cssImportCreate = mission.diagnostic_verification?.finding_code === "css_asset_target_missing";
      if ((!cssImportCreate && mission.diagnostic_verification?.finding_code !== "html_script_target_missing") ||
          targetPaths.length !== 1 || typeof ownerPath !== "string" ||
          ownerPath !== mission.diagnostic_verification?.target_path ||
          !isAllowedPatchPath(ownerPath) ||
          !(cssImportCreate ? /\.(?:css|html?)$/i.test(ownerPath) : /\.html?$/i.test(ownerPath)) ||
          (cssImportCreate ? !/\.css$/i.test(targetPath) : !/\.(?:mjs|js)$/i.test(targetPath)) ||
          isTestSourcePath(ownerPath) || isTestSourcePath(targetPath)) throw new Error("create_file_owner_scope_invalid");
      const ownerCheckoutPath = assertNoSymlinkPathComponents(checkoutRoot, ownerPath);
      const ownerRealPath = realpathSync(ownerCheckoutPath);
      const ownerSource = readFileSync(ownerRealPath, "utf8");
      const ownerSha256 = createHash("sha256").update(ownerSource, "utf8").digest("hex");
      if (ownerSha256 !== evidence.owner_sha256 ||
          ownerSha256 !== mission.diagnostic_verification?.owner_sha256) {
        throw new Error("create_file_owner_hash_mismatch");
      }
      const matchingReference = cssImportCreate
        ? (() => {
            if (/\.html?$/i.test(ownerPath)) {
              const styles = extractInlineHtmlStyles([ownerPath], () => ownerSource);
              return extractCssAssetReferences(styles.map(item => item.path),
                path => styles.find(item => item.path === path)?.source || "")
                .find(reference => reference.referenceKind === "import" &&
                  reference.index === evidence.reference_index &&
                  reference.source === evidence.reference_source &&
                  reference.targetPath === targetPath &&
                  (reference.inlineStyleIndex || undefined) === (evidence.inline_style_index || undefined));
            }
            return extractCssAssetReferences([ownerPath], () => ownerSource)
              .find(reference => reference.referenceKind === "import" &&
                reference.index === evidence.reference_index &&
                reference.source === evidence.reference_source && reference.targetPath === targetPath);
          })()
        : extractExternalHtmlScripts([ownerPath], () => ownerSource).find(script =>
            script.index === evidence.reference_index && script.source === evidence.reference_source &&
            script.targetPath === targetPath
          );
      if (!matchingReference) throw new Error("create_file_reference_evidence_mismatch");
      const targetCheckoutPath = inspectSafeCreateFileTargetPath(checkoutRoot, targetPath);
      if (existsSync(targetCheckoutPath)) throw new Error("create_target_already_exists");
      currentSources.set(ownerPath, ownerSource);
    } else {
      for (const path of targetPaths) {
        const checkoutPath = join(checkoutRoot, path);
        const checkoutRealPath = realpathSync(checkoutPath);
        const checkoutStat = lstatSync(checkoutPath);
        if (!checkoutRealPath.startsWith(checkoutRoot + sep) || !checkoutStat.isFile() || checkoutStat.isSymbolicLink()) {
          throw new Error("target_must_be_regular_file_inside_checkout");
        }
        currentSources.set(path, readFileSync(checkoutRealPath, "utf8"));
      }
    }
    if (targetPaths.length > 1) {
      const verifiedTargets = mission.diagnostic_verification?.targets;
      if (!Array.isArray(verifiedTargets) || verifiedTargets.length !== targetPaths.length) {
        throw new Error("repair_batch_source_evidence_count_mismatch");
      }
      for (let index = 0; index < targetPaths.length; index++) {
        const path = targetPaths[index];
        const evidence = verifiedTargets[index];
        const source = currentSources.get(path);
        const sourceSha256 = typeof source === "string"
          ? createHash("sha256").update(source, "utf8").digest("hex") : "";
        if (evidence?.target_path !== path ||
            !/^[a-f0-9]{64}$/.test(String(evidence?.source_sha256 || "")) ||
            sourceSha256 !== evidence.source_sha256) {
          throw new Error("repair_batch_source_evidence_mismatch");
        }
      }
    }
    const currentSource = currentSources.get(targetPath);
    const batchRuleId = mission.scope?.deterministic_rule_id;
    const aiRequired = shouldUseGithubNativeRepairAI({ mission, baseSha, targetPaths, currentSources });
    selectedAiRequired = aiRequired;
    const route = aiRequired
      ? { mode: "ai_assisted_worker", reason: "complex_finding_requires_quota_guarded_worker_proposal" }
      : (targetPaths.length === 1
        ? planIntelligenceRepairRoute({ baseSha, targetPath, source: currentSource, objective: mission.objective })
        : (typeof batchRuleId === "string"
          ? { mode: "deterministic_no_ai_batch", repairRuleId: batchRuleId }
          : { mode: "manual_review_required", reason: "multi_file_requires_manual_review" }));
    let proposal;
    stage = "ai_proposal";
    if (aiRequired) {
      if (mission.scope?.ai_patch_allowed !== true || (createFileOperation && targetPaths.length !== 1)) {
        throw new Error("ai_repair_scope_not_approved");
      }
      const createEvidence = mission.scope?.create_file_evidence;
      const attempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
      const generatedFiles = [];
      const generatedArtifacts = [];
      // The Worker contract remains one-file-per-request. Compose independently
      // verified, idempotent proposals into one atomic multi-file patch locally.
      for (const path of targetPaths) {
        const targetEvidence = Array.isArray(mission.diagnostic_verification?.targets)
          ? mission.diagnostic_verification.targets.find(item => item?.target_path === path)
          : null;
        const generated = await generateGithubNativeAIProposal({
          baseSha, objective: mission.objective, targetPaths: [path],
          lane: mission.scope?.patch_lane || "repair",
          findingCode: targetEvidence?.finding_code || mission.diagnostic_verification?.finding_code,
          ...(createFileOperation ? { createFileEvidence: {
            ownerPath: createEvidence.owner_path,
            ownerSha256: createEvidence.owner_sha256,
            referenceSource: createEvidence.reference_source,
            referenceTag: createEvidence.reference_tag,
            referenceAttribute: createEvidence.reference_attribute,
            referenceIndex: createEvidence.reference_index,
            ...(createEvidence.reference_kind === "import" ? {
              referenceKind: "import",
              ...(Number.isSafeInteger(createEvidence.inline_style_index)
                ? { inlineStyleIndex: createEvidence.inline_style_index } : {})
            } : {})
          } } : {}),
          attempt
        });
        if (!generated.ok) {
          providerDiagnostic = safeWorkerDiagnostic(generated.diagnostic);
          const error = new Error(generated.code);
          error.code = generated.code;
          error.deferred = generated.deferred === true;
          error.advanceRequestId = generated.advanceRequestId === true;
          error.diagnostic = providerDiagnostic;
          throw error;
        }
        if (generated.artifact?.targetPath !== path ||
            (createFileOperation
              ? generated.artifact?.schemaVersion !== 3 || generated.artifact?.operation !== "create_file"
              : mission.scope?.patch_lane === "control_plane_recovery"
                ? generated.artifact?.schemaVersion !== 4 || generated.artifact?.lane !== "control_plane_recovery" || typeof generated.artifact?.diff !== "string"
                : generated.artifact?.schemaVersion !== 1 || typeof generated.artifact?.diff !== "string")) {
          throw new Error("ai_multi_file_artifact_target_mismatch");
        }
        generatedArtifacts.push(generated);
        if (!createFileOperation) generatedFiles.push({ targetPath: path, diff: generated.artifact.diff });
      }
      proposal = {
        ok: true,
        operation: createFileOperation ? "create_file" : "patch",
        summary: generatedArtifacts[0].artifact.summary,
        ...(createFileOperation
          ? { createFile: generatedArtifacts[0].artifact.createFile }
          : { files: generatedFiles }),
        artifact_sha256: targetPaths.length === 1
          ? generatedArtifacts[0].artifactSha256
          : createHash("sha256").update(JSON.stringify(
              generatedArtifacts.map(item => item.artifactSha256)
            )).digest("hex"),
        artifact_path: targetPaths.length === 1
          ? generatedArtifacts[0].artifactPath
          : generatedArtifacts.map(item => item.artifactPath),
        request_id: generatedArtifacts[0].requestId,
        request_ids: generatedArtifacts.map(item => item.requestId)
      };
      if (targetPaths.length === 1 && !createFileOperation) proposal.diff = generatedFiles[0].diff;
    } else if (route.mode === "deterministic_no_ai_batch" && route.repairRuleId) {
      proposal = buildDeterministicRepairBatch({
        ruleId: route.repairRuleId, baseSha,
        files: targetPaths.map(path => ({ targetPath: path, source: currentSources.get(path) }))
      });
      if (!proposal.ok) throw new Error("deterministic_batch_rejected:" + proposal.code);
    } else if (route.mode === "deterministic_no_ai" && route.repairRuleId) {
      proposal = buildDeterministicRepairPatch({
        ruleId: route.repairRuleId, baseSha, targetPath, source: currentSource
      });
      if (!proposal.ok) throw new Error("deterministic_patch_rejected:" + proposal.code);
    } else {
      throw new Error(route.mode === "manual_review_required"
        ? "repair_requires_manual_review:" + String(route.reason || "unsupported_deterministic_change")
        : "repair_route_rejected:" + String(route.reason || route.mode));
    }
    const applied = createFileOperation
      ? applyValidatedCreateFileInMemory({
          baseSha, expectedBaseSha: baseSha,
          existingPaths: [],
          proposal: {
            baseSha, targetPath,
            ownerPath: proposal.createFile?.ownerPath,
            ownerSha256: proposal.createFile?.ownerSha256,
            referenceSource: proposal.createFile?.referenceSource,
            referenceTag: proposal.createFile?.referenceTag,
            referenceAttribute: proposal.createFile?.referenceAttribute,
            referenceIndex: proposal.createFile?.referenceIndex,
            ...(proposal.createFile?.referenceKind ? { referenceKind: proposal.createFile.referenceKind } : {}),
            ...(proposal.createFile?.inlineStyleIndex !== undefined ? { inlineStyleIndex: proposal.createFile.inlineStyleIndex } : {}),
            content: proposal.createFile?.content
          }
        })
      : (targetPaths.length > 1
        ? applyValidatedPatchesInMemory({
            baseSha, expectedBaseSha: baseSha, summary: proposal.summary,
            files: proposal.files.map(file => ({
              targetPath: file.targetPath,
              source: currentSources.get(file.targetPath),
              diff: file.diff
            }))
          })
        : applyValidatedPatchInMemory({
            baseSha, expectedBaseSha: baseSha, source: currentSource, targetPath,
            summary: proposal.summary, diff: proposal.diff,
            lane: mission.scope?.patch_lane || "repair"
          }));
    const batchApplicationMatchesTargets = targetPaths.length === 1 ||
      (Array.isArray(applied.files) && applied.files.length === targetPaths.length &&
       applied.files.every((file, index) =>
         file?.targetPath === targetPaths[index] && typeof file.content === "string" &&
         file.content !== currentSources.get(targetPaths[index])
       ));
    if (!applied.ok || (targetPaths.length === 1
        ? typeof applied.content !== "string"
        : !batchApplicationMatchesTargets)) {
      throw new Error("validated_patch_application_rejected:" + String(applied.code || "target_alignment_mismatch"));
    }
    if (mission.diagnostic_verification?.finding_code === "html_control_accessible_name_missing") {
      const semantic = validateHtmlControlAccessibleNamePatch(
        currentSources.get(targetPath), applied.content, mission.diagnostic_verification
      );
      if (!semantic.ok) throw new Error("html_control_repair_validation_rejected:" + semantic.code);
    }
    if (mission.diagnostic_verification?.finding_code === "embedded_html_script_syntax_invalid") {
      const scoped = validateInlineHtmlScriptPatch(
        currentSources.get(targetPath), applied.content,
        mission.diagnostic_verification.inline_script_index,
        mission.diagnostic_verification.script_module,
        mission.diagnostic_verification.inline_script_sha256
      );
      if (!scoped.ok) throw new Error("html_inline_script_scope_rejected:" + scoped.code);
    }
    const appliedFiles = targetPaths.length === 1
      ? [{ targetPath, content: applied.content }]
      : applied.files;

    tempRoot = mkdtempSync(join(tmpdir(), "mehran-github-native-repair-"));
    workspace = join(tempRoot, "repo");
    run("git", ["worktree", "add", "--detach", workspace, baseSha]);
    if (createFileOperation) {
      const evidence = mission.scope.create_file_evidence;
      assertNoSymlinkPathComponents(workspace, evidence.owner_path);
      const ownerSource = safeTargetSource(workspace, evidence.owner_path);
      const ownerHash = createHash("sha256").update(ownerSource, "utf8").digest("hex");
      if (ownerSource !== currentSources.get(evidence.owner_path) || ownerHash !== evidence.owner_sha256) {
        throw new Error("create_file_worktree_owner_mismatch");
      }
      const cssImportCreate = mission.diagnostic_verification?.finding_code === "css_asset_target_missing";
      const reference = cssImportCreate
        ? (/\.html?$/i.test(evidence.owner_path)
          ? (() => {
              const styles = extractInlineHtmlStyles([evidence.owner_path], () => ownerSource);
              const selected = styles.find(item => item.inlineStyleIndex === evidence.inline_style_index);
              return selected
                ? extractCssAssetReferences([selected.path], () => selected.source).find(item =>
                    item.referenceKind === "import" &&
                    item.index === evidence.reference_index &&
                    item.source === evidence.reference_source &&
                    item.targetPath === targetPath &&
                    item.inlineStyleIndex === evidence.inline_style_index)
                : null;
            })()
          : extractCssAssetReferences([evidence.owner_path], () => ownerSource).find(item =>
              item.referenceKind === "import" &&
              item.index === evidence.reference_index &&
              item.source === evidence.reference_source &&
              item.targetPath === targetPath
            ))
        : extractExternalHtmlScripts([evidence.owner_path], () => ownerSource).find(script =>
            script.index === evidence.reference_index &&
            script.source === evidence.reference_source &&
            script.targetPath === targetPath
          );
      if (!reference) throw new Error("create_file_worktree_reference_mismatch");
      const targetAbsolute = ensureSafeCreateFileParentDirectories(workspace, targetPath);
      if (existsSync(targetAbsolute)) throw new Error("create_target_already_exists");
      let descriptor;
      try {
        assertNoSymlinkPathComponents(workspace, targetPath, { allowMissingLeaf: true });
        descriptor = openSync(targetAbsolute, "wx");
        writeFileSync(descriptor, appliedFiles[0].content, "utf8");
      } catch (error) {
        throw new Error("create_file_exclusive_write_failed:" + String(error?.code || error?.message || "unknown").slice(0, 80));
      } finally {
        if (descriptor !== undefined) closeSync(descriptor);
      }
      if (cssImportCreate) {
        const createdCssReference = /\.html?$/i.test(evidence.owner_path)
          ? (() => {
              const styles = extractInlineHtmlStyles([evidence.owner_path], () => ownerSource);
              return extractCssAssetReferences(styles.map(item => item.path),
                path => styles.find(item => item.path === path)?.source || "")
                .find(reference => reference.referenceKind === "import" &&
                  reference.index === evidence.reference_index &&
                  reference.source === evidence.reference_source &&
                  reference.targetPath === targetPath &&
                  (reference.inlineStyleIndex || undefined) === (evidence.inline_style_index || undefined) &&
                  existsSync(join(workspace, reference.targetPath)));
            })()
          : extractCssAssetReferences([evidence.owner_path], () => ownerSource)
              .find(reference => reference.referenceKind === "import" &&
                reference.index === evidence.reference_index &&
                reference.source === evidence.reference_source &&
                reference.targetPath === targetPath &&
                existsSync(join(workspace, reference.targetPath)));
        if (!createdCssReference) throw new Error("create_file_post_creation_import_validation_failed");
      }
    } else {
      for (const file of appliedFiles) {
        const original = safeTargetSource(workspace, file.targetPath);
        if (original !== currentSources.get(file.targetPath)) throw new Error("worktree_source_mismatch");
      }
      for (const file of appliedFiles) {
        writeFileSync(join(workspace, file.targetPath), file.content, "utf8");
      }
    }

    const targetValidationCommands = targetPaths.map(path => buildRepairTargetValidationCommand(path, {
      findingCode: mission.diagnostic_verification?.finding_code,
      inlineScriptIndex: mission.diagnostic_verification?.inline_script_index,
      scriptModule: mission.diagnostic_verification?.script_module,
      createFileOwnerPath: mission.scope?.create_file_evidence?.owner_path,
      createFileReferenceSource: mission.scope?.create_file_evidence?.reference_source,
      createFileReferenceIndex: mission.scope?.create_file_evidence?.reference_index,
      createFileInlineStyleIndex: mission.scope?.create_file_evidence?.inline_style_index,
      lane: mission.scope?.patch_lane || "repair"
    }));
    if (targetValidationCommands.some(command => typeof command !== "string")) {
      throw new Error("repair_target_validator_unavailable");
    }

    const dockerArgs = [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=/workspace",
      "--security-opt", "no-new-privileges", "--pids-limit", "96", "--memory", "1536m",
      "--cpus", "2", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=96m",
      "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
      "--workdir", "/workspace", IMAGE, "sh", "-c",
      "node --check worker.js && " + targetValidationCommands.join(" && ") + " && node --test --test-concurrency=2 --test-reporter=tap"
    ];
    stage = "isolated_docker_tests";
    const test = run(DOCKER, dockerArgs, { timeout: 900000, allowFailure: true });
    const testEvidence = summarizeIntelligenceTestOutput({
      stdout: String(test.stdout || ""),
      stderr: String(test.stderr || test.error?.message || ""),
      exitCode: Number.isInteger(test.status) ? test.status : 1
    });
    if (!testEvidence.valid || !testEvidence.passed || !testEvidence.summary?.total) {
      const safeFailureText = value => String(value || "").slice(-6000)
        .replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
        .replace(/(authorization\\s*:\\s*bearer\\s+)[^\\s]+/gi, "$1[redacted]")
        .replace(/(token|secret|password)(\\s*[:=]\\s*)[^\\s,;]+/gi, "$1$2[redacted]");
      const testFailure = new Error("isolated_repository_tests_not_verified_pass:" + JSON.stringify({
        exitCode: Number.isInteger(test.status) ? test.status : 1,
        spawnError: test.error?.code || null,
        spawnErrorMessage: safeFailureText(test.error?.message),
        spawnErrorPath: safeFailureText(test.error?.path),
        spawnErrorSyscall: safeFailureText(test.error?.syscall),
        signal: test.signal || null,
        valid: testEvidence.valid,
        passed: testEvidence.passed,
        summary: testEvidence.summary,
        failureClass: testEvidence.failureClass || null,
        failedTests: Array.isArray(testEvidence.failedTests) ? testEvidence.failedTests.slice(0, 8) : [],
        failureDetails: Array.isArray(testEvidence.failureDetails) ? testEvidence.failureDetails : [],
        stderrTail: safeFailureText(test.stderr),
        stdoutTail: safeFailureText(test.stdout)
      }));
      if (test.error?.code === "ETIMEDOUT") testFailure.code = "REPAIR_TEST_RUNNER_TIMEOUT";
      else if (test.error?.code) testFailure.code = String(test.error.code);
      else if (test.signal || !Number.isInteger(test.status)) testFailure.code = "REPAIR_TEST_RUNNER_INTERRUPTED";
      testFailure.stage = stage;
      testFailure.command = "docker";
      testFailure.diagnostic = {
        stage, command: "docker", timeout_ms: 900000,
        spawn_error_code: test.error?.code || null,
        spawn_error_name: test.error?.name || null,
        signal: test.signal || null,
        exit_code: Number.isInteger(test.status) ? test.status : null,
        test_output_valid: testEvidence.valid === true,
        test_failure_class: testEvidence.failureClass || null,
        failure_details: Array.isArray(testEvidence.failureDetails) ? testEvidence.failureDetails : []
      };
      throw testFailure;
    }

    const safeId = String(mission.id).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
    const branch = "intelligence/github-native-" + safeId;
    run("git", ["switch", "-c", branch], { cwd: workspace });
    run("git", ["add", "--", ...targetPaths], { cwd: workspace });
    run("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-m", "INTELLIGENCE: " + proposal.summary.slice(0, 100)], { cwd: workspace });
    const branchCommitSha = run("git", ["rev-parse", "HEAD"], { cwd: workspace }).stdout.trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(branchCommitSha)) throw new Error("repair_branch_commit_sha_invalid");
    mission.repair_checkpoint = {
      status: "branch_push_pending", branch, base_sha: baseSha,
      branch_commit_sha: branchCommitSha,
      target_paths: targetPaths, summary: proposal.summary, ai_required: aiRequired,
      tests_passed: testEvidence.summary.passed, test_summary: { ...testEvidence.summary }, run_id: String(runId).slice(0, 40),
      started_at: startedAt
    };
    // Persist intent before the network side effect so an ambiguous push can
    // be reconciled against the exact expected remote commit SHA.
    persistQueuedMission(entry, mission);
    run("git", ["push", "origin", "HEAD:refs/heads/" + branch], { cwd: workspace, timeout: 120000 });
    branchPushed = true;
    mission.repair_checkpoint.status = "branch_pushed";
    persistQueuedMission(entry, mission);
    // Apply the same remote provenance gate to the normal path and crash recovery.
    verifyRemoteRepairCommit(mission.repair_checkpoint);
    const prUrl = createOrFindRepairPullRequest({
      branch, missionId: mission.id, baseSha, summary: proposal.summary,
      targetPaths, aiRequired, testsPassed: testEvidence.summary.passed,
      expectedHeadSha: branchCommitSha
    });

    // Automatic merge is intentionally disabled; every repair PR remains pending owner review.
    const autoMergeQueued = false;
    const outcome = {
      success: true, proposal_created: true,
      ...(!autoMergeQueued ? { error: "auto_merge_disabled_by_policy" } : {}),
      mission_id: mission.id, mode: aiRequired ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: aiRequired, repair_rule: route.repairRuleId || null,
      ...(aiRequired ? {
        ai_request_id: proposal.request_id,
        ai_artifact_sha256: proposal.artifact_sha256,
        ai_artifact_path: proposal.artifact_path
      } : {}),
      target_path: targetPath, target_paths: targetPaths,
      branch, branch_commit_sha: branchCommitSha, base_ref: "main", head_repository: REPOSITORY,
      base_sha: baseSha, pr_url: prUrl,
      pr_number: Number(prUrl.match(/\/pull\/(\d+)/)?.[1] || 0),
      isolated_tests: { ...testEvidence.summary },
      auto_merge_queued: autoMergeQueued,
      repair_status: "pr_created_pending_merge",
      repair_merged: false,
      run_id: String(runId).slice(0, 40), started_at: startedAt, finished_at: new Date().toISOString()
    };
    finishMission(entry, outcome);
    return outcome;
  } catch (error) {
    if (mission.repair_checkpoint &&
        ["branch_push_pending", "branch_pushed"].includes(mission.repair_checkpoint.status)) {
      try { persistQueuedMission(entry, mission); } catch {}
      return { success: false, skipped: true, deferred: true, queued: true,
        mission_id: mission.id,
        reason: String(error?.code || error?.message || "repair_push_recovery_unavailable").slice(0, 100),
        retry: "next_bounded_repair_run", branch: mission.repair_checkpoint.branch };
    }
    const deferred = error?.deferred === true ||
      isRetryableRepairInfrastructureFailure(error, { branchPushed }) || [
        "REPAIR_TEST_RUNNER_TIMEOUT",
        "ai_worker_not_configured", "ai_worker_unreachable", "ai_budget_exhausted",
        "ai_worker_http_401", "ai_worker_http_403", "ai_worker_http_408",
        "ai_worker_http_425", "ai_worker_http_429", "ai_worker_http_500",
        "ai_worker_http_502", "ai_worker_http_503", "ai_worker_http_504",
        "private_reports_store_unavailable", "ai_patch_generation_disabled_by_owner_policy"
      ].includes(String(error?.code || ""));
    if (deferred) {
      if (error?.advanceRequestId === true) {
        const previousAttempt = Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0;
        mission.ai_request_attempt = Math.min(10, previousAttempt + 1);
        mission.ai_last_retry_reason = String(error?.code || "worker_request_failed").slice(0, 80);
        if (providerDiagnostic) mission.ai_last_provider_diagnostic = providerDiagnostic;
      }
      const deferredAttempts = Math.min(100,
        (Number.isSafeInteger(mission.deferred_attempts) ? mission.deferred_attempts : 0) + 1);
      const deferredCode = String(error?.code || "deferred_repair_failure");
      const configurationFailure = [
        "ai_worker_not_configured", "ai_worker_http_401", "ai_worker_http_403",
        "ai_budget_exhausted", "ai_patch_generation_disabled_by_owner_policy"
      ].includes(deferredCode);
      const retryDelayMs = configurationFailure
        ? 24 * 60 * 60 * 1000
        : Math.min(6 * 60 * 60 * 1000, 60 * 1000 * (2 ** Math.min(deferredAttempts - 1, 8)));
      mission.deferred_attempts = deferredAttempts;
      mission.deferred_class = configurationFailure ? "configuration" : "transient";
      mission.retry_after = new Date(Date.now() + retryDelayMs).toISOString();
      if (configurationFailure && deferredAttempts >= 3) {
        mission.manual_review_suggested = true;
        mission.manual_review_reason = "Repeated AI configuration or owner-policy failures; deterministic repairs remain independent.";
      }
      mission.last_deferred_failure = {
        code: deferredCode.slice(0, 80),
        stage: String(error?.stage || stage).slice(0, 80),
        ...(typeof error?.command === "string" ? { command: error.command.slice(0, 40) } : {}),
        ...(error?.diagnostic && typeof error.diagnostic === "object" ? { diagnostic: error.diagnostic } : {}),
        retry_after: mission.retry_after,
        deferred_attempt: deferredAttempts,
        recorded_at: new Date().toISOString()
      };
      persistQueuedMission(entry, mission);
      return {
        success: false, skipped: true, deferred: true, queued: true,
        mission_id: mission.id, mode: selectedAiRequired ? "github_native_ai_repair" : "github_native_deterministic_repair",
        d1_required: false, ai_required: selectedAiRequired,
        reason: String(error?.code || error?.message || "ai_repair_temporarily_unavailable").slice(0, 100),
        failure_stage: String(error?.stage || stage).slice(0, 80),
        ...(typeof error?.command === "string" ? { failure_command: error.command.slice(0, 40) } : {}),
        ...(error?.diagnostic && typeof error.diagnostic === "object" ? { failure_diagnostic: error.diagnostic } : {}),
        request_attempt: Number.isSafeInteger(mission.ai_request_attempt) ? mission.ai_request_attempt : 0,
        retry: "after_backoff", retry_after: mission.retry_after,
        ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {})
      };
    }
    const outcome = {
      success: false, mission_id: mission.id, mode: mission.ai_required === true ? "github_native_ai_repair" : "github_native_deterministic_repair",
      d1_required: false, ai_required: mission.ai_required === true,
      error: String(error?.message || error).slice(0, 1000),
      ...(typeof error?.stage === "string" ? { failure_stage: error.stage.slice(0, 80) } : {}),
      ...(typeof error?.command === "string" ? { failure_command: error.command.slice(0, 40) } : {}),
      ...(error?.diagnostic && typeof error.diagnostic === "object" ? { failure_diagnostic: error.diagnostic } : {}),
      ...(providerDiagnostic ? { provider_diagnostic: providerDiagnostic } : {}),
      started_at: startedAt, finished_at: new Date().toISOString()
    };
    finishMission(entry, outcome);
    return outcome;
  } finally {
    if (workspace) {
      try { run("git", ["worktree", "remove", "--force", workspace], { allowFailure: true }); } catch {}
    }
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
}

/** A repair counts as processed only after a verified PR proposal exists. */
export function isCompletedGithubNativeRepairOutcome(outcome = {}) {
  const missionId = typeof outcome?.mission_id === "string" ? outcome.mission_id : "";
  const targetPaths = Array.isArray(outcome?.target_paths)
    ? outcome.target_paths
    : (typeof outcome?.target_path === "string" ? [outcome.target_path] : []);
  return outcome?.success === true && outcome?.proposal_created === true &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(missionId) &&
    targetPaths.length >= 1 && targetPaths.every(path => typeof path === "string" && path.length > 0) &&
    typeof outcome?.pr_url === "string" &&
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(outcome.pr_url);
}

export function shouldContinueGithubNativeRepairQueue({
  completedCount = 0, maxMissions = 1, terminalOutcome = null, hasQueued = false
} = {}) {
  if (hasQueued !== true) return false;
  if (Number.isSafeInteger(completedCount) && Number.isSafeInteger(maxMissions) &&
      maxMissions > 0 && completedCount >= maxMissions) return true;
  // A terminal failure is already moved out of the queued state. Continue with
  // the next eligible mission, but never immediately retry a deferred mission
  // that remains queued (for example, a temporary provider outage).
  return terminalOutcome?.success === false &&
    terminalOutcome?.deferred !== true && terminalOutcome?.queued !== true;
}

export function buildGithubNativeRepairRunnerResult(reconciliation = {}, outcome = {}) {
  const safeReconciliation = reconciliation && typeof reconciliation === "object" && !Array.isArray(reconciliation)
    ? reconciliation : {};
  const safeOutcome = outcome && typeof outcome === "object" && !Array.isArray(outcome)
    ? outcome : {};
  return { ...safeOutcome, reconciliation: safeReconciliation };
}

if (process.argv[1]?.endsWith("intelligence-github-native-repair-runner.mjs")) {
  const baseSha = run("git", ["rev-parse", "HEAD"]).stdout.trim().toLowerCase();
  const reconciliation = reconcileAwaitingMergeMissions();
  const completed = [];
  let terminalOutcome = null;
  // One mission per invocation keeps the serialized state-writer lock short.
  // Remaining eligible missions stay durable on intelligence-state and are
  // continued by a fresh workflow run after this run persists its state delta.
  const maxMissionsPerRun = 1;
  while (completed.length < maxMissionsPerRun) {
    const outcome = await executeNextGithubNativeRepair({
      baseSha, runId: process.env.GITHUB_RUN_ID || "",
    });
    if (isCompletedGithubNativeRepairOutcome(outcome)) {
      completed.push({
        mission_id: outcome.mission_id,
        mode: outcome.mode,
        target_paths: outcome.target_paths || (outcome.target_path ? [outcome.target_path] : []),
        pr_url: outcome.pr_url || null,
        isolated_tests: outcome.isolated_tests || null
      });
      continue;
    }
    terminalOutcome = outcome;
    break;
  }
  const continuationRequired = shouldContinueGithubNativeRepairQueue({
    completedCount: completed.length,
    maxMissions: maxMissionsPerRun,
    terminalOutcome,
    hasQueued: hasQueuedGithubNativeRepairMission()
  });
  const aggregate = {
    ...(terminalOutcome || {}),
    ...(completed.length > 0 && !terminalOutcome
      ? { success: true, queue_drained: !continuationRequired } : {}),
    ...(continuationRequired ? { continuation_required: true } : {}),
    processed_missions: completed.length,
    mission_outcomes: completed
  };
  // Emit one parseable JSON document for the workflow gate, including every PR
  // created in this drain cycle and the final empty/deferred/failed state.
  console.log(JSON.stringify(buildGithubNativeRepairRunnerResult(reconciliation, aggregate), null, 2));
}
