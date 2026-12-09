/**
 * Authenticated encryption envelope for future private Intelligence records.
 *
 * This is a codec only: it performs no storage, network, D1, GitHub API, or AI work.
 * Callers must obtain 32-byte key material from a secret manager and must bind
 * every decrypt operation to the expected owner and record identifiers.
 */

const FORMAT = "mehran-intelligence-private-record";
const VERSION = 1;
const ALGORITHM = "AES-GCM";
const MAX_PLAINTEXT_BYTES = 1024 * 1024;
const KEY_BYTES = 32;
const IV_BYTES = 12;

function assertIdentifier(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || /[\u0000-\u001f]/.test(value)) {
    throw new TypeError(label + "_invalid");
  }
  return value;
}

function toBase64Url(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("encoded_bytes_invalid");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function getCrypto(provider) {
  const candidate = provider || globalThis.crypto;
  if (!candidate?.subtle || typeof candidate.getRandomValues !== "function") {
    throw new Error("webcrypto_unavailable");
  }
  return candidate;
}

function validateKey(keyBytes) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.byteLength !== KEY_BYTES) {
    throw new TypeError("aes256_key_must_be_32_bytes");
  }
}

function additionalData(ownerId, recordId) {
  return new TextEncoder().encode([FORMAT, VERSION, ownerId, recordId].join(":"));
}

export async function encryptPrivateIntelligenceRecord({
  ownerId, recordId, value, keyBytes, keyId, cryptoProvider
} = {}) {
  ownerId = assertIdentifier(ownerId, "owner_id");
  recordId = assertIdentifier(recordId, "record_id");
  keyId = assertIdentifier(keyId, "key_id");
  validateKey(keyBytes);
  const crypto = getCrypto(cryptoProvider);
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") throw new TypeError("private_record_not_json_serializable");
  const plaintext = new TextEncoder().encode(serialized);
  if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) throw new RangeError("private_record_too_large");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: ALGORITHM }, false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: ALGORITHM, iv, additionalData: additionalData(ownerId, recordId), tagLength: 128 },
    key,
    plaintext
  );
  return Object.freeze({
    format: FORMAT,
    version: VERSION,
    algorithm: ALGORITHM,
    key_id: keyId,
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(new Uint8Array(ciphertext))
  });
}

export async function decryptPrivateIntelligenceRecord({
  ownerId, recordId, envelope, keyBytes, expectedKeyId, cryptoProvider
} = {}) {
  ownerId = assertIdentifier(ownerId, "owner_id");
  recordId = assertIdentifier(recordId, "record_id");
  validateKey(keyBytes);
  const crypto = getCrypto(cryptoProvider);
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.format !== FORMAT || envelope.version !== VERSION ||
      envelope.algorithm !== ALGORITHM || typeof envelope.key_id !== "string" || !envelope.key_id.trim() ||
      (expectedKeyId && envelope.key_id !== expectedKeyId)) {
    throw new TypeError("private_record_envelope_invalid");
  }
  const iv = fromBase64Url(envelope.iv);
  const ciphertext = fromBase64Url(envelope.ciphertext);
  if (iv.byteLength !== IV_BYTES || ciphertext.byteLength < 16 ||
      ciphertext.byteLength > MAX_PLAINTEXT_BYTES + 16) {
    throw new RangeError("private_record_envelope_size_invalid");
  }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: ALGORITHM }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: ALGORITHM, iv, additionalData: additionalData(ownerId, recordId), tagLength: 128 },
    key,
    ciphertext
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

export const PRIVATE_INTELLIGENCE_RECORD_ENVELOPE_POLICY = Object.freeze({
  format: FORMAT,
  version: VERSION,
  algorithm: ALGORITHM,
  keyBytes: KEY_BYTES,
  ivBytes: IV_BYTES,
  maxPlaintextBytes: MAX_PLAINTEXT_BYTES,
  storageIntegrated: false,
  d1Access: false,
  aiInference: false
});
