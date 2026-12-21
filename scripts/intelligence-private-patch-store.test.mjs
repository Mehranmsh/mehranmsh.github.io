import assert from "node:assert/strict";
import test from "node:test";
import { getPrivatePatchArtifactPath, storePrivatePatchArtifact } from "./intelligence-private-patch-store.mjs";
import { createPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";

test("builds a canonical month-partitioned path for a valid UUID v4", () => {
  assert.equal(
    getPrivatePatchArtifactPath({
      createdAt: "2026-11-26T00:00:00.000Z",
      proposalId: "123e4567-e89b-42d3-a456-426614174000"
    }),
    "patch-proposals/2026/11/123e4567-e89b-42d3-a456-426614174000.json"
  );
});

test("rejects malformed proposal identifiers and timestamps", () => {
  for (const proposalId of [
    "------------------------------------",
    "123e4567-e89b-12d3-a456-426614174000",
    "../123e4567-e89b-42d3-a456-426614174000"
  ]) {
    assert.throws(() => getPrivatePatchArtifactPath({
      createdAt: "2026-11-26T00:00:00.000Z", proposalId
    }), TypeError);
  }
  for (const createdAt of [
    "2026-11-26",
    "not-a-date",
    { toString: () => "2026-11-26T00:00:00.000Z" }
  ]) {
    assert.throws(() => getPrivatePatchArtifactPath({
      createdAt, proposalId: "123e4567-e89b-42d3-a456-426614174000"
    }), TypeError);
  }
});


test("reports the safe GitHub HTTP status when private artifact writes are rejected", async () => {
  const created = await createPatchArtifactRecord({
    proposalId: "423e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-21T00:00:00.000Z",
    baseSha: "a".repeat(40),
    targetPath: "worker.js",
    targetPaths: ["worker.js"],
    summary: "Add a focused regression test",
    diff: `--- a/worker.js
+++ b/worker.js
@@ -10,0 +11,1 @@
+test("artifact regression", () => {});
`
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const result = await storePrivatePatchArtifact({
    token: "t".repeat(40),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async (_url, options) => options.method === "GET"
      ? new Response("{}", { status: 404 })
      : new Response("{}", { status: 403 })
  });
  assert.deepEqual(result, { stored: false, code: "artifact_write_failed", httpStatus: 403 });
});

test("does not expose response bodies when reporting private artifact write failures", async () => {
  const created = await createPatchArtifactRecord({
    proposalId: "523e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-21T00:00:00.000Z",
    baseSha: "b".repeat(40),
    targetPath: "worker.js",
    targetPaths: ["worker.js"],
    summary: "Add a focused regression test",
    diff: `--- a/worker.js
+++ b/worker.js
@@ -10,0 +11,1 @@
+test("artifact regression", () => {});
`
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const result = await storePrivatePatchArtifact({
    token: "t".repeat(40),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async (_url, options) => options.method === "GET"
      ? new Response("{}", { status: 404 })
      : new Response("private response body must not escape", { status: 404 })
  });
  assert.equal(result.httpStatus, 404);
  assert.equal(JSON.stringify(result).includes("private response body"), false);
});


test("retries one confirmed-missing artifact after a concurrent GitHub Contents conflict", async () => {
  const created = await createPatchArtifactRecord({
    proposalId: "623e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-12-21T00:00:00.000Z",
    baseSha: "c".repeat(40),
    targetPath: "worker.js",
    targetPaths: ["worker.js"],
    summary: "Add a focused regression test",
    diff: `--- a/worker.js
+++ b/worker.js
@@ -10,0 +11,1 @@
+test("artifact regression", () => {});
`
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  let puts = 0;
  const result = await storePrivatePatchArtifact({
    token: "t".repeat(40),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async (_url, options) => {
      if (options.method === "GET") return new Response("{}", { status: 404 });
      puts++;
      return new Response("{}", { status: puts === 1 ? 409 : 201 });
    }
  });
  assert.equal(result.stored, true);
  assert.equal(result.alreadyExists, false);
  assert.equal(puts, 2);
});
