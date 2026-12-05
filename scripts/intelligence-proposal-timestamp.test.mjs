import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredProposalTimestamp } from "./intelligence-proposal-timestamp.mjs";

test("parses canonical ISO timestamps and D1 SQLite UTC timestamps", () => {
  assert.equal(parseStoredProposalTimestamp("2026-12-05T00:17:29.441Z")?.toISOString(), "2026-12-05T00:17:29.441Z");
  assert.equal(parseStoredProposalTimestamp("2026-12-05T01:17:29+01:00")?.toISOString(), "2026-12-05T00:17:29.000Z");
  assert.equal(parseStoredProposalTimestamp("2026-12-05 00:17:29")?.toISOString(), "2026-12-05T00:17:29.000Z");
  assert.equal(parseStoredProposalTimestamp("2026-12-05 00:17:29.441")?.toISOString(), "2026-12-05T00:17:29.441Z");
});

test("rejects malformed, ambiguous, and invalid calendar timestamps", () => {
  for (const value of [
    null, 123, "", "2026-12-05", "December 5 2026",
    "2026-13-05T00:00:00Z", "2026-02-30T00:00:00Z",
    "2026-12-05 25:00:00", "2026-12-05T00:00:00",
    "2026-12-05T00:00:00+25:00"
  ]) {
    assert.equal(parseStoredProposalTimestamp(value), null, String(value));
  }
});
