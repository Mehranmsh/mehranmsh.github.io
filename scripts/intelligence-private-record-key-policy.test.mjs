import test from "node:test";
import assert from "node:assert/strict";
import { validatePrivateRecordKeyManifest, authorizePrivateRecordKeyUse, PRIVATE_RECORD_KEY_POLICY } from "./intelligence-private-record-key-policy.mjs";
const manifest = { version: 1, keys: [
  { owner_id: "owner-a", key_id: "key-v1", state: "decrypt_only" },
  { owner_id: "owner-a", key_id: "key-v2", state: "active" },
  { owner_id: "owner-b", key_id: "key-b1", state: "revoked" }
] };
test("validates owner-scoped key metadata without key material", () => {
  assert.equal(validatePrivateRecordKeyManifest(manifest).valid, true);
  assert.equal(PRIVATE_RECORD_KEY_POLICY.keyMaterialInManifest, false);
  assert.equal(PRIVATE_RECORD_KEY_POLICY.storageIntegrated, false);
  assert.equal(PRIVATE_RECORD_KEY_POLICY.d1Access, false);
});
test("permits encryption only with the owner's active key", () => {
  assert.equal(authorizePrivateRecordKeyUse({ manifest, ownerId: "owner-a", keyId: "key-v2", operation: "encrypt" }).allowed, true);
  assert.equal(authorizePrivateRecordKeyUse({ manifest, ownerId: "owner-a", keyId: "key-v1", operation: "encrypt" }).reason, "key_not_active_for_encryption");
});
test("permits decrypt-only key for decryption during rotation", () => {
  assert.equal(authorizePrivateRecordKeyUse({ manifest, ownerId: "owner-a", keyId: "key-v1", operation: "decrypt" }).allowed, true);
});
test("denies revoked, unknown, and cross-owner keys", () => {
  assert.equal(authorizePrivateRecordKeyUse({ manifest, ownerId: "owner-b", keyId: "key-b1", operation: "decrypt" }).reason, "key_revoked");
  assert.equal(authorizePrivateRecordKeyUse({ manifest, ownerId: "owner-b", keyId: "key-v2", operation: "decrypt" }).reason, "key_not_registered_for_owner");
});
test("fails closed on duplicate entries, multiple active keys, and malformed manifests", () => {
  assert.equal(validatePrivateRecordKeyManifest({ version: 1, keys: [...manifest.keys, manifest.keys[0]] }).valid, false);
  assert.equal(validatePrivateRecordKeyManifest({ version: 1, keys: [
    { owner_id: "owner-a", key_id: "k1", state: "active" }, { owner_id: "owner-a", key_id: "k2", state: "active" }
  ] }).reason, "multiple_active_keys_for_owner");
  assert.equal(validatePrivateRecordKeyManifest({ version: 1, keys: [{ owner_id: "owner-a", key_id: "k", state: "unknown" }] }).valid, false);
  assert.equal(authorizePrivateRecordKeyUse({ manifest: null, ownerId: "owner-a", keyId: "key-v2", operation: "encrypt" }).allowed, false);
});
