export async function buildIntelligencePatchGenerationRequestId(taskId, baseSha, cryptoProvider = globalThis.crypto) {
  if (typeof taskId !== "string" || taskId.length < 1 || taskId.length > 160 ||
      typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) {
    throw new TypeError("A bounded task ID and exact base commit SHA are required.");
  }
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function") {
    throw new TypeError("A Web Crypto SHA-256 implementation is required.");
  }
  const input = "mehran-intelligence-patch-request\\n" + taskId + "\\n" + baseSha;
  const digest = await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
