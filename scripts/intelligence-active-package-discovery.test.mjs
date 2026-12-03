import test from "node:test";
import assert from "node:assert/strict";
import { getActiveIntelligencePackageIds } from "./intelligence-active-package-discovery.mjs";

test("discovers only bounded active package IDs from owner diagnostics", () => {
  const ids = getActiveIntelligencePackageIds({
    packages: { blockers: [
      { id: "e341c45a-407a-461b-bda3-65e1978d10e3", status: "waiting_retry" },
      { id: "e341c45a-407a-461b-bda3-65e1978d10e3", status: "waiting_retry" },
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "completed" },
      { id: "not-a-uuid", status: "queued" },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", status: "in_progress" }
    ] }
  });
  assert.deepEqual(ids, [
    "e341c45a-407a-461b-bda3-65e1978d10e3",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  ]);
});

test("caps discovery at ten and fails closed on missing diagnostics", () => {
  const blockers = Array.from({ length: 15 }, (_, index) => ({
    id: `0000000${index}-0000-4000-8000-000000000000`,
    status: "queued"
  }));
  assert.equal(getActiveIntelligencePackageIds({ packages: { blockers } }).length, 10);
  assert.deepEqual(getActiveIntelligencePackageIds(null), []);
  assert.deepEqual(getActiveIntelligencePackageIds({ packages: {} }), []);
});
