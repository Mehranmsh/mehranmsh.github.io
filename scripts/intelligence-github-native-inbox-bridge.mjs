/**
 * Bridge: private GitHub inbox → GitHub-native queue (no Cloudflare D1).
 *
 * Source: Mehranmsh/mehran-intelligence-reports/inbox/pending/*.json
 * Target: intelligence/github-native/queue/*.json
 *
 * ChatGPT (or any owner agent) drops mission JSON into the private inbox;
 * this bridge imports validated missions into the D1-free executor path.
 */

import { createHash } from "node:crypto";
import { validatePrivateIntelligenceMission, classifyPrivateIntelligenceMission } from "./intelligence-inbox-schema.mjs";
import { enqueueGithubNativeMission, listGithubNativeMissions } from "./intelligence-github-native-queue.mjs";
import { isAllowedAIPatchTarget, isTestSourcePath } from "./intelligence-patch-policy.mjs";

const REPORTS_REPO = "Mehranmsh/mehran-intelligence-reports";
const PENDING_PATH = "inbox/pending";

/**
 * Ingested files remain in inbox/pending for audit. Scan a bounded broad
 * window so old alphabetically early files cannot starve newer missions.
 */
export function selectPrivateInboxCandidates(entries, { maxScanItems = 100 } = {}) {
  const limit = Number.isSafeInteger(maxScanItems) ? Math.max(1, Math.min(500, maxScanItems)) : 100;
  return (Array.isArray(entries) ? entries : [])
    .filter(entry => entry && entry.type === "file" && typeof entry.name === "string" &&
      /^[a-z0-9][a-z0-9._-]{2,120}\.json$/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, limit);
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "MEHRAN-INTELLIGENCE-GitHub-Native-Inbox-Bridge"
  };
}

async function githubJson(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...githubHeaders(token), ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  return { response, payload, text };
}

function decodeGithubFileContent(payload) {
  if (payload?.encoding !== "base64" || typeof payload.content !== "string") {
    throw new Error("invalid_github_file_payload");
  }
  const binary = Buffer.from(payload.content.replace(/\s+/g, ""), "base64");
  return JSON.parse(binary.toString("utf8"));
}

export function isPrivateInboxMissionPersisted(missionId, inboxName = missionId) {
  const states = ["queued", "awaiting_merge", "completed", "failed"];
  return states.flatMap(status => listGithubNativeMissions(status))
    .some(entry => entry.mission?.id === missionId || entry.mission?.inbox_name === inboxName);
}

export function resolvePrivateInboxMissionId(mission, entryName) {
  if (typeof mission?.mission_id === "string" && /^[a-z0-9][a-z0-9-]{7,100}$/i.test(mission.mission_id)) return mission.mission_id;
  return createHash("sha256").update(String(entryName || "") + ":" + String(mission?.objective || "")).digest("hex").slice(0, 32);
}

export function normalizePrivateInboxMissionScope(mission) {
  const sourceMode = mission.scope?.mode || "read_only_diagnostic";
  let normalizedMode = sourceMode;
  let normalizedScope = { ...(mission.scope || {}) };
  if (sourceMode === "auto_classify") {
    const classification = classifyPrivateIntelligenceMission(mission);
    if (classification.mode === "needs_owner_scope") {
      return { ok: false, reason: classification.reason };
    }
    normalizedMode = classification.mode;
    normalizedScope.mode = normalizedMode;
    if (normalizedMode === "read_only_diagnostic") {
      normalizedScope.allowed_actions = (normalizedScope.allowed_actions || [])
        .filter(action => action !== "propose_code_patch");
      delete normalizedScope.patch_target_path;
      delete normalizedScope.patch_target_paths;
      normalizedScope.forbidden = [
        "source_changes", "patch_application", "branch_creation",
        "pull_request_creation", "merge", "deployment", "secret_access",
        "arbitrary_shell", "changes_to_production_state"
      ];
    }
  }
  // The repair runner accepts production source targets only. Reject test-file
  // targets here so an inbox mission cannot sit in the queue forever and block
  // later bounded repairs; tests belong to the separate test-authoring lane.
  if (normalizedMode === "bounded_app_repair") {
    const targetPath = normalizedScope.patch_target_path;
    if (!isAllowedAIPatchTarget(targetPath) || isTestSourcePath(targetPath)) {
      return { ok: false, reason: "repair_target_not_supported_by_github_native_executor" };
    }
  }
  return { ok: true, mode: normalizedMode, scope: normalizedScope };
}

/**
 * Import up to maxItems pending inbox missions into the github-native queue.
 */
export async function bridgePrivateInboxToGithubNativeQueue({
  token,
  maxItems = 5,
  markIngested = true,
  baseSha = null,
  maxScanItems = 100,
  diagnosticsOnly = false
} = {}) {
  if (diagnosticsOnly === true) return { success: true, reason: "diagnostics_only_execution_disabled", executionDisabled: true, scanned: 0, imported: 0, rejected: 0, skipped: 0 };
  if (typeof token !== "string" || token.length < 20) {
    return {
      success: false,
      reason: "reports_token_missing",
      scanned: 0,
      imported: 0,
      rejected: 0,
      skipped: 0
    };
  }

  const listUrl = `https://api.github.com/repos/${REPORTS_REPO}/contents/${PENDING_PATH}?ref=main`;
  const listing = await githubJson(listUrl, token);
  if (listing.response.status === 404) {
    return { success: true, reason: "inbox_empty_or_missing", scanned: 0, imported: 0, rejected: 0, skipped: 0 };
  }
  if (!listing.response.ok || !Array.isArray(listing.payload)) {
    return {
      success: false,
      reason: "private_inbox_listing_http_" + listing.response.status,
      scanned: 0,
      imported: 0,
      rejected: 0,
      skipped: 0
    };
  }

  const candidates = selectPrivateInboxCandidates(listing.payload, { maxScanItems });

  let scanned = 0;
  let imported = 0;
  let rejected = 0;
  let skipped = 0;
  const importedNames = [];
  const rejections = [];

  for (const entry of candidates) {
    if (imported >= maxItems) break;
    const fileUrl = `https://api.github.com/repos/${REPORTS_REPO}/contents/${PENDING_PATH}/${encodeURIComponent(entry.name)}?ref=main`;
    const file = await githubJson(fileUrl, token);
    if (file.response.status === 404) continue;
    if (!file.response.ok) {
      rejected++;
      rejections.push({ name: entry.name, reason: "file_http_" + file.response.status });
      continue;
    }

    scanned++;
    let mission;
    try {
      mission = decodeGithubFileContent(file.payload);
    } catch {
      rejected++;
      rejections.push({ name: entry.name, reason: "invalid_json" });
      continue;
    }

    if (mission?.status === "ingested" || mission?.status === "github_native_ingested") {
      skipped++;
      continue;
    }

    const validationReasons = validatePrivateIntelligenceMission(mission);
    if (validationReasons.length) {
      rejected++;
      rejections.push({ name: entry.name, reason: validationReasons[0] });
      continue;
    }

    const missionId = resolvePrivateInboxMissionId(mission, entry.name);

    if (isPrivateInboxMissionPersisted(missionId, entry.name)) {
      skipped++;
      continue;
    }

    const normalizedResult = normalizePrivateInboxMissionScope(mission);
    if (!normalizedResult.ok) {
      rejected++;
      rejections.push({ name: entry.name, reason: normalizedResult.reason });
      continue;
    }
    const normalizedMode = normalizedResult.mode;
    const normalizedScope = normalizedResult.scope;
    const normalized = {
      schema_version: 1,
      id: missionId,
      source: "private_github_inbox",
      inbox_name: entry.name,
      inbox_sha: file.payload.sha,
      source_mission_id: typeof mission.mission_id === "string" ? mission.mission_id : null,
      title: String(mission.title || "Untitled intelligence mission").trim().slice(0, 160),
      source_schema_version: mission.schema_version,
      created_at: new Date().toISOString(),
      base_sha: baseSha || mission.scope?.repository_base_sha || null,
      objective: String(mission.objective || "").slice(0, 1800),
      mode: normalizedMode,
      scope: normalizedScope,
      known_evidence: Array.isArray(mission.known_evidence) ? mission.known_evidence.slice(0, 4) : [],
      status: "queued",
      d1_required: false,
      ai_required: false
    };

    enqueueGithubNativeMission(normalized);
    imported++;
    importedNames.push(entry.name);

    if (markIngested) {
      const updated = {
        ...mission,
        status: "github_native_ingested",
        github_native_ingested_at: new Date().toISOString(),
        github_native_mission_id: missionId
      };
      const body = JSON.stringify({
        message: `chore(inbox): mark ${entry.name} github-native ingested`,
        content: Buffer.from(JSON.stringify(updated, null, 2) + "\n").toString("base64"),
        sha: file.payload.sha,
        branch: "main"
      });
      const put = await githubJson(fileUrl.split("?")[0], token, { method: "PUT", body });
      if (!put.response.ok) {
        rejections.push({ name: entry.name, reason: "mark_ingested_http_" + put.response.status });
      }
    }
  }

  return {
    success: true,
    reason: imported ? "imported" : (scanned ? "nothing_new" : "no_candidates"),
    scanned,
    imported,
    rejected,
    skipped,
    importedNames,
    rejections: rejections.slice(0, 10)
  };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("intelligence-github-native-inbox-bridge.mjs")) {
  const token = process.env.MEHRAN_REPORTS_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "";
  const result = await bridgePrivateInboxToGithubNativeQueue({
    token,
    maxItems: Number(process.env.INBOX_BRIDGE_MAX_ITEMS || 5),
    maxScanItems: Number(process.env.INBOX_BRIDGE_MAX_SCAN_ITEMS || 100),
    markIngested: process.env.INBOX_BRIDGE_MARK_INGESTED !== "false",
    baseSha: process.env.GITHUB_SHA || null,
    diagnosticsOnly: process.env.GITHUB_NATIVE_DIAGNOSTICS_ONLY === "true"
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.success !== true) process.exitCode = 1;
}
