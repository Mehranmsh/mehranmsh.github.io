/**
 * Validation contract for a future private-record storage adapter.
 * No storage, network, D1, GitHub API, or AI access is performed here.
 */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const FORMAT = "mehran-intelligence-private-record";
const MAX_ENVELOPE_BYTES = 1024 * 1024 + 4096;

function validId(value) { return typeof value === "string" && ID.test(value); }

export function validatePrivateRecordAddress({ ownerId, recordId } = {}) {
  if (!validId(ownerId) || !validId(recordId)) {
    return { valid: false, reason: "record_address_invalid" };
  }
  return { valid: true, ownerId, recordId };
}

export function validatePrivateRecordWrite({ ownerId, recordId, envelope, expectedRevision } = {}) {
  const address = validatePrivateRecordAddress({ ownerId, recordId });
  if (!address.valid) return address;
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    return { valid: false, reason: "expected_revision_invalid" };
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.format !== FORMAT || envelope.version !== 1 || envelope.algorithm !== "AES-GCM" ||
      !validId(envelope.key_id) || typeof envelope.iv !== "string" ||
      !/^[A-Za-z0-9_-]{16}$/.test(envelope.iv) ||
      typeof envelope.ciphertext !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(envelope.ciphertext)) {
    return { valid: false, reason: "encrypted_envelope_required" };
  }
  let bytes;
  try { bytes = new TextEncoder().encode(JSON.stringify(envelope)).byteLength; }
  catch { return { valid: false, reason: "envelope_serialization_invalid" }; }
  if (bytes > MAX_ENVELOPE_BYTES) return { valid: false, reason: "envelope_too_large" };
  return { valid: true, ownerId, recordId, expectedRevision, envelopeBytes: bytes };
}

export function validatePrivateRecordDelete({ ownerId, recordId, expectedRevision } = {}) {
  const address = validatePrivateRecordAddress({ ownerId, recordId });
  if (!address.valid) return address;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    return { valid: false, reason: "expected_revision_required_for_delete" };
  }
  return { valid: true, ownerId, recordId, expectedRevision };
}

export const PRIVATE_RECORD_STORAGE_CONTRACT = Object.freeze({
  version: 1,
  writeRequiresEncryptedEnvelope: true,
  ownerScopedAddressing: true,
  writesRequireCompareAndSwap: true,
  deletesRequireCompareAndSwap: true,
  staleRevisionMustFail: true,
  plaintextPersistenceAllowed: false,
  storageIntegrated: false,
  inMemoryOnlyTests: true,
  d1Access: false,
  githubApiAccess: false,
  aiInference: false
});
