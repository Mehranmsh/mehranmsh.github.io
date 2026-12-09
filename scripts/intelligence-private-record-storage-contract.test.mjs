import test from "node:test";
import assert from "node:assert/strict";
import {
  validatePrivateRecordAddress, validatePrivateRecordWrite, validatePrivateRecordDelete,
  PRIVATE_RECORD_STORAGE_CONTRACT
} from "./intelligence-private-record-storage-contract.mjs";

const envelope = {
  format: "mehran-intelligence-private-record", version: 1, algorithm: "AES-GCM",
  key_id: "key-v1", iv: "A".repeat(16), ciphertext: "B".repeat(64)
};

class MemoryCasStore {
  #records = new Map();
  #key(ownerId, recordId) { return ownerId + "\\0" + recordId; }
  read(ownerId, recordId) {
    const item = this.#records.get(this.#key(ownerId, recordId));
    return item ? structuredClone(item) : null;
  }
  write(input) {
    const checked = validatePrivateRecordWrite(input);
    if (!checked.valid) return { ok: false, reason: checked.reason };
    const key = this.#key(checked.ownerId, checked.recordId);
    const current = this.#records.get(key);
    if (current && current.revision !== checked.expectedRevision) return { ok: false, reason: "revision_conflict" };
    if (!current && checked.expectedRevision !== null) return { ok: false, reason: "record_not_found" };
    const next = { ownerId: checked.ownerId, recordId: checked.recordId,
      revision: (current?.revision || 0) + 1, envelope: structuredClone(checked.envelope) };
    this.#records.set(key, next);
    return { ok: true, revision: next.revision };
  }
  delete(input) {
    const checked = validatePrivateRecordDelete(input);
    if (!checked.valid) return { ok: false, reason: checked.reason };
    const key = this.#key(checked.ownerId, checked.recordId);
    const current = this.#records.get(key);
    if (!current) return { ok: false, reason: "record_not_found" };
    if (current.revision !== checked.expectedRevision) return { ok: false, reason: "revision_conflict" };
    this.#records.delete(key);
    return { ok: true };
  }
}

test("requires valid owner and record identifiers", () => {
  assert.equal(validatePrivateRecordAddress({ ownerId: "owner-a", recordId: "record-1" }).valid, true);
  assert.equal(validatePrivateRecordAddress({ ownerId: "", recordId: "record-1" }).valid, false);
});

test("rejects plaintext, malformed envelopes, and invalid revisions", () => {
  assert.equal(validatePrivateRecordWrite({ ownerId: "owner-a", recordId: "r1", envelope: { plaintext: "secret" }, expectedRevision: null }).reason, "encrypted_envelope_required");
  assert.equal(validatePrivateRecordWrite({ ownerId: "owner-a", recordId: "r1", envelope, expectedRevision: 0 }).reason, "expected_revision_invalid");
  assert.equal(validatePrivateRecordDelete({ ownerId: "owner-a", recordId: "r1", expectedRevision: null }).reason, "expected_revision_required_for_delete");
});

test("memory adapter enforces create, update CAS, and stale-write rejection", () => {
  const store = new MemoryCasStore();
  assert.deepEqual(store.write({ ownerId: "owner-a", recordId: "r1", envelope, expectedRevision: null }), { ok: true, revision: 1 });
  assert.deepEqual(store.write({ ownerId: "owner-a", recordId: "r1", envelope, expectedRevision: 1 }), { ok: true, revision: 2 });
  assert.deepEqual(store.write({ ownerId: "owner-a", recordId: "r1", envelope, expectedRevision: 1 }), { ok: false, reason: "revision_conflict" });
});

test("owner namespaces are isolated and deletion requires the current revision", () => {
  const store = new MemoryCasStore();
  store.write({ ownerId: "owner-a", recordId: "r1", envelope, expectedRevision: null });
  assert.equal(store.read("owner-b", "r1"), null);
  assert.deepEqual(store.delete({ ownerId: "owner-a", recordId: "r1", expectedRevision: 9 }), { ok: false, reason: "revision_conflict" });
  assert.deepEqual(store.delete({ ownerId: "owner-a", recordId: "r1", expectedRevision: 1 }), { ok: true });
});

test("contract explicitly remains disconnected from live storage and quotas", () => {
  assert.equal(PRIVATE_RECORD_STORAGE_CONTRACT.storageIntegrated, false);
  assert.equal(PRIVATE_RECORD_STORAGE_CONTRACT.d1Access, false);
  assert.equal(PRIVATE_RECORD_STORAGE_CONTRACT.githubApiAccess, false);
  assert.equal(PRIVATE_RECORD_STORAGE_CONTRACT.aiInference, false);
  assert.equal(PRIVATE_RECORD_STORAGE_CONTRACT.plaintextPersistenceAllowed, false);
});
