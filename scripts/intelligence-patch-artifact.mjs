import { validatePatchProposal } from "./intelligence-patch-policy.mjs";
import { validateCreateFileProposal } from "./intelligence-create-file-contract.mjs";

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}
async function digestText(value) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
function canonicalArtifactFields(value) {
  if (value.schemaVersion === 4 && value.lane === "control_plane_recovery") {
    return {
      schemaVersion: 4,
      lane: "control_plane_recovery",
      proposalId: value.proposalId,
      createdAt: value.createdAt,
      baseSha: value.baseSha,
      targetPath: value.targetPath,
      summary: value.summary,
      diffSha256: value.diffSha256,
      diff: value.diff
    };
  }
  if (value.schemaVersion === 3 && value.operation === "create_file") {
    return {
      schemaVersion: 3,
      operation: "create_file",
      proposalId: value.proposalId,
      createdAt: value.createdAt,
      baseSha: value.baseSha,
      targetPath: value.targetPath,
      summary: value.summary,
      createFile: value.createFile
    };
  }
  if (value.schemaVersion === 2) {
    return {
      schemaVersion: 2,
      proposalId: value.proposalId,
      createdAt: value.createdAt,
      baseSha: value.baseSha,
      targetPath: value.targetPath,
      targetPaths: value.targetPaths,
      summary: value.summary,
      diffSha256: value.diffSha256,
      files: value.files
    };
  }
  return {
    schemaVersion: 1,
    proposalId: value.proposalId,
    createdAt: value.createdAt,
    baseSha: value.baseSha,
    targetPath: value.targetPath,
    summary: value.summary,
    diffSha256: value.diffSha256,
    diff: value.diff
  };
}
function validIdentity(input) {
  if (typeof input.proposalId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.proposalId)) {
    return { ok: false, code: "invalid_proposal_id" };
  }
  const createdAt = typeof input.createdAt === "string" ? input.createdAt : "";
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== createdAt) {
    return { ok: false, code: "invalid_created_at" };
  }
  return { ok: true, createdAt };
}

async function createFile(input) {
  const validated = validateCreateFileProposal({
    ...input,
    expectedBaseSha: input.baseSha
  });
  if (!validated.ok) return validated;
  if (typeof input.summary !== "string" || input.summary.trim().length < 12 || input.summary.length > 500) {
    return { ok: false, code: "invalid_summary" };
  }
  const identity = validIdentity(input);
  if (!identity.ok) return identity;
  const createFileRecord = {
    ownerPath: validated.ownerPath,
    ownerSha256: validated.ownerSha256,
    referenceSource: validated.referenceSource,
    referenceTag: validated.referenceTag,
    referenceAttribute: validated.referenceAttribute,
    referenceIndex: validated.referenceIndex,
    ...(validated.referenceKind ? { referenceKind: validated.referenceKind } : {}),
    ...(validated.inlineStyleIndex !== undefined ? { inlineStyleIndex: validated.inlineStyleIndex } : {}),
    contentSha256: await digestText(validated.content),
    content: validated.content
  };
  const artifact = canonicalArtifactFields({
    schemaVersion: 3,
    operation: "create_file",
    proposalId: input.proposalId,
    createdAt: identity.createdAt,
    baseSha: validated.baseSha,
    targetPath: validated.targetPath,
    summary: input.summary.trim(),
    createFile: createFileRecord
  });
  return { ok: true, artifact, artifactSha256: await digestText(JSON.stringify(artifact)) };
}

async function createSingle(input) {
  const lane = input.lane ?? "repair";
  if (!["repair", "control_plane_recovery"].includes(lane)) return { ok: false, code: "invalid_patch_lane" };
  const validated = validatePatchProposal(input, { lane });
  if (!validated.ok) return validated;
  const identity = validIdentity(input);
  if (!identity.ok) return identity;
  const artifact = canonicalArtifactFields({
    schemaVersion: lane === "control_plane_recovery" ? 4 : 1,
    ...(lane === "control_plane_recovery" ? { lane } : {}),
    proposalId: input.proposalId,
    createdAt: identity.createdAt,
    baseSha: validated.baseSha,
    targetPath: validated.targetPath,
    summary: input.summary.trim(),
    diffSha256: await digestText(input.diff),
    diff: input.diff
  });
  return { ok: true, artifact, artifactSha256: await digestText(JSON.stringify(artifact)) };
}

async function createMulti(input) {
  if (input.lane !== undefined && input.lane !== "repair") return { ok: false, code: "invalid_patch_lane" };
  if (typeof input.baseSha !== "string" || !/^[a-f0-9]{40}$/.test(input.baseSha)) {
    return { ok: false, code: "invalid_base_sha" };
  }
  if (typeof input.summary !== "string" || input.summary.trim().length < 12 || input.summary.length > 500) {
    return { ok: false, code: "invalid_summary" };
  }
  if (!Array.isArray(input.files) || input.files.length < 2 || input.files.length > 240) {
    return { ok: false, code: "invalid_file_count" };
  }
  const identity = validIdentity(input);
  if (!identity.ok) return identity;

  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  let totalChanges = 0;
  for (const file of input.files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        typeof file.targetPath !== "string" || seen.has(file.targetPath)) {
      return { ok: false, code: "invalid_or_duplicate_path" };
    }
    seen.add(file.targetPath);
    if (typeof file.diff !== "string") return { ok: false, code: "invalid_patch" };
    totalBytes += new TextEncoder().encode(file.diff).byteLength;
    if (totalBytes > 32 * 1024) return { ok: false, code: "total_patch_size_invalid" };
    const validated = validatePatchProposal({
      baseSha: input.baseSha,
      targetPaths: [file.targetPath],
      summary: input.summary,
      diff: file.diff
    });
    if (!validated.ok) return { ...validated, targetPath: file.targetPath };
    totalChanges += validated.additions + validated.deletions;
    if (totalChanges > 240) return { ok: false, code: "total_change_limit_exceeded" };
    files.push({
      targetPath: file.targetPath,
      diffSha256: await digestText(file.diff),
      diff: file.diff
    });
  }
  const targetPaths = files.map(file => file.targetPath);
  const artifact = canonicalArtifactFields({
    schemaVersion: 2,
    proposalId: input.proposalId,
    createdAt: identity.createdAt,
    baseSha: input.baseSha,
    targetPath: targetPaths[0],
    targetPaths,
    summary: input.summary.trim(),
    diffSha256: await digestText(JSON.stringify(files)),
    files
  });
  return { ok: true, artifact, artifactSha256: await digestText(JSON.stringify(artifact)) };
}

export async function createPatchArtifactRecord(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_input" };
  }
  if (input.lane !== undefined && !["repair", "control_plane_recovery"].includes(input.lane)) {
    return { ok: false, code: "invalid_patch_lane" };
  }
  if (input.operation === "create_file") {
    if (input.lane !== undefined && input.lane !== "repair") return { ok: false, code: "invalid_patch_lane" };
    return createFile(input);
  }
  if (Array.isArray(input.files)) return createMulti(input);
  return createSingle(input);
}

export async function verifyPatchArtifactRecord(record, expectedArtifactSha256) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      typeof expectedArtifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedArtifactSha256)) {
    return { ok: false, code: "invalid_artifact_envelope" };
  }
  const identity = validIdentity(record);
  if (!identity.ok) return { ok: false, code: "invalid_artifact_metadata" };

  if (record.schemaVersion === 3 && record.operation === "create_file") {
    const keys = Object.keys(record).sort();
    const expectedKeys = ["baseSha", "createFile", "createdAt", "operation", "proposalId", "schemaVersion", "summary", "targetPath"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) return { ok: false, code: "artifact_schema_mismatch" };
    const file = record.createFile;
    const legacyFileKeys = "content,contentSha256,ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceSource,referenceTag";
    const cssFileKeys = "content,contentSha256,ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag";
    const inlineCssFileKeys = "content,contentSha256,inlineStyleIndex,ownerPath,ownerSha256,referenceAttribute,referenceIndex,referenceKind,referenceSource,referenceTag";
    const fileKeys = file && typeof file === "object" && !Array.isArray(file)
      ? Object.keys(file).sort().join(",") : "";
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        ![legacyFileKeys, cssFileKeys, inlineCssFileKeys].includes(fileKeys) ||
        typeof file.content !== "string" || await digestText(file.content) !== file.contentSha256) {
      return { ok: false, code: "create_file_content_digest_mismatch" };
    }
    if (typeof record.summary !== "string" || record.summary.trim().length < 12 || record.summary.length > 500) {
      return { ok: false, code: "invalid_summary" };
    }
    const validated = validateCreateFileProposal({
      baseSha: record.baseSha,
      expectedBaseSha: record.baseSha,
      targetPath: record.targetPath,
      content: file.content,
      ownerPath: file.ownerPath,
      ownerSha256: file.ownerSha256,
      referenceSource: file.referenceSource,
      referenceTag: file.referenceTag,
      referenceAttribute: file.referenceAttribute,
      referenceIndex: file.referenceIndex,
      ...(file.referenceKind ? { referenceKind: file.referenceKind } : {}),
      ...(file.inlineStyleIndex !== undefined ? { inlineStyleIndex: file.inlineStyleIndex } : {})
    });
    if (!validated.ok) return validated;
  } else if (record.schemaVersion === 4 && record.lane === "control_plane_recovery") {
    const keys = Object.keys(record).sort();
    const expectedKeys = ["baseSha", "createdAt", "diff", "diffSha256", "lane", "proposalId", "schemaVersion", "summary", "targetPath"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) return { ok: false, code: "artifact_schema_mismatch" };
    const validated = validatePatchProposal({
      baseSha: record.baseSha, summary: record.summary,
      targetPaths: [record.targetPath], diff: record.diff
    }, { lane: "control_plane_recovery" });
    if (!validated.ok) return validated;
    if (await digestText(record.diff) !== record.diffSha256) return { ok: false, code: "diff_digest_mismatch" };
  } else if (record.schemaVersion === 1) {
    const keys = Object.keys(record).sort();
    const expectedKeys = ["baseSha", "createdAt", "diff", "diffSha256", "proposalId", "schemaVersion", "summary", "targetPath"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) return { ok: false, code: "artifact_schema_mismatch" };
    const validated = validatePatchProposal({
      baseSha: record.baseSha, summary: record.summary,
      targetPaths: [record.targetPath], diff: record.diff
    });
    if (!validated.ok) return validated;
    if (await digestText(record.diff) !== record.diffSha256) return { ok: false, code: "diff_digest_mismatch" };
  } else if (record.schemaVersion === 2) {
    const keys = Object.keys(record).sort();
    const expectedKeys = ["baseSha", "createdAt", "diffSha256", "files", "proposalId", "schemaVersion", "summary", "targetPath", "targetPaths"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) return { ok: false, code: "artifact_schema_mismatch" };
    if (!Array.isArray(record.files) || record.files.length < 2 || record.files.length > 240 ||
        !Array.isArray(record.targetPaths) || record.targetPaths.length !== record.files.length ||
        record.targetPath !== record.targetPaths[0]) return { ok: false, code: "invalid_file_count" };
    const seen = new Set();
    let totalBytes = 0;
    let totalChanges = 0;
    for (let i = 0; i < record.files.length; i++) {
      const file = record.files[i];
      if (!file || typeof file !== "object" || Array.isArray(file) ||
          Object.keys(file).sort().join(",") !== "diff,diffSha256,targetPath" ||
          file.targetPath !== record.targetPaths[i] || seen.has(file.targetPath)) {
        return { ok: false, code: "invalid_or_duplicate_path" };
      }
      seen.add(file.targetPath);
      if (typeof file.diff !== "string" || await digestText(file.diff) !== file.diffSha256) {
        return { ok: false, code: "diff_digest_mismatch" };
      }
      totalBytes += new TextEncoder().encode(file.diff).byteLength;
      if (totalBytes > 32 * 1024) return { ok: false, code: "total_patch_size_invalid" };
      const validated = validatePatchProposal({
        baseSha: record.baseSha, summary: record.summary,
        targetPaths: [file.targetPath], diff: file.diff
      });
      if (!validated.ok) return validated;
      totalChanges += validated.additions + validated.deletions;
      if (totalChanges > 240) return { ok: false, code: "total_change_limit_exceeded" };
    }
    if (await digestText(JSON.stringify(record.files)) !== record.diffSha256) {
      return { ok: false, code: "diff_digest_mismatch" };
    }
  } else {
    return { ok: false, code: "artifact_schema_mismatch" };
  }

  const canonical = canonicalArtifactFields(record);
  if (await digestText(JSON.stringify(canonical)) !== expectedArtifactSha256) {
    return { ok: false, code: "artifact_digest_mismatch" };
  }
  return {
    ok: true,
    proposalId: record.proposalId,
    baseSha: record.baseSha,
    targetPath: record.targetPath,
    targetPaths: record.schemaVersion === 2 ? record.targetPaths : [record.targetPath],
    operation: record.schemaVersion === 3 ? record.operation : "patch",
    ...(record.schemaVersion === 4 ? { lane: record.lane } : {}),
    artifactSha256: expectedArtifactSha256,
    diffSha256: record.diffSha256,
    mode: "verify_only"
  };
}
