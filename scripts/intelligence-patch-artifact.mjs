import { validatePatchProposal } from "./intelligence-patch-policy.mjs";

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}
async function digestText(value) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
function canonicalArtifactFields(value) {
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

async function createSingle(input) {
  const validated = validatePatchProposal(input);
  if (!validated.ok) return validated;
  const identity = validIdentity(input);
  if (!identity.ok) return identity;
  const artifact = canonicalArtifactFields({
    schemaVersion: 1,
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
  if (typeof input.baseSha !== "string" || !/^[a-f0-9]{40}$/.test(input.baseSha)) {
    return { ok: false, code: "invalid_base_sha" };
  }
  if (typeof input.summary !== "string" || input.summary.trim().length < 12 || input.summary.length > 500) {
    return { ok: false, code: "invalid_summary" };
  }
  if (!Array.isArray(input.files) || input.files.length < 2 || input.files.length > 4) {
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
  return Array.isArray(input.files) ? createMulti(input) : createSingle(input);
}

export async function verifyPatchArtifactRecord(record, expectedArtifactSha256) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      typeof expectedArtifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedArtifactSha256)) {
    return { ok: false, code: "invalid_artifact_envelope" };
  }
  const identity = validIdentity(record);
  if (!identity.ok) return { ok: false, code: "invalid_artifact_metadata" };

  if (record.schemaVersion === 1) {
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
    if (!Array.isArray(record.files) || record.files.length < 2 || record.files.length > 4 ||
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
    artifactSha256: expectedArtifactSha256,
    diffSha256: record.diffSha256,
    mode: "verify_only"
  };
}
