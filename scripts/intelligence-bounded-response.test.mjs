import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedResponse } from "./intelligence-bounded-response.mjs";

const encoder = new TextEncoder();

function responseFrom(chunks, contentLength) {
  return {
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      }
    }),
    headers: {
      get(name) {
        return name.toLowerCase() === "content-length"
          ? (contentLength == null ? null : String(contentLength))
          : null;
      }
    }
  };
}

test("reads a valid UTF-8 response when byte length matches Content-Length", async () => {
  const body = "سلام";
  const bytes = encoder.encode(body);
  const response = responseFrom([bytes], bytes.byteLength);

  assert.equal(await readBoundedResponse(response, bytes.byteLength), body);
});

test("rejects a declared Content-Length above maxBytes before reading the body", async () => {
  const bytes = encoder.encode("oversized");
  const response = responseFrom([bytes], bytes.byteLength);

  await assert.rejects(
    readBoundedResponse(response, bytes.byteLength - 1),
    /Response exceeded the configured byte limit/
  );
});

test("rejects streamed bytes above maxBytes even without a declared length", async () => {
  const bytes = encoder.encode("oversized");
  const response = responseFrom([bytes], null);

  await assert.rejects(
    readBoundedResponse(response, bytes.byteLength - 1),
    /Response exceeded the configured byte limit/
  );
});

test("rejects invalid byte limits", async () => {
  const response = responseFrom([encoder.encode("x")], 1);

  await assert.rejects(readBoundedResponse(response, 0), {
    name: "RangeError",
    message: "Response byte limit must be a positive safe integer."
  });
});

test("rejects responses without a readable body stream", async () => {
  await assert.rejects(
    readBoundedResponse({ body: null, headers: { get: () => null } }, 10),
    /Response body stream is unavailable/
  );
});
