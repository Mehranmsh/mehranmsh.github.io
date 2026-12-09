import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  encryptPrivateIntelligenceRecord,
  decryptPrivateIntelligenceRecord,
  PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY
} from "./intelligence-private-record-envelope.mjs";

const keyBytes = new Uint8Array(32).fill(19);
const context = { ownerId: "owner-123", recordId: "memory-456", keyBytes, keyId: "test-key-v1", cryptoProvider: webcrypto };

test("encrypts and decrypts a record with owner and record binding", async () => {
  const value = { category: "preference", content: "dark mode", nested: [1, true] };
  const envelope = await encryptPrivateIntelligenceRecord({ ...context, value });
  assert.equal(envelope.algorithm, "AES-GCM");
  assert.deepEqual(await decryptPrivateIntelligenceRecord({ ...context, envelope, expectedKeyId: "test-key-v1" }), value);
});

test("rejects decryption under a different owner or record identifier", async () => {
  const envelope = await encryptPrivateIntelligenceRecord({ ...context, value: { secret: "not portable across owners" } });
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, ownerId: "other-owner", envelope }), /operation|decrypt/i);
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, recordId: "other-record", envelope }), /operation|decrypt/i);
});

test("rejects ciphertext tampering", async () => {
  const envelope = await encryptPrivateIntelligenceRecord({ ...context, value: { safe: true } });
  const altered = { ...envelope, ciphertext: (envelope.ciphertext.startsWith("A") ? "B" : "A") + envelope.ciphertext.slice(1) };
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, envelope: altered }), /operation|decrypt|size/i);
});

test("rejects unknown envelope versions, algorithms, and key identifiers", async () => {
  const envelope = await encryptPrivateIntelligenceRecord({ ...context, value: "data" });
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, envelope: { ...envelope, version: 2 } }), /envelope_invalid/);
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, envelope: { ...envelope, algorithm: "AES-CBC" } }), /envelope_invalid/);
  await assert.rejects(decryptPrivateIntelligenceRecord({ ...context, envelope, expectedKeyId: "rotated-key" }), /envelope_invalid/);
});

test("rejects invalid key lengths and oversized plaintext", async () => {
  await assert.rejects(encryptPrivateIntelligenceRecord({ ...context, keyBytes: new Uint8Array(16), value: "x" }), /32_bytes/);
  await assert.rejects(encryptPrivateIntelligenceRecord({ ...context, value: undefined }), /not_json_serializable/);
  await assert.rejects(encryptPrivateIntelligenceRecord({ ...context, value: "x".repeat(1024 * 1024 + 1) }), /too_large/);
});

test("policy confirms codec-only scope and no D1 or AI access", () => {
  assert.equal(PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY.storageIntegrated, false);
  assert.equal(PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY.d1Access, false);
  assert.equal(PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY.aiInference, false);
  assert.equal(PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY.keyBytes, 32);
});
