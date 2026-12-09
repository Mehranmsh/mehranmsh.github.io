/**
 * Deterministic key lifecycle policy for future private Intelligence records.
 * Metadata only: never provisions, stores, derives, rotates, or exposes key bytes.
 */
const STATES = new Set(["active", "decrypt_only", "revoked"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validId(value) { return typeof value === "string" && ID.test(value); }

export function validatePrivateRecordKeyManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || manifest.version !== 1 || !Array.isArray(manifest.keys)) {
    return { valid: false, reason: "key_manifest_invalid", keys: [] };
  }
  const seen = new Set(), keys = [];
  for (const entry of manifest.keys) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !validId(entry.owner_id) ||
        !validId(entry.key_id) || !STATES.has(entry.state) || seen.has(entry.owner_id + "\\0" + entry.key_id)) {
      return { valid: false, reason: "key_entry_invalid_or_duplicate", keys: [] };
    }
    seen.add(entry.owner_id + "\\0" + entry.key_id);
    keys.push({ ownerId: entry.owner_id, keyId: entry.key_id, state: entry.state });
  }
  const activeOwners = new Set();
  for (const entry of keys) if (entry.state === "active") {
    if (activeOwners.has(entry.ownerId)) return { valid: false, reason: "multiple_active_keys_for_owner", keys: [] };
    activeOwners.add(entry.ownerId);
  }
  return { valid: true, reason: "metadata_only", keys };
}

export function authorizePrivateRecordKeyUse({ manifest, ownerId, keyId, operation } = {}) {
  if (!validId(ownerId) || !validId(keyId) || !["encrypt", "decrypt"].includes(operation)) {
    return { allowed: false, reason: "key_use_request_invalid" };
  }
  const checked = validatePrivateRecordKeyManifest(manifest);
  if (!checked.valid) return { allowed: false, reason: checked.reason };
  const entry = checked.keys.find(key => key.ownerId === ownerId && key.keyId === keyId);
  if (!entry) return { allowed: false, reason: "key_not_registered_for_owner" };
  if (entry.state === "revoked") return { allowed: false, reason: "key_revoked" };
  if (operation === "encrypt" && entry.state !== "active") return { allowed: false, reason: "key_not_active_for_encryption" };
  return { allowed: true, reason: "metadata_policy_allows_use", state: entry.state };
}

export const PRIVATE_RECORD_KEY_POLICY = Object.freeze({
  manifestVersion: 1, states: Object.freeze(["active", "decrypt_only", "revoked"]),
  maxActiveKeysPerOwner: 1, keyMaterialInManifest: false,
  provisionsOrRotatesKeys: false, storageIntegrated: false,
  d1Access: false, githubApiAccess: false, aiInference: false
});
