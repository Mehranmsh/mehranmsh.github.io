import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export function validateQueuedPatchProposal(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { ok: false, code: "invalid_record" };
  }
  const proposalId = String(row.proposal_id || "");
  const createdAt = typeof row.created_at === "string" ? row.created_at : "";
  const createdDate = new Date(createdAt);
  const artifactPath = "patch-proposals/" + createdAt.slice(0, 4) + "/" +
    createdAt.slice(5, 7) + "/" + proposalId + ".json";
  if (!UUID_V4.test(proposalId)) return { ok: false, code: "invalid_proposal_id" };
  if (!SHA1.test(String(row.base_sha || ""))) return { ok: false, code: "invalid_base_sha" };
  if (!isAllowedPatchPath(row.target_path)) return { ok: false, code: "target_path_not_allowed" };
  if (typeof row.summary !== "string" || row.summary.trim().length < 12 || row.summary.length > 500) {
    return { ok: false, code: "invalid_summary" };
  }
  if (!Number.isFinite(createdDate.getTime()) || createdDate.toISOString() !== createdAt) {
    return { ok: false, code: "invalid_created_at" };
  }
  if (row.artifact_path !== artifactPath) return { ok: false, code: "artifact_path_mismatch" };
  if (!SHA256.test(String(row.artifact_sha256 || ""))) return { ok: false, code: "invalid_artifact_digest" };
  if (!SHA256.test(String(row.diff_sha256 || ""))) return { ok: false, code: "invalid_diff_digest" };
  return {
    ok: true,
    proposal: {
      proposalId,
      baseSha: row.base_sha,
      targetPath: row.target_path,
      summary: row.summary,
      path: row.artifact_path,
      artifactSha256: row.artifact_sha256,
      diffSha256: row.diff_sha256,
      createdAt,
      attemptCount: Number(row.attempt_count) || 0
    }
  };
}
